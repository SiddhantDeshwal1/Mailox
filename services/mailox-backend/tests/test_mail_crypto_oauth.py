"""Tests for Gmail OAuth connect/callback, token encryption, key rotation, and AAD checks."""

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
from urllib.parse import parse_qs, urlparse

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

HAS_API_DEPS = all(
    importlib.util.find_spec(mod) is not None
    for mod in ("fastapi", "httpx", "argon2", "jwt", "psycopg", "pymongo", "cryptography")
)
HAS_CRYPTO = importlib.util.find_spec("cryptography") is not None
HAS_HTTPX = importlib.util.find_spec("httpx") is not None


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


@unittest.skipUnless(HAS_CRYPTO, "Requires cryptography")
class MailCryptoKeyRotationTests(unittest.TestCase):
    """Test AES-256-GCM key-version rotation, re-encryption flag, and AAD tamper detection."""

    def test_key_rotation_and_aad_tamper_detection(self) -> None:
        from app.mail.crypto import AesGcmTokenCipher, TokenDecryptionError

        key_v1 = base64.urlsafe_b64encode(os.urandom(32)).decode("ascii")
        key_v2 = base64.urlsafe_b64encode(os.urandom(32)).decode("ascii")

        cipher_v1 = AesGcmTokenCipher(f"v1:{key_v1}")
        blob_v1, ver_v1 = cipher_v1.encrypt_with_version(
            "1//refresh-token-secret",
            user_id="user-1",
            mailbox_account_id="acc-1",
            provider="google",
        )
        self.assertEqual(ver_v1, 1)

        # Rotate keyring to include v1 + v2 (active=2)
        keyring_json = json.dumps({"1": key_v1, "2": key_v2})
        cipher_v2 = AesGcmTokenCipher(keyring_json)
        self.assertEqual(cipher_v2.active_key_version, 2)
        self.assertTrue(cipher_v2.needs_reencrypt(ver_v1))

        # Old v1 ciphertext still decrypts under rotated keyring
        self.assertEqual(
            cipher_v2.decrypt(
                blob_v1,
                user_id="user-1",
                mailbox_account_id="acc-1",
                provider="google",
                key_version=1,
            ),
            "1//refresh-token-secret",
        )

        # New ciphertexts use v2
        blob_v2, ver_v2 = cipher_v2.encrypt_with_version(
            "1//refresh-token-secret-2",
            user_id="user-1",
            mailbox_account_id="acc-1",
            provider="google",
        )
        self.assertEqual(ver_v2, 2)
        self.assertFalse(cipher_v2.needs_reencrypt(ver_v2))

        # Tampered AAD (cross-user or cross-account) must fail decryption
        with self.assertRaises(TokenDecryptionError):
            cipher_v2.decrypt(
                blob_v2,
                user_id="attacker",
                mailbox_account_id="acc-1",
                provider="google",
                key_version=2,
            )
        with self.assertRaises(TokenDecryptionError):
            cipher_v2.decrypt(
                blob_v2,
                user_id="user-1",
                mailbox_account_id="acc-2",
                provider="google",
                key_version=2,
            )


@unittest.skipUnless(HAS_HTTPX, "Requires httpx")
class GmailOAuthRefreshAndReauthTests(unittest.TestCase):
    """Test Gmail OAuth token refresh rotation and invalid_grant -> GmailReauthRequiredError."""

    def test_refresh_token_and_invalid_grant_raises_reauth(self) -> None:
        import httpx

        from app.config import load_settings
        from app.mail.oauth import GmailReauthRequiredError, refresh_gmail_access_token

        settings = load_settings(
            {
                "APP_ENV": "development",
                "JWT_SECRET": "test-jwt-secret-key-at-least-32-chars-long",
                "GOOGLE_OAUTH_ENABLED": "true",
                "GOOGLE_CLIENT_ID": "google-client-id",
                "GOOGLE_CLIENT_SECRET": "google-client-secret",
            }
        )

        def _handler(request: httpx.Request) -> httpx.Response:
            body = request.content.decode("utf-8")
            if "revoked-refresh" in body:
                return httpx.Response(400, json={"error": "invalid_grant"})
            return httpx.Response(
                200,
                json={
                    "access_token": "ya29.new-access",
                    "expires_in": 3600,
                    "token_type": "Bearer",
                },
            )

        with httpx.Client(transport=httpx.MockTransport(_handler)) as http_client:
            refreshed = refresh_gmail_access_token(
                settings, refresh_token="1//valid-refresh", http_client=http_client
            )
            self.assertEqual(refreshed.access_token, "ya29.new-access")

            with self.assertRaises(GmailReauthRequiredError):
                refresh_gmail_access_token(
                    settings, refresh_token="1//revoked-refresh", http_client=http_client
                )


