"""Real MongoDB tests for the API-to-worker contract and atomic send transitions."""

import hashlib
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from email import policy
from email.parser import BytesParser
from unittest.mock import patch

import pytest

from app.mail.commands import SendCommand
from app.mail.gmail_client import GmailNotFoundError, GmailTransientError
from app.mail.repository import MailRepository, MailRepositoryError
from app.mail.worker import process_send_job


class RecordingGmail:
    def __init__(self, ambiguous=False):
        self.messages = []
        self.ambiguous = ambiguous
        self.found = False

    def send_raw_message(self, token, raw, **kwargs):
        self.messages.append(raw)
        if self.ambiguous:
            raise GmailTransientError("transport interrupted")
        return {"id": "sent-message", "threadId": "sent-thread"}

    def search_sent_by_rfc822_msgid(self, token, message_id):
        return {"id": "sent-message"} if self.found else None

    def get_message(self, *args, **kwargs):
        raise GmailNotFoundError("message not in cache yet")


def deliver(repo, job, settings, gmail):
    with patch("app.mail.worker._get_valid_access_token", return_value=("", {})):
        return process_send_job(repo, gmail, job, settings, claim_owner=job["lease_owner"])


@pytest.mark.parametrize("with_draft", [False, True])
def test_confirmed_content_and_attachment_survive_edits_and_deletion(mail_api, with_draft):
    case, repo, headers = mail_api
    payload = {
        "account_id": "acc-1",
        "to": ["bob@example.com"],
        "subject": "Confirmed",
        "body_text": "Original",
    }
    if with_draft:
        response = case.client.post("/api/v1/mail/drafts", json=payload, headers=headers)
        assert response.status_code == 201, response.text
        payload["draft_id"] = response.json()["draft"]["id"]
    attachment = case.client.post(
        "/api/v1/mail/attachments/upload",
        headers=headers,
        data={"account_id": "acc-1", **({"draft_id": payload["draft_id"]} if with_draft else {})},
        files={"file": ("note.txt", b"confirmed attachment", "text/plain")},
    )
    assert attachment.status_code == 201, attachment.text
    att = attachment.json()["attachment"]
    payload.update(attachment_ids=[att["id"]], undo_window_seconds=0)
    response = case.client.post(
        "/api/v1/mail/send", json=payload, headers={**headers, "Idempotency-Key": "send-one"}
    )
    assert response.status_code == 202, response.text
    if with_draft:
        repo.update_draft_cas(
            case.user_ctx["user_id"],
            payload["draft_id"],
            expected_revision=1,
            updates={"subject": "Edited"},
        )
        repo.discard_draft(case.user_ctx["user_id"], payload["draft_id"])
    repo.delete_attachment_blob(att["gridfs_file_id"])
    job = repo.claim_due_send_job("test-worker")
    gmail = RecordingGmail()
    assert deliver(repo, job, case.settings, gmail) == "sent"
    message = BytesParser(policy=policy.default).parsebytes(gmail.messages[0])
    assert message["Subject"] == "Confirmed"
    assert message["To"] == "bob@example.com"
    assert message.get_body(preferencelist=("plain",)).get_content().strip() == "Original"
    assert list(message.iter_attachments())[0].get_payload(decode=True) == b"confirmed attachment"


def test_uncertain_send_only_reconciles_and_retains_attachments(mail_api):
    case, repo, headers = mail_api
    response = case.client.post(
        "/api/v1/mail/send",
        headers={**headers, "Idempotency-Key": "uncertain"},
        json={"account_id": "acc-1", "to": ["bob@example.com"], "undo_window_seconds": 0},
    )
    assert response.status_code == 202
    gmail = RecordingGmail(ambiguous=True)
    job = repo.claim_due_send_job("worker")
    assert deliver(repo, job, case.settings, gmail) == "reconciling"
    for attempt in range(2, 6):
        # Move only eligibility time; leave lease validation on the real clock.
        repo._db["mail_send_jobs"].update_one(
            {"id": job["id"]},
            {
                "$set": {
                    "send_at": datetime.now(UTC) - timedelta(seconds=1),
                    "send_after": datetime.now(UTC) - timedelta(seconds=1),
                }
            },
        )
        job = repo.claim_due_send_job("worker")
        assert deliver(repo, job, case.settings, gmail) == (
            "delivery_unknown" if attempt == 5 else "reconciling"
        )
    assert len(gmail.messages) == 1
    assert repo.claim_due_send_job("worker") is None
    assert "attachments_expire_at" not in repo._db["mail_send_jobs"].find_one({"id": job["id"]})


def test_concurrent_idempotency_conflicts_are_not_silently_accepted(mail_db):
    repo = MailRepository(mail_db)
    command = SendCommand(
        sender="alice@example.com", to=("bob@example.com",), rfc822_message_id="<one@example.com>"
    )

    def insert(subject):
        try:
            return repo.create_send_job(
                user_id="user",
                mailbox_account_id="account",
                idempotency_key="same",
                command=command,
                payload={"payload_hash": hashlib.sha256(subject.encode()).hexdigest()},
            )
        except MailRepositoryError as exc:
            return exc.code

    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(executor.map(insert, ["first", "second"]))
    assert sum(isinstance(result, dict) for result in results) == 1
    assert "IDEMPOTENCY_CONFLICT" in results


