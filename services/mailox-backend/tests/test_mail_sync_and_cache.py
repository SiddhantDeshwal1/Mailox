"""Unit tests for TTL/LRU caching, OAuth refresh on API routes, MIME CID attachments, and search."""

from __future__ import annotations

import base64
import importlib.util
import io
import os
import re
import sys
import time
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
                if "$exists" in v:
                    exists = k in doc
                    if bool(v["$exists"]) != exists:
                        return False
                if "$in" in v:
                    if isinstance(val, list):
                        if not any(item in v["$in"] for item in val):
                            return False
                    elif val not in v["$in"]:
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
            new_doc = {k: v for k, v in filt.items() if not isinstance(v, dict)}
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
        if sort and matches:
            sorted_docs = list(_FakeCursor([doc for _, doc in matches]).sort(sort))
            first_doc = sorted_docs[0]
            matches = [(idx, doc) for idx, doc in matches if doc is first_doc or doc == first_doc]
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
        del filename, metadata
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


class CacheAndConfigUnitTests(unittest.TestCase):
    """Test TtlLruCache semantics and Settings MONGODB_DB fallback."""

    def test_ttl_lru_cache_expiration_eviction_and_prefix_invalidation(self) -> None:
        from app.cache import TtlLruCache

        cache = TtlLruCache(maxsize=2, default_ttl=5.0)
        cache.set("u1:a", "val-a")
        cache.set("u1:b", "val-b")
        # Access u1:a so u1:b becomes least recently used.
        self.assertEqual(cache.get("u1:a"), "val-a")
        cache.set("u2:c", "val-c")
        self.assertIsNone(cache.get("u1:b"))
        self.assertEqual(cache.get("u1:a"), "val-a")
        self.assertEqual(cache.get("u2:c"), "val-c")

        # Prefix invalidation removes matching entries only.
        removed = cache.delete_prefix("u1:")
        self.assertEqual(removed, 1)
        self.assertIsNone(cache.get("u1:a"))
        self.assertEqual(cache.get("u2:c"), "val-c")

        # TTL expiration.
        cache.set("ephemeral", "soon-gone", ttl_seconds=0.05)
        self.assertEqual(cache.get("ephemeral"), "soon-gone")
        time.sleep(0.08)
        self.assertIsNone(cache.get("ephemeral"))

        cache.clear()
        self.assertEqual(len(cache), 0)

    def test_mongodb_db_env_fallback_in_load_settings(self) -> None:
        from app.config import load_settings

        s_default = load_settings({})
        self.assertEqual(s_default.mongodb_db_name, "mailox_mail")

        s_fallback = load_settings({"MONGODB_DB": "  legacy_mail_db  "})
        self.assertEqual(s_fallback.mongodb_db_name, "legacy_mail_db")

        s_primary = load_settings(
            {"MONGODB_DB_NAME": "  primary_mail_db ", "MONGODB_DB": "legacy_mail_db"}
        )
        self.assertEqual(s_primary.mongodb_db_name, "primary_mail_db")

        s_blank_primary = load_settings({"MONGODB_DB_NAME": "   ", "MONGODB_DB": "fallback_db"})
        self.assertEqual(s_blank_primary.mongodb_db_name, "fallback_db")


