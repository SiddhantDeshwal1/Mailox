"""Tests for Pub/Sub webhooks, magic-byte/GridFS attachments, 404 rebuild, and nh3 MIME."""

from __future__ import annotations

import base64
import importlib.util
import io
import json
import os
import re
import sys
import unittest
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from unittest.mock import patch

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

HAS_API_DEPS = all(
    importlib.util.find_spec(mod) is not None
    for mod in ("fastapi", "httpx", "argon2", "jwt", "psycopg", "pymongo", "cryptography")
)
HAS_NH3 = importlib.util.find_spec("nh3") is not None


class _DummyConn:
    @contextmanager
    def transaction(self) -> Any:
        yield self


class _FakeDeleteResult:
    def __init__(self, deleted_count: int) -> None:
        self.deleted_count = deleted_count


class _FakeUpdateResult:
    def __init__(self, matched_count: int, modified_count: int) -> None:
        self.matched_count = matched_count
        self.modified_count = modified_count


class _FakeCursor:
    def __init__(self, docs: list[dict[str, Any]]) -> None:
        self._docs = list(docs)

    def sort(self, key_or_list: Any, direction: int | None = None) -> _FakeCursor:
        pairs = (
            [(key_or_list, direction or 1)] if isinstance(key_or_list, str) else list(key_or_list)
        )
        for field, order in reversed(pairs):
            self._docs.sort(
                key=lambda d: (d.get(field) is None, str(d.get(field) or "")),
                reverse=(order < 0),
            )
        return self

    def limit(self, n: int) -> _FakeCursor:
        self._docs = self._docs[:n]
        return self

    def __iter__(self) -> Any:
        return iter(self._docs)