@unittest.skipUnless(
    HAS_API_DEPS,
    "Requires fastapi, httpx, argon2-cffi, PyJWT, psycopg, pymongo, cryptography",
)
class GmailOAuthConnectTests(unittest.TestCase):
    """Test Google mailbox OAuth start, callback, scope enforcement, and encrypted storage."""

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
                "GOOGLE_OAUTH_ENABLED": "true",
                "GOOGLE_CLIENT_ID": "google-client-id",
                "GOOGLE_CLIENT_SECRET": "google-client-secret",
                "GMAIL_SYNC_ENABLED": "true",
                "GMAIL_OAUTH_ENCRYPTION_KEY": f"v1:{enc_key}",
            }
        )
        self.fake_db = _FakeMongoDB()
        self.app = FastAPI()
        self.app.state.settings = self.settings
        self.app.state.mongo_db = self.fake_db
        self.app.state.mail_gridfs_bucket = _FakeGridFSBucket()
        self.app.include_router(mail_router)
        self.app.dependency_overrides[get_db_conn] = lambda: (yield _DummyConn())
        self.client = TestClient(self.app)

        self.user_ctx = {
            "user_id": "11111111-1111-1111-1111-111111111111",
            "email": "alice@mailox.me",
            "display_name": "Alice",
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

    def test_start_connect_sets_cookie_pkce_and_state(self) -> None:
        from app.auth import repository as auth_repo

        captured: dict[str, Any] = {}

        def _fake_create_state(_conn: Any, **kwargs: Any) -> str:
            captured.update(kwargs)
            return "state-id-1"

        with (
            patch.object(auth_repo, "get_user_with_workspace_by_id", return_value=self.user_ctx),
            patch.object(auth_repo, "create_oauth_state", side_effect=_fake_create_state),
        ):
            resp = self.client.post(
                "/api/v1/mail/accounts/google/start",
                headers={"Authorization": f"Bearer {self.token}"},
            )

        self.assertEqual(resp.status_code, 200)
        auth_url = resp.json()["authorization_url"]
        qs = parse_qs(urlparse(auth_url).query)
        self.assertIn("https://www.googleapis.com/auth/gmail.modify", qs["scope"][0])
        self.assertEqual(qs["code_challenge_method"], ["S256"])
        self.assertEqual(qs["access_type"], ["offline"])
        self.assertEqual(qs["prompt"], ["consent"])
        self.assertEqual(captured["intent"], "connect_mailbox")
        self.assertEqual(captured["user_id"], self.user_ctx["user_id"])
        self.assertIn("mailox_mail_oauth_state", resp.cookies)

    def test_callback_declined_and_missing_scope(self) -> None:
        from app.auth import repository as auth_repo
        from app.auth.oauth import OAuthUserProfile
        from app.mail import oauth as mail_oauth
        from app.mail.oauth import GmailTokenExchangeResult
        from app.security import hash_token

        resp_denied = self.client.get(
            "/api/v1/mail/accounts/google/callback?error=access_denied",
            follow_redirects=False,
        )
        self.assertEqual(resp_denied.status_code, 302)
        self.assertEqual(
            resp_denied.headers["location"],
            "http://localhost:3000/inbox?mailbox_connect=access_denied",
        )

        binding = "binding-cookie-secret"
        state_row = {
            "id": "st-1",
            "provider": "google",
            "intent": "connect_mailbox",
            "user_id": self.user_ctx["user_id"],
            "code_verifier": "verifier-xyz",
            "nonce": "nonce-123",
            "browser_binding_hash": hash_token(binding),
            "mailbox_account_id": None,
        }
        missing_scope_result = GmailTokenExchangeResult(
            access_token="ya29.access",
            refresh_token="1//refresh",
            expires_in=3600,
            expires_at=datetime.now(UTC) + timedelta(hours=1),
            token_type="Bearer",
            granted_scopes=["openid", "email"],
            profile=OAuthUserProfile(
                provider="google",
                provider_user_id="sub-1",
                email="alice.gmail@gmail.com",
                email_verified=True,
                display_name="Alice",
            ),
        )
        with (
            patch.object(mail_oauth, "exchange_gmail_code", return_value=missing_scope_result),
            patch.object(auth_repo, "consume_oauth_state", return_value=state_row),
            patch.object(auth_repo, "get_user_with_workspace_by_id", return_value=self.user_ctx),
        ):
            self.client.cookies.set("mailox_mail_oauth_state", binding)
            resp_scope = self.client.get(
                "/api/v1/mail/accounts/google/callback?code=authcode&state=rawstate",
                follow_redirects=False,
            )

        self.assertEqual(resp_scope.status_code, 302)
        self.assertEqual(
            resp_scope.headers["location"],
            "http://localhost:3000/inbox?mailbox_connect=scope_missing",
        )
        self.assertEqual(self.fake_db["mailbox_accounts"].count_documents(), 0)

    def test_callback_success_encrypts_tokens_with_aes_gcm_and_enqueues_jobs(self) -> None:
        from app.auth import repository as auth_repo
        from app.auth.oauth import OAuthUserProfile
        from app.mail import oauth as mail_oauth
        from app.mail.oauth import GmailTokenExchangeResult
        from app.security import hash_token

        binding = "binding-cookie-secret-2"
        state_row = {
            "id": "st-2",
            "provider": "google",
            "intent": "connect_mailbox",
            "user_id": self.user_ctx["user_id"],
            "code_verifier": "verifier-abc",
            "nonce": "nonce-456",
            "browser_binding_hash": hash_token(binding),
            "mailbox_account_id": None,
        }
        ok_result = GmailTokenExchangeResult(
            access_token="ya29.real-access",
            refresh_token="1//real-refresh",
            expires_in=3600,
            expires_at=datetime.now(UTC) + timedelta(hours=1),
            token_type="Bearer",
            granted_scopes=["openid", "email", "https://www.googleapis.com/auth/gmail.modify"],
            profile=OAuthUserProfile(
                provider="google",
                provider_user_id="google-sub-99",
                email="alice.work@gmail.com",
                email_verified=True,
                display_name="Alice Work",
            ),
        )
        with (
            patch.object(mail_oauth, "exchange_gmail_code", return_value=ok_result),
            patch.object(auth_repo, "consume_oauth_state", return_value=state_row),
            patch.object(auth_repo, "get_user_with_workspace_by_id", return_value=self.user_ctx),
        ):
            self.client.cookies.set("mailox_mail_oauth_state", binding)
            resp = self.client.get(
                "/api/v1/mail/accounts/google/callback?code=authcode2&state=rawstate2",
                follow_redirects=False,
            )

        self.assertEqual(resp.status_code, 302)
        self.assertIn("mailbox_connected=", resp.headers["location"])

        accounts = list(self.fake_db["mailbox_accounts"].find())
        self.assertEqual(len(accounts), 1)
        self.assertEqual(accounts[0]["email"], "alice.work@gmail.com")
        self.assertIn(accounts[0]["status"], {"pending_initial_sync", "connected", "active"})

        creds = list(self.fake_db["mailbox_credentials"].find())
        self.assertEqual(len(creds), 1)
        self.assertIsInstance(creds[0]["encrypted_access_token"], bytes)
        self.assertIsInstance(creds[0]["encrypted_refresh_token"], bytes)
        self.assertNotIn(b"ya29.real-access", creds[0]["encrypted_access_token"])
        self.assertNotIn(b"1//real-refresh", creds[0]["encrypted_refresh_token"])

        jobs = list(self.fake_db["mail_sync_jobs"].find())
        self.assertEqual({j["job_type"] for j in jobs}, {"watch_setup", "initial_sync"})


if __name__ == "__main__":
    unittest.main()
