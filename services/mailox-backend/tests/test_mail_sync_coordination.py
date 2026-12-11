"""Mailbox ordering, notification durability, and checkpoint tests on real MongoDB."""

import base64
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import pytest

from app.mail.coordination import SyncLeaseLost
from app.mail.repository import MailRepository
from app.mail.worker import process_sync_job


def test_only_one_owner_per_mailbox_and_new_generation_rejects_stale_writes(mail_db):
    repo = MailRepository(mail_db)
    now = datetime(2026, 12, 10, tzinfo=UTC)
    with patch("app.mail.repository._utcnow", return_value=now):
        with ThreadPoolExecutor(max_workers=2) as pool:
            leases = list(
                pool.map(
                    lambda owner: repo.acquire_sync_lease("account", "user", owner, 120), ["a", "b"]
                )
            )
        acquired = [lease for lease in leases if lease is not None]
        assert len(acquired) == 1
        old = repo.with_sync_lease(acquired[0])
        assert repo.acquire_sync_lease("other", "user", "b", 120) is not None
    later = now + timedelta(seconds=121)
    with patch("app.mail.repository._utcnow", return_value=later):
        current = repo.acquire_sync_lease("account", "user", "c", 120)
        assert current["sync_generation"] > acquired[0]["sync_generation"]
        with pytest.raises(SyncLeaseLost):
            old.update_sync_state("user", "account", history_id="900")
        with pytest.raises(SyncLeaseLost):
            old.delete_message("account", "message")
        assert not old.renew_sync_lease("absent", 120)
        old.release_sync_lease()
        repo.with_sync_lease(current).assert_sync_lease()


def test_notification_during_running_job_remains_pending(mail_db):
    repo = MailRepository(mail_db)
    repo.enqueue_sync_job(user_id="user", mailbox_account_id="account", job_type="history_sync")
    job = repo.claim_next_sync_job("worker")
    lease = repo.acquire_sync_lease("account", "user", job["lease_owner"], 120)
    scoped = repo.with_sync_lease(lease)
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(
            pool.map(
                lambda _: repo.enqueue_sync_job(
                    user_id="user", mailbox_account_id="account", job_type="history_sync"
                ),
                range(4),
            )
        )
    assert scoped.complete_sync_job(job["id"], job["lease_owner"], job["requested_generation"])
    scoped.release_sync_lease()
    pending = repo.claim_next_sync_job("next")
    assert pending["requested_generation"] == 5
    assert pending["id"] == job["id"]
    with pytest.raises(SyncLeaseLost):
        scoped.complete_sync_job(job["id"], job["lease_owner"], 1)


def test_renewal_extends_both_leases_and_completion_race_preserves_work(mail_db):
    repo = MailRepository(mail_db)
    job = repo.enqueue_sync_job(user_id="user", mailbox_account_id="account", job_type="reconcile")
    now = datetime(2026, 12, 10, tzinfo=UTC)
    mail_db["mail_sync_jobs"].update_one(
        {"id": job["id"]}, {"$set": {"run_after": now, "next_attempt_at": now}}
    )
    with patch("app.mail.repository._utcnow", return_value=now):
        job = repo.claim_next_sync_job("worker", 10)
        lease = repo.acquire_sync_lease("account", "user", job["lease_owner"], 10)
    scoped = repo.with_sync_lease(lease)
    with patch("app.mail.repository._utcnow", return_value=now + timedelta(seconds=8)):
        assert scoped.renew_sync_lease(job["id"], 10)
    with patch("app.mail.repository._utcnow", return_value=now + timedelta(seconds=12)):
        scoped.assert_sync_lease()
        assert repo.acquire_sync_lease("account", "user", "other", 10) is None
        with ThreadPoolExecutor(max_workers=2) as pool:
            completed = pool.submit(scoped.complete_sync_job, job["id"], job["lease_owner"], 1)
            requested = pool.submit(
                repo.enqueue_sync_job,
                user_id="user",
                mailbox_account_id="account",
                job_type="reconcile",
            )
            assert completed.result()
            requested.result()
        assert mail_db["mail_sync_jobs"].count_documents({"status": "pending"}) == 1


