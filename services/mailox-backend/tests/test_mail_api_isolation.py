"""Tests for strict cross-user/workspace isolation (IDOR), 503 MAIL_DISABLED, and metrics."""

from __future__ import annotations

import base64
import importlib.util
import io
import os
import re
import sys
import unittest
from contextlib import contextmanager
from datetime import UTC, datetime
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


class _DummyConn:
    @contextmanager
    def transaction(self) -> Any:
        yield self


class _FakeDeleteResult:
    def __init__(self, deleted_count: int) -> None:
        self.deleted_count = deleted_count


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
    ) -> None:
        for idx, doc in enumerate(self.docs):
            if self._matches(doc, filt):
                self.docs[idx] = self._apply_update(doc, update)
                return
        if upsert:
            new_doc = dict(filt)
            if "$setOnInsert" in update:
                new_doc.update(update["$setOnInsert"])
            new_doc = self._apply_update(new_doc, update)
            self.insert_one(new_doc)

    def update_many(self, filt: dict[str, Any], update: dict[str, Any]) -> None:
        for idx, doc in enumerate(self.docs):
            if self._matches(doc, filt):
                self.docs[idx] = self._apply_update(doc, update)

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
        self._seq = 0

    def upload_from_stream(
        self, filename: str, data: bytes, *, metadata: dict[str, Any] | None = None
    ) -> str:
        self._seq += 1
        fid = f"gfs-{self._seq}"
        self.files[fid] = bytes(data)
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
class MailApiIsolationTests(unittest.TestCase):
    """Verify strict user_id scoping, unverified header rejection, and cascade purge."""

    def setUp(self) -> None:
        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        from app.ai.router import router as ai_router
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
                "NVIDIA_AI_ENABLED": "true",
                "NVIDIA_API_BASE_URL": "https://integrate.api.nvidia.com/v1",
                "NVIDIA_API_KEY": "nvapi-test-key",
                "NVIDIA_MODEL": "meta/llama-3.1-70b-instruct",
            }
        )
        self.fake_db = _FakeMongoDB()
        self.bucket = _FakeGridFSBucket()
        self.app = FastAPI()
        self.app.state.settings = self.settings
        self.app.state.mongo_db = self.fake_db
        self.app.state.mail_gridfs_bucket = self.bucket
        self.app.include_router(mail_router)
        self.app.include_router(ai_router)
        self.app.dependency_overrides[get_db_conn] = lambda: (yield _DummyConn())
        self.client = TestClient(self.app)

        self.user_a = {
            "user_id": "11111111-1111-1111-1111-111111111111",
            "email": "alice@mailox.me",
            "is_active": True,
            "org_id": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
            "workspace_id": "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
            "role": "owner",
        }
        self.user_b = {
            "user_id": "99999999-9999-9999-9999-999999999999",
            "email": "bob@mailox.me",
            "is_active": True,
            "org_id": "cccccccc-cccc-cccc-cccc-cccccccccccc",
            "workspace_id": "dddddddd-dddd-dddd-dddd-dddddddddddd",
            "role": "owner",
        }
        self.token_a = create_access_token(
            user_id=self.user_a["user_id"],
            email=self.user_a["email"],
            org_id=self.user_a["org_id"],
            workspace_id=self.user_a["workspace_id"],
            role="owner",
            secret=self.settings.jwt_secret,
            issuer=self.settings.jwt_issuer,
            audience=self.settings.jwt_audience,
        )
        self.token_b = create_access_token(
            user_id=self.user_b["user_id"],
            email=self.user_b["email"],
            org_id=self.user_b["org_id"],
            workspace_id=self.user_b["workspace_id"],
            role="owner",
            secret=self.settings.jwt_secret,
            issuer=self.settings.jwt_issuer,
            audience=self.settings.jwt_audience,
        )

        # Seed User A data using canonical MailRepository schema
        now = datetime.now(UTC)
        self.fake_db["mailbox_accounts"].insert_one(
            {
                "id": "acc-a",
                "user_id": self.user_a["user_id"],
                "email": "alice@gmail.com",
                "status": "connected",
                "needs_reauth": False,
                "is_default_sender": True,
                "created_at": now,
            }
        )
        self.fake_db["mailbox_credentials"].insert_one(
            {
                "id": "cred-a",
                "mailbox_account_id": "acc-a",
                "user_id": self.user_a["user_id"],
                "encrypted_access_token": b"secret-a",
            }
        )
        self.fake_db["mail_threads"].insert_one(
            {
                "id": "thr-a",
                "mailbox_account_id": "acc-a",
                "external_thread_id": "gt-a",
                "user_id": self.user_a["user_id"],
                "subject": "Confidential Board Deck",
                "label_ids": ["INBOX", "UNREAD"],
                "folders": ["inbox"],
                "is_unread": True,
                "is_starred": False,
                "last_message_at": now,
            }
        )
        self.fake_db["mail_messages"].insert_one(
            {
                "id": "msg-a",
                "mailbox_account_id": "acc-a",
                "thread_id": "thr-a",
                "user_id": self.user_a["user_id"],
                "subject": "Confidential Board Deck",
                "label_ids": ["INBOX", "UNREAD"],
                "is_unread": True,
                "body_text": "Private revenue figures",
                "internal_date": now,
            }
        )
        self.fake_db["mail_drafts"].insert_one(
            {
                "id": "drf-a",
                "mailbox_account_id": "acc-a",
                "user_id": self.user_a["user_id"],
                "subject": "Draft A",
                "revision": 1,
                "status": "active",
                "updated_at": now,
            }
        )
        self.fake_db["mail_send_jobs"].insert_one(
            {
                "id": "snd-a",
                "mailbox_account_id": "acc-a",
                "user_id": self.user_a["user_id"],
                "status": "undo_pending",
                "created_at": now,
            }
        )
        gfs_a = self.bucket.upload_from_stream("secret.pdf", b"%PDF-1.7-secret")
        self.fake_db["mail_draft_attachments"].insert_one(
            {
                "id": "att-a",
                "draft_id": "drf-a",
                "mailbox_account_id": "acc-a",
                "user_id": self.user_a["user_id"],
                "filename": "secret.pdf",
                "mime_type": "application/pdf",
                "content_type": "application/pdf",
                "scan_status": "clean",
                "gridfs_file_id": gfs_a,
            }
        )

    def _lookup_user(self, _conn: Any, uid: str, **_kwargs: Any) -> dict[str, Any] | None:
        if uid == self.user_a["user_id"]:
            return self.user_a
        if uid == self.user_b["user_id"]:
            return self.user_b
        return None

    def test_cross_user_idor_blocked_even_with_spoofed_workspace_headers(self) -> None:
        from app.auth import repository as auth_repo

        self.assertEqual(self.client.get("/api/v1/mail/threads").status_code, 401)
        self.assertEqual(self.client.get("/api/v1/mail/accounts").status_code, 401)

        spoof_headers = {
            "Authorization": f"Bearer {self.token_b}",
            "X-Workspace-Id": self.user_a["workspace_id"],
            "X-Org-Id": self.user_a["org_id"],
        }

        with patch.object(
            auth_repo, "get_user_with_workspace_by_id", side_effect=self._lookup_user
        ):
            self.assertEqual(
                self.client.get("/api/v1/mail/accounts", headers=spoof_headers).json()["accounts"],
                [],
            )
            self.assertEqual(
                self.client.get("/api/v1/mail/threads", headers=spoof_headers).json()["threads"],
                [],
            )
            self.assertEqual(
                self.client.get("/api/v1/mail/drafts", headers=spoof_headers).json()["drafts"],
                [],
            )

            self.assertEqual(
                self.client.get("/api/v1/mail/threads/thr-a", headers=spoof_headers).status_code,
                404,
            )
            self.assertEqual(
                self.client.get(
                    "/api/v1/mail/attachments/att-a", headers=spoof_headers
                ).status_code,
                404,
            )
            self.assertEqual(
                self.client.patch(
                    "/api/v1/mail/accounts/acc-a",
                    headers=spoof_headers,
                    json={"display_name": "Hijacked"},
                ).status_code,
                404,
            )
            self.assertEqual(
                self.client.delete(
                    "/api/v1/mail/accounts/acc-a", headers=spoof_headers
                ).status_code,
                404,
            )
            self.assertEqual(
                self.client.patch(
                    "/api/v1/mail/drafts/drf-a",
                    headers=spoof_headers,
                    json={"expected_revision": 1, "subject": "Hijacked"},
                ).status_code,
                404,
            )
            self.assertEqual(
                self.client.post(
                    "/api/v1/mail/send-jobs/snd-a/cancel", headers=spoof_headers
                ).status_code,
                404,
            )
            self.assertEqual(
                self.client.post(
                    "/api/v1/mail/threads/batch",
                    headers=spoof_headers,
                    json={"thread_ids": ["thr-a"], "action": "trash"},
                ).status_code,
                404,
            )

            self.client.patch(
                "/api/v1/mail/preferences",
                headers=spoof_headers,
                json={"ai_consent_granted": True},
            )
            self.assertEqual(
                self.client.post(
                    "/api/v1/ai/summarize",
                    headers=spoof_headers,
                    json={"thread_id": "thr-a"},
                ).status_code,
                404,
            )

    def test_batch_mutation_sse_cascade_delete_and_disabled_503(self) -> None:
        from app.auth import repository as auth_repo
        from app.config import load_settings

        headers_a = {"Authorization": f"Bearer {self.token_a}"}
        with patch.object(
            auth_repo, "get_user_with_workspace_by_id", side_effect=self._lookup_user
        ):
            batch_resp = self.client.post(
                "/api/v1/mail/threads/batch",
                headers=headers_a,
                json={"thread_ids": ["thr-a"], "action": "mark_read"},
            )
            self.assertEqual(batch_resp.status_code, 200)
            self.assertEqual(batch_resp.json()["updated_count"], 1)
            updated_thr = self.fake_db["mail_threads"].find_one({"id": "thr-a"})
            self.assertFalse(updated_thr["is_unread"])
            self.assertNotIn("UNREAD", updated_thr["label_ids"])

            with self.client.stream(
                "GET", "/api/v1/mail/events?max_polls=1", headers=headers_a
            ) as ev_resp:
                self.assertEqual(ev_resp.status_code, 200)
                self.assertIn("text/event-stream", ev_resp.headers.get("content-type", ""))
                body = "".join(ev_resp.iter_text())
                self.assertIn("threads_updated", body)

            metrics = self.client.get("/api/v1/mail/metrics")
            self.assertEqual(metrics.status_code, 200)
            self.assertEqual(metrics.json()["accounts_connected"], 1)
            self.assertNotIn("alice@gmail.com", metrics.text)
            self.assertNotIn("Confidential Board Deck", metrics.text)

            del_resp = self.client.delete("/api/v1/mail/accounts/acc-a", headers=headers_a)
            self.assertEqual(del_resp.status_code, 200)
            self.assertEqual(self.fake_db["mailbox_accounts"].count_documents(), 0)
            self.assertEqual(self.fake_db["mailbox_credentials"].count_documents(), 0)
            self.assertEqual(self.fake_db["mail_threads"].count_documents(), 0)
            self.assertEqual(self.fake_db["mail_messages"].count_documents(), 0)
            self.assertEqual(self.fake_db["mail_drafts"].count_documents(), 0)
            self.assertEqual(self.fake_db["mail_draft_attachments"].count_documents(), 0)
            self.assertEqual(len(self.bucket.files), 0)

            self.app.state.settings = load_settings(
                {
                    "APP_ENV": "development",
                    "JWT_SECRET": "test-jwt-secret-key-at-least-32-chars-long",
                    "GMAIL_SYNC_ENABLED": "false",
                }
            )
            disabled = self.client.get("/api/v1/mail/threads", headers=headers_a)
            self.assertEqual(disabled.status_code, 503)
            self.assertEqual(disabled.json()["detail"]["code"], "MAIL_DISABLED")
            self.assertEqual(self.client.get("/api/v1/mail/metrics").status_code, 200)


if __name__ == "__main__":
    unittest.main()
