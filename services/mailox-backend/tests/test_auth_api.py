"""API contract and endpoint tests for mailox-backend using FastAPI TestClient."""

from __future__ import annotations

import importlib.util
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
    for mod in ("fastapi", "httpx", "argon2", "jwt", "psycopg")
)


class _DummyHealthPool:
    def __init__(self, *, healthy: bool = True) -> None:
        self.healthy = healthy

    @contextmanager
    def connection(self, timeout: float = 3.0) -> Any:
        yield _DummyHealthConn(healthy=self.healthy)


class _DummyHealthCursor:
    def __init__(self, *, healthy: bool) -> None:
        self.healthy = healthy

    def __enter__(self) -> _DummyHealthCursor:
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        return None

    def execute(self, _sql: str) -> None:
        if not self.healthy:
            raise RuntimeError("db connection refused")

    def fetchone(self) -> dict[str, int]:
        return {"ok": 1}


class _DummyHealthConn:
    def __init__(self, *, healthy: bool) -> None:
        self.healthy = healthy

    def cursor(self) -> _DummyHealthCursor:
        return _DummyHealthCursor(healthy=self.healthy)

    @contextmanager
    def transaction(self) -> Any:
        yield self


@unittest.skipUnless(HAS_API_DEPS, "Requires fastapi, httpx, argon2-cffi, PyJWT, psycopg")
class AuthApiTests(unittest.TestCase):
    """End-to-end HTTP behavior tests with mocked repository/DB layer."""

    def setUp(self) -> None:
        from fastapi.testclient import TestClient

        from app.config import load_settings
        from app.db import get_db_conn
        from app.main import create_app

        self.settings = load_settings(
            {
                "APP_ENV": "development",
                "JWT_SECRET": "test-jwt-secret-key-at-least-32-chars-long",
                "PUBLIC_WEB_URL": "http://localhost:3000",
                "PUBLIC_API_URL": "http://localhost:8000",
                "RESEND_ENABLED": "true",
                "RESEND_API_KEY": "re_test_key",
                "GOOGLE_OAUTH_ENABLED": "true",
                "GOOGLE_CLIENT_ID": "google-client-id",
                "GOOGLE_CLIENT_SECRET": "google-client-secret",
                "GITHUB_OAUTH_ENABLED": "true",
                "GITHUB_CLIENT_ID": "github-client-id",
                "GITHUB_CLIENT_SECRET": "github-client-secret",
            }
        )
        self.pool = _DummyHealthPool(healthy=True)
        self.app = create_app(self.settings, db_pool=self.pool, init_db_pool=False)
        self.fake_conn = _DummyHealthConn(healthy=True)

        def _override_db() -> Any:
            yield self.fake_conn

        self.app.dependency_overrides[get_db_conn] = _override_db
        self.client = TestClient(self.app)

        self.user_ctx = {
            "user_id": "11111111-1111-1111-1111-111111111111",
            "email": "alice@mailox.me",
            "display_name": "Alice",
            "is_active": True,
            "org_id": "22222222-2222-2222-2222-222222222222",
            "org_name": "Alice's Organization",
            "org_slug": "alice-11111111",
            "workspace_id": "33333333-3333-3333-3333-333333333333",
            "workspace_name": "Personal",
            "workspace_slug": "personal-11111111",
            "role": "owner",
        }

    def test_healthz_and_capabilities(self) -> None:
        resp = self.client.get("/healthz")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json(), {"status": "ok", "database": "ok"})

        self.pool.healthy = False
        degraded = self.client.get("/healthz")
        self.assertEqual(degraded.status_code, 503)

        caps = self.client.get("/api/v1/auth/capabilities")
        self.assertEqual(caps.status_code, 200)
        self.assertEqual(caps.headers.get("cache-control"), "no-store")
        self.assertEqual(
            caps.json(),
            {
                "email_signup_enabled": True,
                "google_oauth_enabled": True,
                "github_oauth_enabled": True,
            },
        )

    def test_login_refresh_reuse_logout_and_me(self) -> None:
        from app.auth import repository
        from app.security import hash_password, hash_token

        pw_hash = hash_password("correct-password-123")
        creds_ctx = {
            **self.user_ctx,
            "password_hash": pw_hash,
            "failed_attempts": 0,
            "locked_until": None,
        }

        with (
            patch.object(repository, "get_user_with_credentials_by_email", return_value=creds_ctx),
            patch.object(repository, "reset_login_failures"),
            patch.object(repository, "create_refresh_token", return_value={"id": "rt-1"}),
        ):
            login_resp = self.client.post(
                "/api/v1/auth/login",
                json={"email": "alice@mailox.me", "password": "correct-password-123"},
            )

        self.assertEqual(login_resp.status_code, 200)
        body = login_resp.json()
        self.assertEqual(body["token_type"], "bearer")
        self.assertEqual(body["workspace"]["name"], "Personal")
        self.assertEqual(body["role"], "owner")
        access_token = body["access_token"]
        refresh_cookie = login_resp.cookies.get("mailox_refresh")
        self.assertIsNotNone(refresh_cookie)

        with patch.object(repository, "get_user_with_workspace_by_id", return_value=self.user_ctx):
            me_resp = self.client.get(
                "/api/v1/auth/me",
                headers={"Authorization": f"Bearer {access_token}"},
            )
        self.assertEqual(me_resp.status_code, 200)
        self.assertEqual(me_resp.json()["user"]["email"], "alice@mailox.me")

        # Refresh replay detection when revoked_at is set
        reused_row = {
            "id": "rt-1",
            "family_id": "fam-1",
            "user_id": self.user_ctx["user_id"],
            "org_id": self.user_ctx["org_id"],
            "workspace_id": self.user_ctx["workspace_id"],
            "token_hash": hash_token(refresh_cookie or ""),
            "expires_at": datetime.now(UTC) + timedelta(days=30),
            "revoked_at": datetime.now(UTC) - timedelta(minutes=1),
        }
        with (
            patch.object(repository, "get_refresh_token_by_hash", return_value=reused_row),
            patch.object(repository, "revoke_refresh_family") as revoke_mock,
        ):
            refresh_resp = self.client.post("/api/v1/auth/refresh")
        self.assertEqual(refresh_resp.status_code, 401)
        self.assertEqual(refresh_resp.json()["detail"]["code"], "REFRESH_TOKEN_REUSED")
        revoke_mock.assert_called_once()

        # Logout revokes family
        with patch.object(repository, "revoke_refresh_family_by_token_hash") as logout_revoke:
            logout_resp = self.client.post(
                "/api/v1/auth/logout",
                cookies={"mailox_refresh": "some-token"},
            )
        self.assertEqual(logout_resp.status_code, 200)
        logout_revoke.assert_called_once()

    def test_signup_start_resend_and_verify(self) -> None:
        from app.auth import repository

        with patch.object(repository, "start_signup_otp", return_value={"sent": True}):
            start_resp = self.client.post(
                "/api/v1/auth/signup/start",
                json={
                    "email": "new@mailox.me",
                    "password": "strong-password-1",
                    "name": "New User",
                },
            )
        self.assertEqual(start_resp.status_code, 202)
        self.assertEqual(start_resp.json()["status"], "verification_sent")

        with patch.object(
            repository,
            "resend_signup_otp",
            side_effect=repository.RateLimitError("OTP_COOLDOWN", "Wait", retry_after=45),
        ):
            resend_resp = self.client.post(
                "/api/v1/auth/signup/resend",
                json={"email": "new@mailox.me"},
            )
        self.assertEqual(resend_resp.status_code, 429)
        self.assertEqual(resend_resp.headers.get("retry-after"), "45")

        with (
            patch.object(
                repository, "verify_signup_otp_and_create_account", return_value=self.user_ctx
            ),
            patch.object(repository, "create_refresh_token", return_value={"id": "rt-2"}),
        ):
            verify_resp = self.client.post(
                "/api/v1/auth/signup/verify",
                json={"email": "new@mailox.me", "otp": "123456"},
            )
        self.assertEqual(verify_resp.status_code, 201)
        self.assertIn("access_token", verify_resp.json())

    def test_oauth_callback_aborts_on_email_collision_without_automerge(self) -> None:
        from app.auth import oauth, repository
        from app.security import hash_token

        state_row = {
            "id": "st-1",
            "provider": "google",
            "intent": "authenticate",
            "user_id": None,
            "code_verifier": "verifier-123",
            "nonce": "nonce-123",
            "browser_binding_hash": hash_token("browser-cookie-val"),
            "redirect_to": None,
        }
        profile = oauth.OAuthUserProfile(
            provider="google",
            provider_user_id="google-sub-1",
            email="alice@mailox.me",
            email_verified=True,
            display_name="Alice",
        )
        with (
            patch.object(repository, "consume_oauth_state", return_value=state_row),
            patch.object(oauth, "exchange_code_for_profile", return_value=profile),
            patch.object(repository, "get_oauth_identity", return_value=None),
            patch.object(
                repository, "get_user_by_email", return_value={"id": self.user_ctx["user_id"]}
            ),
            patch.object(repository, "create_user_with_oauth_identity") as create_mock,
            patch.object(repository, "link_oauth_identity") as link_mock,
        ):
            resp = self.client.get(
                "/api/v1/auth/oauth/google/callback?code=auth-code&state=raw-state",
                cookies={"mailox_oauth_state": "browser-cookie-val"},
                follow_redirects=False,
            )

        self.assertEqual(resp.status_code, 302)
        self.assertEqual(
            resp.headers["location"], "http://localhost:3000/login?error=email_collision"
        )
        create_mock.assert_not_called()
        link_mock.assert_not_called()

    def test_oauth_exchange_and_unlink_last_sign_in_method_guard(self) -> None:
        from app.auth import repository
        from app.security import create_access_token

        exchange_row = {
            "id": "ex-1",
            "user_id": self.user_ctx["user_id"],
            "org_id": self.user_ctx["org_id"],
            "workspace_id": self.user_ctx["workspace_id"],
            "provider": "github",
        }
        with (
            patch.object(repository, "consume_exchange_code", return_value=exchange_row),
            patch.object(repository, "get_user_with_workspace_by_id", return_value=self.user_ctx),
            patch.object(repository, "create_refresh_token", return_value={"id": "rt-3"}),
        ):
            ex_resp = self.client.post(
                "/api/v1/auth/oauth/exchange",
                json={"code": "exchange-code-0123456789"},
            )
        self.assertEqual(ex_resp.status_code, 200)
        self.assertIn("access_token", ex_resp.json())

        token = create_access_token(
            user_id=self.user_ctx["user_id"],
            email=self.user_ctx["email"],
            org_id=self.user_ctx["org_id"],
            workspace_id=self.user_ctx["workspace_id"],
            role=self.user_ctx["role"],
            secret=self.settings.jwt_secret,
            issuer=self.settings.jwt_issuer,
            audience=self.settings.jwt_audience,
        )
        with patch.object(
            repository,
            "unlink_oauth_identity",
            side_effect=repository.LastSignInMethodError(
                "LAST_SIGN_IN_METHOD",
                "Cannot unlink your only remaining sign-in method",
            ),
        ):
            del_resp = self.client.delete(
                "/api/v1/auth/identities/github",
                headers={"Authorization": f"Bearer {token}"},
            )
        self.assertEqual(del_resp.status_code, 409)
        self.assertEqual(del_resp.json()["detail"]["code"], "LAST_SIGN_IN_METHOD")

    def test_immediate_outbox_delivery_for_otp_and_welcome_with_safe_fallback(self) -> None:
        from app.auth import email as email_service
        from app.auth import oauth, repository
        from app.auth.router import _try_deliver_outbox_immediately
        from app.config import load_settings
        from app.security import hash_token

        claimed_otp_entry = {
            "id": "ob-otp-1",
            "idempotency_key": "signup-otp:otp-1:0",
            "kind": "signup_otp",
            "from_email": self.settings.resend_from_email,
            "to_email": "new@mailox.me",
            "subject": "Your Mailox verification code",
            "html_body": "<p>123456</p>",
            "text_body": "123456",
            "status": "sending",
            "attempts": 0,
            "max_attempts": 5,
            "provider_message_id": None,
            "last_error": None,
        }

        with (
            patch.object(
                repository,
                "start_signup_otp",
                return_value={"sent": True, "existing_user": False, "outbox_id": "ob-otp-1"},
            ),
            patch.object(
                repository,
                "claim_outbox_entry_by_id",
                return_value=claimed_otp_entry,
            ) as claim_mock,
            patch.object(
                email_service, "deliver_outbox_entry", return_value="sent"
            ) as deliver_mock,
        ):
            start_resp = self.client.post(
                "/api/v1/auth/signup/start",
                json={
                    "email": "new@mailox.me",
                    "password": "strong-password-1",
                    "name": "New User",
                },
            )
        self.assertEqual(start_resp.status_code, 202)
        claim_mock.assert_called_once()
        deliver_mock.assert_called_once()

        with (
            patch.object(
                repository,
                "resend_signup_otp",
                return_value={"sent": True, "otp_id": "otp-1", "outbox_id": "ob-otp-2"},
            ),
            patch.object(
                repository,
                "claim_outbox_entry_by_id",
                return_value={**claimed_otp_entry, "id": "ob-otp-2"},
            ) as resend_claim_mock,
            patch.object(
                email_service, "deliver_outbox_entry", return_value="sent"
            ) as resend_deliver_mock,
        ):
            resend_resp = self.client.post(
                "/api/v1/auth/signup/resend",
                json={"email": "new@mailox.me"},
            )
        self.assertEqual(resend_resp.status_code, 202)
        resend_claim_mock.assert_called_once()
        resend_deliver_mock.assert_called_once()

        # Welcome email immediate failure on signup/verify must not break account creation
        with (
            patch.object(
                repository,
                "verify_signup_otp_and_create_account",
                return_value={**self.user_ctx, "welcome_outbox_id": "ob-welcome-1"},
            ),
            patch.object(repository, "create_refresh_token", return_value={"id": "rt-verify"}),
            patch.object(
                repository,
                "claim_outbox_entry_by_id",
                side_effect=RuntimeError("transient db error"),
            ),
        ):
            verify_resp = self.client.post(
                "/api/v1/auth/signup/verify",
                json={"email": "new@mailox.me", "otp": "123456"},
            )
        self.assertEqual(verify_resp.status_code, 201)
        self.assertIn("access_token", verify_resp.json())

        # Welcome email immediate failure on first-time OAuth signup must not break redirect
        state_row = {
            "id": "st-oauth-welcome",
            "provider": "google",
            "intent": "authenticate",
            "user_id": None,
            "code_verifier": "verifier-123",
            "nonce": "nonce-123",
            "browser_binding_hash": hash_token("browser-cookie-val"),
            "redirect_to": None,
        }
        profile = oauth.OAuthUserProfile(
            provider="google",
            provider_user_id="google-sub-new",
            email="new-oauth@mailox.me",
            email_verified=True,
            display_name="New OAuth User",
        )
        with (
            patch.object(repository, "consume_oauth_state", return_value=state_row),
            patch.object(oauth, "exchange_code_for_profile", return_value=profile),
            patch.object(repository, "get_oauth_identity", return_value=None),
            patch.object(repository, "get_user_by_email", return_value=None),
            patch.object(
                repository,
                "create_user_with_oauth_identity",
                return_value={**self.user_ctx, "welcome_outbox_id": "ob-oauth-1"},
            ),
            patch.object(repository, "create_exchange_code", return_value="ex-code-1"),
            patch.object(
                repository,
                "claim_outbox_entry_by_id",
                return_value={**claimed_otp_entry, "id": "ob-oauth-1", "kind": "welcome"},
            ),
            patch.object(
                email_service,
                "deliver_outbox_entry",
                side_effect=RuntimeError("resend timeout"),
            ),
        ):
            oauth_resp = self.client.get(
                "/api/v1/auth/oauth/google/callback?code=auth-code&state=raw-state",
                cookies={"mailox_oauth_state": "browser-cookie-val"},
                follow_redirects=False,
            )
        self.assertEqual(oauth_resp.status_code, 302)
        self.assertIn("/auth/callback?", oauth_resp.headers["location"])

        # Direct guard checks for _try_deliver_outbox_immediately
        self.assertIsNone(_try_deliver_outbox_immediately(self.fake_conn, self.settings, None))
        disabled_settings = load_settings({"RESEND_ENABLED": "false"})
        self.assertIsNone(
            _try_deliver_outbox_immediately(self.fake_conn, disabled_settings, "ob-1")
        )
        placeholder_settings = load_settings(
            {"RESEND_ENABLED": "true", "RESEND_API_KEY": "placeholder"}
        )
        self.assertIsNone(
            _try_deliver_outbox_immediately(self.fake_conn, placeholder_settings, "ob-1")
        )


if __name__ == "__main__":
    unittest.main()