class _FakeCollection:
    def __init__(self) -> None:
        self.docs: list[dict[str, Any]] = []

    @staticmethod
    def _matches(doc: dict[str, Any], filt: dict[str, Any]) -> bool:
        for k, v in filt.items():
            if k == "$or":
                if not any(_FakeCollection._matches(doc, sub) for sub in v):
                    return False
                continue
            if k == "$and":
                if not all(_FakeCollection._matches(doc, sub) for sub in v):
                    return False
                continue
            val = doc.get(k)
            if isinstance(v, dict):
                if "$in" in v and val not in v["$in"]:
                    return False
                if "$nin" in v:
                    if isinstance(val, list):
                        if any(item in v["$nin"] for item in val):
                            return False
                    elif val in v["$nin"]:
                        return False
                if "$all" in v and (
                    not isinstance(val, list) or not all(item in val for item in v["$all"])
                ):
                    return False
                if "$ne" in v and val == v["$ne"]:
                    return False
                if "$gt" in v and not (val is not None and val > v["$gt"]):
                    return False
                if "$lte" in v and not (val is not None and val <= v["$lte"]):
                    return False
                if "$regex" in v:
                    flags = re.IGNORECASE if "i" in str(v.get("$options", "")) else 0
                    target = (
                        " ".join(str(x) for x in val) if isinstance(val, list) else str(val or "")
                    )
                    if not re.search(v["$regex"], target, flags):
                        return False
            else:
                if isinstance(val, list):
                    if v not in val:
                        return False
                elif val != v:
                    return False
        return True

    @staticmethod
    def _apply_update(doc: dict[str, Any], update: dict[str, Any]) -> dict[str, Any]:
        updated = dict(doc)
        if "$set" in update:
            updated.update(update["$set"])
        if "$inc" in update:
            for k, delta in update["$inc"].items():
                updated[k] = updated.get(k, 0) + delta
        if "$addToSet" in update:
            for k, item in update["$addToSet"].items():
                lst = list(updated.get(k) or [])
                if item not in lst:
                    lst.append(item)
                updated[k] = lst
        if "$pull" in update:
            for k, item in update["$pull"].items():
                lst = list(updated.get(k) or [])
                updated[k] = [x for x in lst if x != item]
        return updated

    def find_one(
        self, filt: dict[str, Any], *, sort: list[tuple[str, int]] | None = None
    ) -> dict[str, Any] | None:
        matches = [dict(d) for d in self.docs if self._matches(d, filt)]
        if sort:
            matches = list(_FakeCursor(matches).sort(sort))
        return matches[0] if matches else None

    def find(
        self,
        filt: dict[str, Any] | None = None,
        projection: dict[str, Any] | None = None,
    ) -> _FakeCursor:
        del projection
        filt = filt or {}
        return _FakeCursor([dict(d) for d in self.docs if self._matches(d, filt)])

    def count_documents(self, filt: dict[str, Any] | None = None) -> int:
        return len(list(self.find(filt)))

    def insert_one(self, doc: dict[str, Any]) -> None:
        stored = dict(doc)
        stored.setdefault("_id", stored.get("id") or f"obj-{len(self.docs) + 1}")
        self.docs.append(stored)

    def update_one(
        self, filt: dict[str, Any], update: dict[str, Any], *, upsert: bool = False
    ) -> _FakeUpdateResult:
        for idx, doc in enumerate(self.docs):
            if self._matches(doc, filt):
                self.docs[idx] = self._apply_update(doc, update)
                return _FakeUpdateResult(1, 1)
        if upsert:
            new_doc = dict(filt)
            if "$setOnInsert" in update:
                new_doc.update(update["$setOnInsert"])
            new_doc = self._apply_update(new_doc, update)
            self.insert_one(new_doc)
            return _FakeUpdateResult(0, 1)
        return _FakeUpdateResult(0, 0)

    def find_one_and_update(
        self,
        filt: dict[str, Any],
        update: dict[str, Any],
        *,
        upsert: bool = False,
        sort: list[tuple[str, int]] | None = None,
        return_document: Any = None,
    ) -> dict[str, Any] | None:
        matches = [(idx, doc) for idx, doc in enumerate(self.docs) if self._matches(doc, filt)]
        if matches:
            idx, doc = matches[0]
            before = dict(doc)
            updated = self._apply_update(doc, update)
            self.docs[idx] = updated
            return (
                dict(before) if str(return_document) == "ReturnDocument.BEFORE" else dict(updated)
            )
        if upsert:
            new_doc = {k: v for k, v in filt.items() if not isinstance(v, dict)}
            if "$setOnInsert" in update:
                new_doc.update(update["$setOnInsert"])
            new_doc = self._apply_update(new_doc, update)
            self.insert_one(new_doc)
            return dict(self.docs[-1])
        return None

    def delete_one(self, filt: dict[str, Any]) -> _FakeDeleteResult:
        for idx, doc in enumerate(self.docs):
            if self._matches(doc, filt):
                self.docs.pop(idx)
                return _FakeDeleteResult(1)
        return _FakeDeleteResult(0)

    def delete_many(self, filt: dict[str, Any]) -> _FakeDeleteResult:
        before = len(self.docs)
        self.docs = [d for d in self.docs if not self._matches(d, filt)]
        return _FakeDeleteResult(before - len(self.docs))


class _FakeGridFSBucket:
    def __init__(self) -> None:
        self.files: dict[str, bytes] = {}
        self.metadata: dict[str, dict[str, Any]] = {}
        self._seq = 0

    def upload_from_stream(
        self, filename: str, data: bytes, *, metadata: dict[str, Any] | None = None
    ) -> str:
        self._seq += 1
        fid = f"gfs-{self._seq}"
        self.files[fid] = bytes(data)
        self.metadata[fid] = dict(metadata or {})
        return fid

    def open_download_stream(self, file_id: str) -> io.BytesIO:
        return io.BytesIO(self.files[str(file_id)])

    def delete(self, file_id: str) -> None:
        self.files.pop(str(file_id), None)


class _FakeMongoDB:
    def __init__(self) -> None:
        self._cols: dict[str, _FakeCollection] = {}

    def __getitem__(self, name: str) -> _FakeCollection:
        if name not in self._cols:
            self._cols[name] = _FakeCollection()
        return self._cols[name]