def test_expired_dispatch_claim_cannot_send_again_or_commit(mail_api):
    case, repo, headers = mail_api
    case.client.post(
        "/api/v1/mail/send",
        headers={**headers, "Idempotency-Key": "crash"},
        json={"account_id": "acc-1", "to": ["bob@example.com"], "undo_window_seconds": 0},
    )
    old = repo.claim_due_send_job("same-worker-name")
    assert repo.begin_send_dispatch(old["id"], old["lease_owner"])
    repo._db["mail_send_jobs"].update_one(
        {"id": old["id"]}, {"$set": {"lease_expires_at": datetime.now(UTC) - timedelta(seconds=1)}}
    )
    current = repo.claim_due_send_job("same-worker-name")
    assert current["lease_owner"] != old["lease_owner"]
    assert (
        repo.update_send_job_status(old["id"], claim_owner=old["lease_owner"], status="sent")
        is None
    )
    gmail = RecordingGmail()
    assert deliver(repo, current, case.settings, gmail) == "reconciling"
    assert not gmail.messages


def test_cancel_and_claim_have_one_winner(mail_db):
    from app.mail.repository import SendJobNotCancellableError

    repo = MailRepository(mail_db)
    job = repo.create_send_job(
        user_id="user",
        mailbox_account_id="account",
        idempotency_key="race",
        payload={},
        status="scheduled",
        send_at=datetime.now(UTC) - timedelta(seconds=1),
    )

    def cancel():
        try:
            repo.cancel_send_job("user", job["id"])
            return True
        except SendJobNotCancellableError:
            return False

    with ThreadPoolExecutor(max_workers=2) as pool:
        cancelled = pool.submit(cancel)
        claimed = pool.submit(repo.claim_due_send_job, "worker")
        assert cancelled.result() != (claimed.result() is not None)


def test_snapshot_retention_and_ownership_validation(mail_api):
    case, repo, headers = mail_api
    uploaded = case.client.post(
        "/api/v1/mail/attachments/upload",
        headers=headers,
        data={"account_id": "acc-1"},
        files={"file": ("note.txt", b"retained content", "text/plain")},
    ).json()["attachment"]
    response = case.client.post(
        "/api/v1/mail/send",
        headers={**headers, "Idempotency-Key": "retention"},
        json={"account_id": "acc-1", "to": ["bob@example.com"], "attachment_ids": [uploaded["id"]]},
    )
    assert response.status_code == 202
    job = response.json()["send_job"]
    copied = job["command"]["attachments"][0]["gridfs_file_id"]
    repo.cleanup_send_attachments(now=datetime.now(UTC) + timedelta(days=30))
    with repo.open_attachment_blob(copied) as stream:
        assert stream.read() == b"retained content"
    repo.cancel_send_job(case.user_ctx["user_id"], job["id"])
    assert repo.cleanup_send_attachments(now=datetime.now(UTC) + timedelta(days=8)) == 1
    assert repo.cleanup_send_attachments(now=datetime.now(UTC) + timedelta(days=8)) == 0
    repo._db["mail_attachments"].update_one({"id": uploaded["id"]}, {"$set": {"user_id": "other"}})
    forbidden = case.client.post(
        "/api/v1/mail/send",
        headers={**headers, "Idempotency-Key": "forbidden"},
        json={"account_id": "acc-1", "to": ["bob@example.com"], "attachment_ids": [uploaded["id"]]},
    )
    assert forbidden.status_code == 404


def test_missing_legacy_content_is_held_without_provider_dispatch(mail_api):
    case, repo, _ = mail_api
    repo.create_send_job(
        user_id=case.user_ctx["user_id"],
        mailbox_account_id="acc-1",
        idempotency_key="legacy",
        payload={"subject": "incomplete"},
        status="queued",
    )
    job = repo.claim_due_send_job("worker")
    gmail = RecordingGmail()
    assert deliver(repo, job, case.settings, gmail) == "delivery_unknown"
    assert not gmail.messages


def test_expired_legacy_send_claim_is_reconciled_without_redispatch(mail_api):
    case, repo, _ = mail_api
    created = repo.create_send_job(
        user_id=case.user_ctx["user_id"],
        mailbox_account_id="acc-1",
        idempotency_key="legacy-expired",
        payload={
            "from": "alice@gmail.com",
            "to": ["bob@example.com"],
            "subject": "Legacy",
            "text_body": "Confirmed",
            "html_body": "",
            "rfc822_message_id": "<legacy@example.com>",
        },
        status="sending",
    )
    repo._db["mail_send_jobs"].update_one(
        {"id": created["id"]},
        {
            "$set": {
                "lease_expires_at": datetime.now(UTC) - timedelta(seconds=1),
                "attempts": 1,
            }
        },
    )
    job = repo.claim_due_send_job("new-worker")
    gmail = RecordingGmail()
    assert deliver(repo, job, case.settings, gmail) == "reconciling"
    assert not gmail.messages