@unittest.skipUnless(
    HAS_API_DEPS,
    "Requires fastapi, httpx, argon2-cffi, PyJWT, psycopg, pymongo, cryptography",
)
class MailSyncAndCacheRouterTests(unittest.TestCase):
    """Integration tests for mail caching, OAuth token refresh, CID attachments, and search."""

    def _clear_all_caches(self) -> None:
        from app.cache import (
            attachment_blob_cache,
            labels_cache,
            preferences_cache,
            user_workspace_cache,
        )

        user_workspace_cache.clear()
        preferences_cache.clear()
        labels_cache.clear()
        attachment_blob_cache.clear()

    def setUp(self) -> None:
        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        from app.ai.router import router as ai_router
        from app.config import load_settings
        from app.db import get_db_conn
        from app.mail.crypto import AesGcmTokenCipher
        from app.mail.repository import MailRepository
        from app.mail.router import router as mail_router
        from app.security import create_access_token

        self._clear_all_caches()
        enc_key = base64.urlsafe_b64encode(os.urandom(32)).decode("ascii")
        self.settings = load_settings(
            {
                "APP_ENV": "development",
                "JWT_SECRET": "test-jwt-secret-key-at-least-32-chars-long",
                "PUBLIC_WEB_URL": "http://localhost:3000",
                "PUBLIC_API_URL": "http://localhost:8000",
                "GMAIL_SYNC_ENABLED": "true",
                "GMAIL_OAUTH_ENCRYPTION_KEY": f"v1:{enc_key}",
                "GOOGLE_OAUTH_ENABLED": "true",
                "GOOGLE_CLIENT_ID": "test-client-id",
                "GOOGLE_CLIENT_SECRET": "test-client-secret",
                "ATTACHMENT_MAX_BYTES": "1048576",
                "ATTACHMENT_SCAN_MODE": "disabled",
            }
        )
        self.fake_db = _FakeMongoDB()
        self.bucket = _FakeGridFSBucket()
        self.cipher = AesGcmTokenCipher(self.settings.gmail_oauth_encryption_key)
        self.repo = MailRepository(self.fake_db, gridfs_bucket=self.bucket, cipher=self.cipher)
        self.app = FastAPI()
        self.app.state.settings = self.settings
        self.app.state.mongo_db = self.fake_db
        self.app.state.mail_gridfs_bucket = self.bucket
        self.app.state.mail_repository = self.repo
        self.app.include_router(mail_router)
        self.app.include_router(ai_router)
        self.app.dependency_overrides[get_db_conn] = lambda: (yield _DummyConn())
        self.client = TestClient(self.app)

        self.user_ctx = {
            "user_id": "22222222-2222-2222-2222-222222222222",
            "email": "alice@mailox.me",
            "is_active": True,
            "org_id": "33333333-3333-3333-3333-333333333333",
            "workspace_id": "44444444-4444-4444-4444-444444444444",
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
        self.headers = {"Authorization": f"Bearer {self.token}"}

    def tearDown(self) -> None:
        self._clear_all_caches()

    def test_preferences_cache_hit_and_invalidation_on_patch(self) -> None:
        from app.auth import repository as auth_repo

        with (
            patch.object(
                auth_repo, "get_user_with_workspace_by_id", return_value=self.user_ctx
            ) as user_lookup,
            patch.object(
                self.repo,
                "get_or_create_preferences",
                wraps=self.repo.get_or_create_preferences,
            ) as pref_spy,
        ):
            r1 = self.client.get("/api/v1/mail/preferences", headers=self.headers)
            self.assertEqual(r1.status_code, 200)
            self.assertEqual(r1.json()["preferences"]["density"], "comfortable")
            self.assertEqual(pref_spy.call_count, 1)
            self.assertEqual(user_lookup.call_count, 1)

            # Second GET should hit both user_workspace_cache and preferences_cache.
            r2 = self.client.get("/api/v1/mail/preferences", headers=self.headers)
            self.assertEqual(r2.status_code, 200)
            self.assertEqual(pref_spy.call_count, 1)
            self.assertEqual(user_lookup.call_count, 1)

            # PATCH updates MongoDB and invalidates preferences_cache.
            patched = self.client.patch(
                "/api/v1/mail/preferences",
                headers=self.headers,
                json={"density": "compact", "ai_consent_granted": True},
            )
            self.assertEqual(patched.status_code, 200)
            self.assertEqual(patched.json()["preferences"]["density"], "compact")

            r3 = self.client.get("/api/v1/mail/preferences", headers=self.headers)
            self.assertEqual(r3.status_code, 200)
            self.assertEqual(r3.json()["preferences"]["density"], "compact")
            self.assertTrue(r3.json()["preferences"]["ai_consent_granted"])
            self.assertEqual(pref_spy.call_count, 2)

    def test_starred_filter_remote_gmail_search_and_label_counts(self) -> None:
        from app.auth import repository as auth_repo
        from app.mail import gmail_client

        self.repo.upsert_connected_mailbox(
            user_id=self.user_ctx["user_id"],
            provider_account_id="sub-1",
            email="alice@gmail.com",
            display_name="Alice",
            access_token="valid-token",
            refresh_token="1//refresh",
            expires_at=datetime.now(UTC) + timedelta(hours=1),
            granted_scopes=["https://www.googleapis.com/auth/gmail.modify"],
            mailbox_account_id="acc-1",
        )
        now = datetime.now(UTC)
        self.fake_db["mail_threads"].insert_one(
            {
                "id": "thr-starred",
                "external_thread_id": "gt-starred",
                "mailbox_account_id": "acc-1",
                "user_id": self.user_ctx["user_id"],
                "subject": "Starred Invoice",
                "snippet": "PDF attached",
                "participants": [{"name": "Billing", "email": "billing@vendor.com"}],
                "participant_emails": ["billing@vendor.com"],
                "label_ids": ["INBOX", "STARRED"],
                "folders": ["inbox", "starred", "all"],
                "is_starred": True,
                "is_unread": True,
                "has_attachments": True,
                "last_message_at": now,
            }
        )
        self.fake_db["mail_threads"].insert_one(
            {
                "id": "thr-plain",
                "external_thread_id": "gt-plain",
                "mailbox_account_id": "acc-1",
                "user_id": self.user_ctx["user_id"],
                "subject": "Newsletter",
                "snippet": "Weekly digest",
                "participants": [{"name": "News", "email": "news@example.com"}],
                "participant_emails": ["news@example.com"],
                "label_ids": ["INBOX"],
                "folders": ["inbox", "all"],
                "is_starred": False,
                "is_unread": False,
                "has_attachments": False,
                "last_message_at": now - timedelta(minutes=5),
            }
        )
        self.repo.upsert_labels(
            "acc-1",
            self.user_ctx["user_id"],
            [
                {
                    "id": "INBOX",
                    "name": "INBOX",
                    "type": "system",
                    "threadsTotal": 12,
                    "threadsUnread": 4,
                    "messagesTotal": 20,
                    "messagesUnread": 7,
                },
                {
                    "id": "Label_1",
                    "name": "Receipts",
                    "type": "user",
                    "messagesTotal": 5,
                    "messagesUnread": 2,
                },
            ],
        )

        with patch.object(auth_repo, "get_user_with_workspace_by_id", return_value=self.user_ctx):
            # starred=true filter
            starred_resp = self.client.get(
                "/api/v1/mail/threads?starred=true", headers=self.headers
            )
            self.assertEqual(starred_resp.status_code, 200)
            starred_ids = [t["id"] for t in starred_resp.json()["threads"]]
            self.assertEqual(starred_ids, ["thr-starred"])

            # cached search with has_attachment + from_email
            cached_search = self.client.get(
                "/api/v1/mail/search?q=Invoice&has_attachment=true&from_email=billing@vendor.com",
                headers=self.headers,
            )
            self.assertEqual(cached_search.status_code, 200)
            self.assertEqual([t["id"] for t in cached_search.json()["threads"]], ["thr-starred"])

            # remote Gmail search mode=gmail matching threadId
            with patch.object(
                gmail_client,
                "list_messages",
                create=True,
                return_value={"messages": [{"id": "gm-1", "threadId": "gt-starred"}]},
            ) as list_mock:
                remote_search = self.client.get(
                    "/api/v1/mail/search?q=Invoice&mode=gmail&has_attachment=true&from_email=billing@vendor.com",
                    headers=self.headers,
                )
            self.assertEqual(remote_search.status_code, 200)
            self.assertEqual([t["id"] for t in remote_search.json()["threads"]], ["thr-starred"])
            self.assertEqual(list_mock.call_count, 1)

            # remote Gmail search falls back cleanly to cached search when Gmail returns empty
            with patch.object(
                gmail_client,
                "list_messages",
                create=True,
                return_value={"messages": []},
            ):
                fallback_search = self.client.get(
                    "/api/v1/mail/search?q=Digest&mode=gmail",
                    headers=self.headers,
                )
            self.assertEqual(fallback_search.status_code, 200)
            self.assertEqual([t["id"] for t in fallback_search.json()["threads"]], ["thr-plain"])

            # labels expose unread_count and total_count and cache hits + invalidation
            with patch.object(
                self.repo, "list_labels", wraps=self.repo.list_labels
            ) as labels_spy:
                lbl1 = self.client.get("/api/v1/mail/labels?account_id=acc-1", headers=self.headers)
                self.assertEqual(lbl1.status_code, 200)
                by_name = {item["name"]: item for item in lbl1.json()["labels"]}
                self.assertEqual(by_name["INBOX"]["unread_count"], 4)
                self.assertEqual(by_name["INBOX"]["total_count"], 12)
                self.assertEqual(by_name["Receipts"]["unread_count"], 2)
                self.assertEqual(by_name["Receipts"]["total_count"], 5)
                self.assertEqual(labels_spy.call_count, 1)

                lbl2 = self.client.get("/api/v1/mail/labels?account_id=acc-1", headers=self.headers)
                self.assertEqual(lbl2.status_code, 200)
                self.assertEqual(labels_spy.call_count, 1)

                # Triggering sync invalidates labels_cache
                sync_resp = self.client.post(
                    "/api/v1/mail/accounts/acc-1/sync", headers=self.headers
                )
                self.assertEqual(sync_resp.status_code, 202)

                lbl3 = self.client.get("/api/v1/mail/labels?account_id=acc-1", headers=self.headers)
                self.assertEqual(lbl3.status_code, 200)
                self.assertEqual(labels_spy.call_count, 2)

    def test_incoming_cid_attachment_route_worker_enrichment_and_composite_id(self) -> None:
        from app.auth import repository as auth_repo
        from app.mail import gmail_client, mime_parser
        from app.mail.worker import _sync_gmail_message

        png_bytes = b"\x89PNG\r\n\x1a\nfake-inline-logo"
        raw_rfc822 = mime_parser.build_raw_rfc822(
            from_email="sender@example.com",
            to=["alice@gmail.com"],
            subject="Inline CID Logo",
            text_body="See logo",
            html_body='<p>Hi <img src="cid:logo-cid-1" /></p>',
            attachments=[
                {
                    "filename": "logo.png",
                    "mime_type": "image/png",
                    "data": png_bytes,
                    "cid": "logo-cid-1",
                    "is_inline": True,
                }
            ],
        )
        raw_b64 = base64.urlsafe_b64encode(raw_rfc822).decode("ascii")

        self.repo.upsert_connected_mailbox(
            user_id=self.user_ctx["user_id"],
            provider_account_id="sub-1",
            email="alice@gmail.com",
            display_name="Alice",
            access_token="valid-token",
            refresh_token="1//refresh",
            expires_at=datetime.now(UTC) + timedelta(hours=1),
            granted_scopes=["https://www.googleapis.com/auth/gmail.modify"],
            mailbox_account_id="acc-1",
        )

        class _FakeWorkerGmail:
            def get_message(self, _tok: str, msg_id: str, format: str = "raw") -> dict[str, Any]:
                del format
                return {
                    "id": msg_id,
                    "threadId": "gt-cid-1",
                    "labelIds": ["INBOX"],
                    "historyId": "500",
                    "raw": raw_b64,
                }

        _sync_gmail_message(
            self.repo,
            _FakeWorkerGmail(),  # type: ignore[arg-type]
            "valid-token",
            "acc-1",
            self.user_ctx["user_id"],
            "gm-cid-1",
        )

        msg_doc = self.fake_db["mail_messages"].find_one({"external_message_id": "gm-cid-1"})
        self.assertIsNotNone(msg_doc)
        self.assertEqual(len(msg_doc["attachments"]), 1)
        att_meta = msg_doc["attachments"][0]
        part_id = att_meta["part_id"]
        expected_url = f"/api/v1/mail/attachments/acc-1/gm-cid-1/{part_id}"
        self.assertEqual(att_meta["id"], f"gm-cid-1:{part_id}")
        self.assertEqual(att_meta["gmail_message_id"], "gm-cid-1")
        self.assertEqual(att_meta["mailbox_account_id"], "acc-1")
        self.assertEqual(att_meta["download_url"], expected_url)
        self.assertEqual(att_meta["content_type"], "image/png")
        self.assertIn(expected_url, msg_doc["html_body_sanitized"])

        with (
            patch.object(auth_repo, "get_user_with_workspace_by_id", return_value=self.user_ctx),
            patch.object(
                gmail_client,
                "get_message",
                create=True,
                return_value={"id": "gm-cid-1", "raw": raw_b64},
            ) as get_msg_mock,
        ):
            r1 = self.client.get(expected_url, headers=self.headers)
            self.assertEqual(r1.status_code, 200)
            self.assertEqual(r1.content, png_bytes)
            self.assertEqual(r1.headers.get("cache-control"), "private, max-age=3600")
            self.assertEqual(r1.headers.get("x-content-type-options"), "nosniff")
            self.assertIn("inline;", r1.headers.get("content-disposition", ""))
            self.assertEqual(get_msg_mock.call_count, 1)

            # Second request served from attachment_blob_cache without hitting Gmail again.
            r2 = self.client.get(expected_url, headers=self.headers)
            self.assertEqual(r2.status_code, 200)
            self.assertEqual(r2.content, png_bytes)
            self.assertEqual(get_msg_mock.call_count, 1)

            # Composite attachment_id route resolves {gmail_message_id}:{part_id}.
            r3 = self.client.get(
                f"/api/v1/mail/attachments/gm-cid-1:{part_id}",
                headers=self.headers,
            )
            self.assertEqual(r3.status_code, 200)
            self.assertEqual(r3.content, png_bytes)
            self.assertEqual(r3.headers.get("cache-control"), "private, no-store")

    def test_expired_token_refresh_on_batch_mutate_and_download_attachment(self) -> None:
        from app.auth import repository as auth_repo
        from app.mail import gmail_client
        from app.mail import oauth as mail_oauth

        self.repo.upsert_connected_mailbox(
            user_id=self.user_ctx["user_id"],
            provider_account_id="sub-1",
            email="alice@gmail.com",
            display_name="Alice",
            access_token="expired-token",
            refresh_token="1//refresh-token",
            expires_at=datetime.now(UTC) - timedelta(minutes=5),
            granted_scopes=["https://www.googleapis.com/auth/gmail.modify"],
            mailbox_account_id="acc-1",
        )
        self.fake_db["mail_threads"].insert_one(
            {
                "id": "thr-1",
                "external_thread_id": "gt-1",
                "mailbox_account_id": "acc-1",
                "user_id": self.user_ctx["user_id"],
                "subject": "Need refresh",
                "label_ids": ["INBOX", "UNREAD"],
                "folders": ["inbox", "all"],
                "is_unread": True,
                "last_message_at": datetime.now(UTC),
            }
        )
        self.fake_db["mail_messages"].insert_one(
            {
                "id": "msg-1",
                "mailbox_account_id": "acc-1",
                "thread_id": "thr-1",
                "user_id": self.user_ctx["user_id"],
                "label_ids": ["INBOX", "UNREAD"],
                "is_unread": True,
                "internal_date": datetime.now(UTC),
            }
        )
        self.fake_db["mail_attachments"].insert_one(
            {
                "id": "att-refresh-1",
                "attachment_id": "att-refresh-1",
                "user_id": self.user_ctx["user_id"],
                "mailbox_account_id": "acc-1",
                "filename": "report.pdf",
                "content_type": "application/pdf",
                "scan_status": "clean",
                "gmail_message_id": "gm-1",
                "gmail_attachment_id": "ga-1",
                "gridfs_file_id": None,
            }
        )

        refreshed_bundle = mail_oauth.GmailRefreshedToken(
            access_token="fresh-token-1",
            expires_in=3600,
            expires_at=datetime.now(UTC) + timedelta(hours=1),
            token_type="Bearer",
            granted_scopes=["https://www.googleapis.com/auth/gmail.modify"],
        )

        with (
            patch.object(auth_repo, "get_user_with_workspace_by_id", return_value=self.user_ctx),
            patch.object(
                mail_oauth, "refresh_gmail_access_token", return_value=refreshed_bundle
            ) as refresh_mock,
            patch.object(gmail_client, "modify_thread_labels", return_value={}) as modify_mock,
        ):
            batch_resp = self.client.post(
                "/api/v1/mail/threads/batch",
                headers=self.headers,
                json={"thread_ids": ["thr-1"], "action": "star"},
            )
            self.assertEqual(batch_resp.status_code, 200)
            self.assertEqual(refresh_mock.call_count, 1)
            modify_mock.assert_called_once_with(
                "fresh-token-1",
                thread_id="gt-1",
                action="star",
                label_id=None,
            )

        # Now simulate 401 from Gmail triggering force-refresh on download_attachment
        refreshed_bundle_2 = mail_oauth.GmailRefreshedToken(
            access_token="fresh-token-2",
            expires_in=3600,
            expires_at=datetime.now(UTC) + timedelta(hours=1),
            token_type="Bearer",
            granted_scopes=["https://www.googleapis.com/auth/gmail.modify"],
        )
        seen_tokens: list[str] = []

        def _dl_side_effect(tok: str, **_kwargs: Any) -> bytes:
            seen_tokens.append(tok)
            if tok == "fresh-token-1":
                raise gmail_client.GmailUnauthorizedError("unauthorized", status_code=401)
            return b"%PDF-1.7-fresh"

        with (
            patch.object(auth_repo, "get_user_with_workspace_by_id", return_value=self.user_ctx),
            patch.object(
                mail_oauth, "refresh_gmail_access_token", return_value=refreshed_bundle_2
            ) as refresh_mock_2,
            patch.object(
                gmail_client, "get_message_attachment", side_effect=_dl_side_effect
            ),
        ):
            dl_resp = self.client.get(
                "/api/v1/mail/attachments/att-refresh-1",
                headers=self.headers,
            )
            self.assertEqual(dl_resp.status_code, 200)
            self.assertEqual(dl_resp.content, b"%PDF-1.7-fresh")
            self.assertEqual(refresh_mock_2.call_count, 1)
            self.assertEqual(seen_tokens, ["fresh-token-1", "fresh-token-2"])

    def test_sse_filters_events_by_account_id(self) -> None:
        from app.auth import repository as auth_repo

        self.repo.emit_event(
            self.user_ctx["user_id"],
            "threads_updated",
            mailbox_account_id="acc-1",
            payload={"account": "acc-1"},
        )
        self.repo.emit_event(
            self.user_ctx["user_id"],
            "threads_updated",
            mailbox_account_id="acc-2",
            payload={"account": "acc-2"},
        )
        self.repo.emit_event(
            self.user_ctx["user_id"],
            "user_notice",
            mailbox_account_id=None,
            payload={"global": True},
        )

        with (
            patch.object(auth_repo, "get_user_with_workspace_by_id", return_value=self.user_ctx),
            self.client.stream(
                "GET",
                "/api/v1/mail/events?account_id=acc-1&max_polls=1",
                headers=self.headers,
            ) as resp,
        ):
            self.assertEqual(resp.status_code, 200)
            body = "".join(resp.iter_text())
        self.assertIn("acc-1", body)
        self.assertIn("user_notice", body)
        self.assertNotIn("acc-2", body)


if __name__ == "__main__":
    unittest.main()