@unittest.skipUnless(
    HAS_API_DEPS,
    "Requires fastapi, httpx, argon2-cffi, PyJWT, psycopg, pymongo, cryptography",
)
class PubSubAndAttachmentTests(unittest.TestCase):
    """Test Pub/Sub webhook OIDC/replay handling and attachment magic-byte/GridFS behavior."""

    def setUp(self) -> None:
        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        from app.config import load_settings
        from app.db import get_db_conn
        from app.mail.router import router as mail_router
        from app.security import create_access_token

        enc_key = base64.urlsafe_b64encode(os.urandom(32)).decode("ascii")
        self.settings = load_settings(
            {
                "APP_ENV": "development",
                "JWT_SECRET": "test-jwt-secret-key-at-least-32-chars-long",
                "PUBLIC_WEB_URL": "http://localhost:3000",
                "PUBLIC_API_URL": "http://localhost:8000",
                "GMAIL_SYNC_ENABLED": "true",
                "GMAIL_OAUTH_ENCRYPTION_KEY": f"v1:{enc_key}",
                "GOOGLE_PUBSUB_PUSH_AUDIENCE": "https://api.mailox.me/api/v1/mail/webhooks/google",
                "GOOGLE_PUBSUB_PUSH_SA_EMAIL": "pubsub-push@mailox-prod.iam.gserviceaccount.com",
                "ATTACHMENT_MAX_BYTES": "1024",
                "ATTACHMENT_SCAN_MODE": "disabled",
            }
        )
        self.fake_db = _FakeMongoDB()
        self.bucket = _FakeGridFSBucket()
        self.app = FastAPI()
        self.app.state.settings = self.settings
        self.app.state.mongo_db = self.fake_db
        self.app.state.mail_gridfs_bucket = self.bucket
        self.app.include_router(mail_router)
        self.app.dependency_overrides[get_db_conn] = lambda: (yield _DummyConn())
        self.client = TestClient(self.app)

        self.user_ctx = {
            "user_id": "11111111-1111-1111-1111-111111111111",
            "email": "alice@mailox.me",
            "is_active": True,
            "org_id": "22222222-2222-2222-2222-222222222222",
            "workspace_id": "33333333-3333-3333-3333-333333333333",
            "role": "owner",
        }
        self.token = create_access_token(
            user_id=self.user_ctx["user_id"],
            email=self.user_ctx["email"],
            org_id=self.user_ctx["org_id"],
            workspace_id=self.user_ctx["workspace_id"],
            role="owner",
            secret=self.settings.jwt_secret,
            issuer=self.settings.jwt_issuer,
            audience=self.settings.jwt_audience,
        )

    def test_pubsub_webhook_oidc_verification_and_replay_dedup(self) -> None:
        from app.mail import pubsub as mail_pubsub

        self.fake_db["mailbox_accounts"].insert_one(
            {
                "id": "acc-1",
                "user_id": self.user_ctx["user_id"],
                "email": "alice@gmail.com",
                "status": "connected",
                "sync_enabled": True,
            }
        )

        def _fake_verify(
            auth: str | None, *, audience: str, expected_sa_email: str
        ) -> dict[str, Any]:
            if auth != "Bearer valid-oidc-jwt":
                raise ValueError("Invalid OIDC token")
            return {"aud": audience, "email": expected_sa_email}

        payload_bytes = json.dumps(
            {"emailAddress": "alice@gmail.com", "historyId": "987654"}
        ).encode("utf-8")
        encoded_data = base64.b64encode(payload_bytes).decode("ascii")
        push_body = {
            "message": {"data": encoded_data, "messageId": "msg-dedup-1"},
            "subscription": "projects/p/subscriptions/s",
        }

        with patch.object(mail_pubsub, "verify_pubsub_oidc_bearer", side_effect=_fake_verify):
            bad = self.client.post(
                "/api/v1/mail/webhooks/google",
                headers={"Authorization": "Bearer forged-jwt"},
                json=push_body,
            )
            self.assertEqual(bad.status_code, 401)

            ok1 = self.client.post(
                "/api/v1/mail/webhooks/google",
                headers={"Authorization": "Bearer valid-oidc-jwt"},
                json=push_body,
            )
            self.assertEqual(ok1.status_code, 200)
            self.assertEqual(ok1.json(), {"ok": True})
            self.assertEqual(self.fake_db["mail_sync_jobs"].count_documents(), 1)

            ok2 = self.client.post(
                "/api/v1/mail/webhooks/google",
                headers={"Authorization": "Bearer valid-oidc-jwt"},
                json=push_body,
            )
            self.assertEqual(ok2.status_code, 200)
            self.assertEqual(self.fake_db["mail_sync_jobs"].count_documents(), 1)

    def test_attachment_magic_bytes_size_limit_and_headers(self) -> None:
        from app.auth import repository as auth_repo

        with patch.object(auth_repo, "get_user_with_workspace_by_id", return_value=self.user_ctx):
            exe_resp = self.client.post(
                "/api/v1/mail/attachments/upload",
                headers={"Authorization": f"Bearer {self.token}"},
                files={"file": ("invoice.pdf", b"MZ\x90\x00evil-pe", "application/pdf")},
            )
            self.assertEqual(exe_resp.status_code, 400)

            elf_resp = self.client.post(
                "/api/v1/mail/attachments/upload",
                headers={"Authorization": f"Bearer {self.token}"},
                files={"file": ("doc.txt", b"\x7fELF\x02\x01\x01", "text/plain")},
            )
            self.assertEqual(elf_resp.status_code, 400)

            sh_resp = self.client.post(
                "/api/v1/mail/attachments/upload",
                headers={"Authorization": f"Bearer {self.token}"},
                files={"file": ("notes.txt", b"#!/bin/bash\nrm -rf /", "text/plain")},
            )
            self.assertEqual(sh_resp.status_code, 400)

            big_resp = self.client.post(
                "/api/v1/mail/attachments/upload",
                headers={"Authorization": f"Bearer {self.token}"},
                files={"file": ("big.pdf", b"%PDF-1.7\n" + b"A" * 1500, "application/pdf")},
            )
            self.assertEqual(big_resp.status_code, 413)

            pdf_bytes = b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n"
            ok_resp = self.client.post(
                "/api/v1/mail/attachments/upload",
                headers={"Authorization": f"Bearer {self.token}"},
                files={"file": ("statement.pdf", pdf_bytes, "application/pdf")},
            )
            self.assertEqual(ok_resp.status_code, 201)
            att = ok_resp.json()["attachment"]
            self.assertEqual(att["scan_status"], "clean")
            self.assertEqual(att["content_type"], "application/pdf")

            dl_resp = self.client.get(
                f"/api/v1/mail/attachments/{att['id']}",
                headers={"Authorization": f"Bearer {self.token}"},
            )
            self.assertEqual(dl_resp.status_code, 200)
            self.assertEqual(dl_resp.content, pdf_bytes)
            self.assertEqual(dl_resp.headers.get("cache-control"), "private, no-store")
            self.assertEqual(dl_resp.headers.get("x-content-type-options"), "nosniff")
            self.assertIn("attachment;", dl_resp.headers.get("content-disposition", ""))

    def test_attachment_on_demand_gmail_fetch_and_cache(self) -> None:
        from app.auth import repository as auth_repo
        from app.mail import gmail_client
        from app.mail.crypto import AesGcmTokenCipher
        from app.mail.repository import MailRepository

        cipher = AesGcmTokenCipher(self.settings.gmail_oauth_encryption_key)
        repo = MailRepository(self.fake_db, gridfs_bucket=self.bucket, cipher=cipher)
        repo.upsert_connected_mailbox(
            user_id=self.user_ctx["user_id"],
            provider_account_id="sub-1",
            email="alice@gmail.com",
            display_name="Alice",
            access_token="gmail-access-token",
            refresh_token="1//refresh",
            expires_at=datetime.now(UTC) + timedelta(hours=1),
            granted_scopes=["https://www.googleapis.com/auth/gmail.modify"],
            mailbox_account_id="acc-1",
        )
        self.fake_db["mail_attachments"].insert_one(
            {
                "id": "att-gmail-1",
                "attachment_id": "att-gmail-1",
                "user_id": self.user_ctx["user_id"],
                "mailbox_account_id": "acc-1",
                "filename": "photo.png",
                "content_type": "image/png",
                "scan_status": "clean",
                "gmail_message_id": "gm-1",
                "gmail_attachment_id": "ga-1",
                "gridfs_file_id": None,
            }
        )

        with (
            patch.object(
                gmail_client,
                "get_message_attachment",
                return_value=b"\x89PNG\r\n\x1a\nfake-png",
            ),
            patch.object(auth_repo, "get_user_with_workspace_by_id", return_value=self.user_ctx),
        ):
            dl = self.client.get(
                "/api/v1/mail/attachments/att-gmail-1",
                headers={"Authorization": f"Bearer {self.token}"},
            )
        self.assertEqual(dl.status_code, 200)
        self.assertEqual(dl.content, b"\x89PNG\r\n\x1a\nfake-png")
        cached = self.fake_db["mail_attachments"].find_one({"id": "att-gmail-1"})
        self.assertIsNotNone(cached["gridfs_file_id"])
        self.assertIsNotNone(cached["expires_at"])

    def test_worker_watch_import_and_history_404_full_rebuild(self) -> None:
        from app.mail.crypto import AesGcmTokenCipher
        from app.mail.gmail_client import GmailHistoryExpiredError
        from app.mail.repository import MailRepository
        from app.mail.worker import process_sync_job

        cipher = AesGcmTokenCipher(self.settings.gmail_oauth_encryption_key)
        repo = MailRepository(self.fake_db, gridfs_bucket=self.bucket, cipher=cipher)
        repo.upsert_connected_mailbox(
            user_id=self.user_ctx["user_id"],
            provider_account_id="sub-1",
            email="alice@gmail.com",
            display_name="Alice",
            access_token="gmail-access-token",
            refresh_token="1//refresh",
            expires_at=datetime.now(UTC) + timedelta(hours=1),
            granted_scopes=["https://www.googleapis.com/auth/gmail.modify"],
            mailbox_account_id="acc-1",
        )
        repo.update_sync_state(
            "acc-1", self.user_ctx["user_id"], history_id="100", initial_sync_completed=True
        )

        class _FakeGmailClient:
            def watch_mailbox(self, *_args: Any, **_kwargs: Any) -> dict[str, Any]:
                return {"historyId": "250", "expiration": "1767225600000"}

            def list_labels(self, *_args: Any, **_kwargs: Any) -> list[dict[str, Any]]:
                return [{"id": "INBOX", "name": "INBOX", "type": "system"}]

            def list_messages(self, *_args: Any, **_kwargs: Any) -> dict[str, Any]:
                return {"messages": []}

            history_calls = 0

            def list_history(self, *_args: Any, **_kwargs: Any) -> dict[str, Any]:
                self.history_calls += 1
                if self.history_calls == 1:
                    raise GmailHistoryExpiredError("history expired", status_code=404)
                return {"historyId": "250", "history": []}

        job = repo.enqueue_sync_job(
            user_id=self.user_ctx["user_id"],
            mailbox_account_id="acc-1",
            job_type="history_sync",
            payload={"history_id": "200"},
        )
        job = repo.claim_next_sync_job("worker-test-1")
        from dataclasses import replace

        test_settings = replace(
            self.settings,
            google_pubsub_topic="projects/alpha-home-01-mailox/topics/mailox-gmail-watch",
        )
        outcome = process_sync_job(
            repo,
            _FakeGmailClient(),  # type: ignore[arg-type]
            job,
            test_settings,
            claim_owner=job["lease_owner"],
        )
        self.assertEqual(outcome, "completed")
        sync_state = repo.get_sync_state("acc-1")
        self.assertIsNotNone(sync_state)
        self.assertEqual(sync_state["history_id"], "250")
        self.assertIsNotNone(sync_state["last_full_rebuild_at"])