def test_backfill_catches_up_from_start_not_message_history(mail_api):
    case, repo, _ = mail_api
    user = case.user_ctx["user_id"]
    repo.enqueue_sync_job(user_id=user, mailbox_account_id="acc-1", job_type="initial_sync")
    job = repo.claim_next_sync_job("worker")
    visited = []

    class Gmail:
        def get_profile(self, token):
            return {"historyId": "100"}

        def list_labels(self, token):
            return []

        def list_messages(self, token, **kwargs):
            return {"messages": [{"id": "backfilled"}]}

        def list_history(self, token, **kwargs):
            assert kwargs["start_history_id"] == "100"
            return {
                "historyId": "110",
                "history": [{"messagesAdded": [{"message": {"id": "arrived-during-import"}}]}],
            }

    def materialize(*args):
        visited.append(args[-1])
        return "999"

    with (
        patch("app.mail.worker._get_valid_access_token", return_value=("", {})),
        patch("app.mail.worker._sync_gmail_message", side_effect=materialize),
    ):
        assert (
            process_sync_job(repo, Gmail(), job, case.settings, claim_owner=job["lease_owner"])
            == "completed"
        )
    assert visited == ["backfilled", "arrived-during-import"]
    state = repo.get_sync_state("acc-1")
    assert state["history_id"] == "110"
    assert state["initial_sync_completed"] is True


def test_deleted_message_cannot_be_resurrected_by_replay(mail_db):
    repo = MailRepository(mail_db)
    lease = repo.acquire_sync_lease("account", "user", "worker", 120)
    scoped = repo.with_sync_lease(lease)
    assert scoped.delete_message("account", "message")
    result = scoped.upsert_message_and_thread(
        user_id="user",
        mailbox_account_id="account",
        message_data={"external_message_id": "message", "external_thread_id": "thread"},
    )
    assert result["message"]["is_deleted"]
    assert mail_db["mail_threads"].count_documents({}) == 0


def test_webhook_retry_after_queue_failure_is_not_acknowledged_as_duplicate(mail_api):
    from fastapi.testclient import TestClient

    case, repo, _ = mail_api
    payload = {
        "message": {
            "messageId": "retry-notification",
            "data": base64.b64encode(
                json.dumps({"emailAddress": "alice@gmail.com", "historyId": "100"}).encode()
            ).decode(),
        }
    }
    with (
        TestClient(case.app, raise_server_exceptions=False) as client,
        patch("app.mail.router.mail_pubsub.verify_pubsub_oidc_bearer"),
    ):
        with patch.object(repo, "enqueue_sync_job", side_effect=RuntimeError("queue unavailable")):
            assert client.post("/api/v1/mail/webhooks/google", json=payload).status_code == 500
        assert repo._db["mail_webhook_events"].count_documents({"enqueued": True}) == 0
        assert client.post("/api/v1/mail/webhooks/google", json=payload).status_code == 200
        job = repo.claim_next_sync_job("worker")
        assert job is not None
        assert client.post("/api/v1/mail/webhooks/google", json=payload).status_code == 200
        assert repo._db["mail_sync_jobs"].find_one({"id": job["id"]})["requested_generation"] == 1


def test_legacy_claim_initializes_generation_and_contention_preserves_retry_budget(mail_db):
    repo = MailRepository(mail_db)
    created = repo.enqueue_sync_job(
        user_id="user", mailbox_account_id="account", job_type="history_sync"
    )
    mail_db["mail_sync_jobs"].update_one(
        {"id": created["id"]}, {"$unset": {"requested_generation": ""}}
    )
    job = repo.claim_next_sync_job("worker")
    assert job["requested_generation"] == 0
    repo.defer_busy_sync_job(job["id"], job["lease_owner"])
    stored = mail_db["mail_sync_jobs"].find_one({"id": job["id"]})
    assert stored["attempts"] == 0
    assert stored["status"] == "pending"