@unittest.skipUnless(HAS_NH3, "Requires nh3")
class MimeSanitizationTests(unittest.TestCase):
    """Test nh3 XSS/form/tracking-image blocking and CID rewrite."""

    def test_sanitize_blocks_xss_forms_tracking_pixels_and_rewrites_cid(self) -> None:
        from app.mail.html_sanitizer import sanitize_email_html

        dirty_html = (
            "<div>Hello <script>alert(1)</script>"
            '<img src="x" onerror="alert(2)">'
            '<form action="https://evil.test"><input type="password"/></form>'
            '<img src="https://tracker.evil.test/pixel.png" width="1" height="1" />'
            '<img src="cid:inline-logo-1" alt="Logo" />'
            "</div>"
        )
        clean_html, has_remote = sanitize_email_html(
            dirty_html,
            cid_url_map={"inline-logo-1": "/api/v1/mail/attachments/att-logo"},
            allow_remote_images=False,
        )
        self.assertTrue(has_remote)
        self.assertNotIn("<script", clean_html.lower())
        self.assertNotIn("onerror", clean_html.lower())
        self.assertNotIn("<form", clean_html.lower())
        self.assertNotRegex(clean_html, r'(?<!-)\bsrc="https://tracker\.evil\.test')
        self.assertIn('data-remote-src="https://tracker.evil.test/pixel.png"', clean_html)
        self.assertIn("/api/v1/mail/attachments/att-logo", clean_html)


if __name__ == "__main__":
    unittest.main()
