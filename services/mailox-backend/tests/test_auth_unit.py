"""Unit tests for config validation, crypto primitives, OAuth helpers, and outbox worker."""

from __future__ import annotations

import base64
import hashlib
import hmac
import importlib.util
import json
import py_compile
import sys
import tempfile
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.config import (  # noqa: E402
    AUTH_COOKIE_PATH,
    DEFAULT_RESEND_FROM_EMAIL,
    DEFAULT_RESEND_WELCOME_FROM_EMAIL,
    OAUTH_STATE_COOKIE_NAME,
    REFRESH_COOKIE_NAME,
    ConfigValidationError,
    is_placeholder_secret,
    load_settings,
    validate_runtime_settings,
)

HAS_CRYPTO_DEPS = all(
    importlib.util.find_spec(mod) is not None
    for mod in ("argon2", "jwt", "httpx", "fastapi", "psycopg")
)


class FakeCursor:
    """Minimal DB cursor stub recording executed SQL statements and returning queued rows."""

    def __init__(self, responses: list[list[dict[str, Any]] | None] | None = None) -> None:
        self.queries: list[tuple[str, Any]] = []
        self._responses = list(responses or [])
        self._current: list[dict[str, Any]] = []
        self.rowcount = 1

    def __enter__(self) -> FakeCursor:
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        return None

    def execute(self, sql: str, params: Any = None) -> None:
        self.queries.append((sql, params))
        if self._responses:
            next_rows = self._responses.pop(0)
            self._current = list(next_rows) if next_rows else []
        else:
            self._current = []

    def fetchone(self) -> dict[str, Any] | None:
        return self._current.pop(0) if self._current else None

    def fetchall(self) -> list[dict[str, Any]]:
        rows = list(self._current)
        self._current = []
        return rows


class FakeTransaction:
    def __enter__(self) -> FakeTransaction:
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        return None


class FakeConnection:
    def __init__(self, responses: list[list[dict[str, Any]] | None] | None = None) -> None:
        self.cursor_obj = FakeCursor(responses)
        self.committed = 0

    def cursor(self) -> FakeCursor:
        return self.cursor_obj

    def transaction(self) -> FakeTransaction:
        return FakeTransaction()

    def commit(self) -> None:
        self.committed += 1


class ConfigValidationTests(unittest.TestCase):
    """Tests for app.config settings loading and strict production validation."""

    def test_defaults_and_cookie_constants(self) -> None:
        settings = load_settings({})
        self.assertEqual(REFRESH_COOKIE_NAME, "mailox_refresh")
        self.assertEqual(OAUTH_STATE_COOKIE_NAME, "mailox_oauth_state")
        self.assertEqual(AUTH_COOKIE_PATH, "/api/v1/auth")
        self.assertEqual(settings.resend_from_email, DEFAULT_RESEND_FROM_EMAIL)
        self.assertEqual(settings.resend_welcome_from_email, DEFAULT_RESEND_WELCOME_FROM_EMAIL)
        self.assertEqual(settings.resend_from_email, "Mailox <no-reply@mailox.me>")
        self.assertEqual(settings.resend_welcome_from_email, "Mailox <welcome-no-reply@mailox.me>")
        self.assertTrue(settings.login_otp_required)
        self.assertFalse(settings.requires_login_otp)
        self.assertFalse(settings.is_production)
        validate_runtime_settings(settings)

    def test_login_otp_config_and_production_guard(self) -> None:
        dev_with_resend = load_settings({"RESEND_ENABLED": "true", "RESEND_API_KEY": "re_test_key"})
        self.assertTrue(dev_with_resend.login_otp_required)
        self.assertTrue(dev_with_resend.requires_login_otp)

        dev_otp_disabled = load_settings(
            {
                "RESEND_ENABLED": "true",
                "RESEND_API_KEY": "re_test_key",
                "LOGIN_OTP_REQUIRED": "false",
            }
        )
        self.assertFalse(dev_otp_disabled.login_otp_required)
        self.assertFalse(dev_otp_disabled.requires_login_otp)

        dev_resend_disabled = load_settings(
            {"RESEND_ENABLED": "false", "LOGIN_OTP_REQUIRED": "true"}
        )
        self.assertFalse(dev_resend_disabled.requires_login_otp)
        validate_runtime_settings(dev_resend_disabled)

        prod_base = {
            "APP_ENV": "production",
            "DATABASE_URL": "postgresql://mailox:strongpass@mailox-db:5432/mailox",
            "JWT_SECRET": "x" * 48,
            "PUBLIC_WEB_URL": "https://mailox.me",
        }
        with self.assertRaises(ConfigValidationError):
            validate_runtime_settings(
                load_settings(
                    {**prod_base, "RESEND_ENABLED": "false", "LOGIN_OTP_REQUIRED": "true"}
                )
            )
        validate_runtime_settings(
            load_settings({**prod_base, "RESEND_ENABLED": "false", "LOGIN_OTP_REQUIRED": "false"})
        )

    def test_placeholder_detection(self) -> None:
        for bad in (
            "",
            "   ",
            "changeme",
            "my-dev-secret-value",
            "PLACEHOLDER_123",
            "replace-with-key",
        ):
            self.assertTrue(is_placeholder_secret(bad), msg=f"Expected placeholder for {bad!r}")
        self.assertFalse(is_placeholder_secret("9f8d7c6b5a4e3d2c1b0a9f8e7d6c5b4a"))

    def test_production_rejects_short_or_placeholder_jwt_secret(self) -> None:
        base_prod = {
            "APP_ENV": "production",
            "DATABASE_URL": "postgresql://mailox:strongpass@mailox-db:5432/mailox",
            "PUBLIC_WEB_URL": "https://mailox.me",
        }
        for bad_secret in (
            "short",
            "changeme-super-long-secret-0123456789",
            "dev-secret-012345678901234567890123",
        ):
            s = load_settings({**base_prod, "JWT_SECRET": bad_secret})
            with self.assertRaises(ConfigValidationError):
                validate_runtime_settings(s)

    def test_production_or_secure_cookies_require_https_public_web_url(self) -> None:
        s_prod = load_settings(
            {
                "APP_ENV": "production",
                "DATABASE_URL": "postgresql://mailox:strongpass@mailox-db:5432/mailox",
                "JWT_SECRET": "a" * 48,
                "PUBLIC_WEB_URL": "http://mailox.me",
            }
        )
        with self.assertRaises(ConfigValidationError):
            validate_runtime_settings(s_prod)

        s_cookie = load_settings(
            {
                "APP_ENV": "development",
                "COOKIE_SECURE": "true",
                "PUBLIC_WEB_URL": "http://localhost:3000",
            }
        )
        with self.assertRaises(ConfigValidationError):
            validate_runtime_settings(s_cookie)

    def test_enabled_integrations_require_non_placeholder_credentials(self) -> None:
        base = {
            "APP_ENV": "production",
            "DATABASE_URL": "postgresql://mailox:strongpass@mailox-db:5432/mailox",
            "JWT_SECRET": "x" * 48,
            "PUBLIC_WEB_URL": "https://mailox.me",
        }
        with self.assertRaises(ConfigValidationError):
            validate_runtime_settings(
                load_settings({**base, "RESEND_ENABLED": "true", "RESEND_API_KEY": "placeholder"})
            )
        with self.assertRaises(ConfigValidationError):
            validate_runtime_settings(
                load_settings(
                    {
                        **base,
                        "GOOGLE_OAUTH_ENABLED": "true",
                        "GOOGLE_CLIENT_ID": "real-id",
                        "GOOGLE_CLIENT_SECRET": "replace-with-secret",
                    }
                )
            )
        with self.assertRaises(ConfigValidationError):
            validate_runtime_settings(
                load_settings(
                    {
                        **base,
                        "GITHUB_OAUTH_ENABLED": "true",
                        "GITHUB_CLIENT_ID": "changeme",
                        "GITHUB_CLIENT_SECRET": "real-secret",
                    }
                )
            )

        valid_prod = load_settings(
            {
                **base,
                "RESEND_ENABLED": "true",
                "RESEND_API_KEY": "re_live_1234567890",
                "GOOGLE_OAUTH_ENABLED": "true",
                "GOOGLE_CLIENT_ID": "google-client-id-real",
                "GOOGLE_CLIENT_SECRET": "google-client-secret-real",
                "GITHUB_OAUTH_ENABLED": "true",
                "GITHUB_CLIENT_ID": "github-client-id-real",
                "GITHUB_CLIENT_SECRET": "github-client-secret-real",
            }
        )
        validate_runtime_settings(valid_prod)


class SourceSyntaxAndPackagingTests(unittest.TestCase):
    """Verify all Python modules compile cleanly and Dockerfile/pyproject contracts hold."""

    def test_all_backend_python_files_compile(self) -> None:
        py_files = sorted((BACKEND_ROOT / "app").rglob("*.py")) + sorted(
            (BACKEND_ROOT / "tests").rglob("*.py")
        )
        self.assertGreaterEqual(len(py_files), 12)
        with tempfile.TemporaryDirectory() as tmpdir:
            for path in py_files:
                cfile = Path(tmpdir) / f"{path.stem}.pyc"
                py_compile.compile(str(path), cfile=str(cfile), doraise=True)

    def test_dockerfile_and_pyproject_contracts(self) -> None:
        dockerfile = (BACKEND_ROOT / "Dockerfile").read_text(encoding="utf-8")
        self.assertIn("FROM python:3.12-slim", dockerfile)
        self.assertIn("1001", dockerfile)
        self.assertIn("USER 1001", dockerfile)
        self.assertIn("EXPOSE 8000", dockerfile)
        self.assertIn("HEALTHCHECK", dockerfile)
        self.assertIn("/healthz", dockerfile)
        self.assertIn("uvicorn", dockerfile)

        pyproject = (BACKEND_ROOT / "pyproject.toml").read_text(encoding="utf-8")
        for dep in (
            "fastapi",
            "uvicorn[standard]",
            "pydantic>=2",
            "psycopg[binary]>=3.2",
            "psycopg_pool>=3.2",
            "argon2-cffi>=23.1",
            "PyJWT[crypto]>=2.9",
            "httpx>=0.27",
            "pytest",
            "ruff",
        ):
            self.assertIn(dep, pyproject)


@unittest.skipUnless(HAS_CRYPTO_DEPS, "Requires argon2-cffi, PyJWT, httpx, fastapi, psycopg")
class SecurityAndOAuthUnitTests(unittest.TestCase):
    """Full crypto, OAuth, and outbox unit tests (executed when runtime deps are installed)."""

    def test_argon2id_and_dummy_password_verify(self) -> None:
        from app.security import (
            DUMMY_PASSWORD_HASH,
            hash_password,
            verify_dummy_password,
            verify_password,
        )

        self.assertTrue(DUMMY_PASSWORD_HASH.startswith("$argon2id$"))
        hashed = hash_password("correct-horse-battery-staple")
        self.assertTrue(hashed.startswith("$argon2id$"))
        self.assertTrue(verify_password("correct-horse-battery-staple", hashed))
        self.assertFalse(verify_password("wrong-password", hashed))
        self.assertFalse(verify_dummy_password("anything"))

    def test_jwt_mint_and_verify_claims(self) -> None:
        from app.security import InvalidAccessTokenError, create_access_token, decode_access_token

        secret = "s" * 48
        token = create_access_token(
            user_id="user-1",
            email="alice@mailox.me",
            org_id="org-1",
            workspace_id="ws-1",
            role="owner",
            secret=secret,
            ttl_seconds=900,
            issuer="mailox-backend",
            audience="mailox-web",
        )
        claims = decode_access_token(
            token,
            secret=secret,
            issuer="mailox-backend",
            audience="mailox-web",
        )
        self.assertEqual(claims["sub"], "user-1")
        self.assertEqual(claims["email"], "alice@mailox.me")
        self.assertEqual(claims["org_id"], "org-1")
        self.assertEqual(claims["workspace_id"], "ws-1")
        self.assertEqual(claims["role"], "owner")
        self.assertEqual(claims["type"], "access")
        self.assertIn("jti", claims)
        self.assertIn("iat", claims)
        self.assertIn("exp", claims)

        with self.assertRaises(InvalidAccessTokenError):
            decode_access_token(
                token, secret="wrong-" + secret, issuer="mailox-backend", audience="mailox-web"
            )

    def test_tokens_otp_hmac_and_pkce(self) -> None:
        from app.security import (
            compute_pkce_challenge,
            generate_browser_binding_token,
            generate_exchange_code,
            generate_login_challenge_token,
            generate_otp_code,
            generate_pkce_pair,
            generate_refresh_token,
            hash_login_otp,
            hash_signup_otp,
            hash_token,
            verify_login_otp,
            verify_signup_otp,
        )

        refresh = generate_refresh_token()
        self.assertGreaterEqual(len(refresh), 64)
        self.assertEqual(len(hash_token(refresh)), 64)
        self.assertGreaterEqual(len(generate_exchange_code()), 40)
        self.assertGreaterEqual(len(generate_browser_binding_token()), 40)
        self.assertGreaterEqual(len(generate_login_challenge_token()), 40)

        otp = generate_otp_code()
        self.assertEqual(len(otp), 6)
        self.assertTrue(otp.isdigit())

        digest = hash_signup_otp("Alice@Example.COM ", otp, "otp-secret")
        expected = hmac.new(
            b"otp-secret",
            f"signup-otp:alice@example.com:{otp}".encode(),
            hashlib.sha256,
        ).hexdigest()
        self.assertEqual(digest, expected)
        self.assertTrue(verify_signup_otp("alice@example.com", otp, digest, "otp-secret"))
        self.assertFalse(
            verify_signup_otp(
                "alice@example.com", "000000" if otp != "000000" else "111111", digest, "otp-secret"
            )
        )

        challenge_id = "11111111-2222-3333-4444-555555555555"
        login_digest = hash_login_otp("Alice@Example.COM ", challenge_id, otp, "otp-secret")
        expected_login = hmac.new(
            b"otp-secret",
            f"login-otp:alice@example.com:{challenge_id}:{otp}".encode(),
            hashlib.sha256,
        ).hexdigest()
        self.assertEqual(login_digest, expected_login)
        self.assertTrue(
            verify_login_otp("alice@example.com", challenge_id, otp, login_digest, "otp-secret")
        )
        self.assertFalse(
            verify_login_otp(
                "alice@example.com",
                challenge_id,
                "000000" if otp != "000000" else "111111",
                login_digest,
                "otp-secret",
            )
        )
        self.assertFalse(
            verify_login_otp(
                "alice@example.com", "wrong-challenge", otp, login_digest, "otp-secret"
            )
        )

        verifier, challenge = generate_pkce_pair()
        expected_challenge = (
            base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest())
            .rstrip(b"=")
            .decode("ascii")
        )
        self.assertEqual(challenge, expected_challenge)
        self.assertEqual(compute_pkce_challenge(verifier), challenge)

    def test_github_primary_verified_non_noreply_email_selection(self) -> None:
        from app.auth.oauth import OAuthUnverifiedEmailError, select_github_primary_email

        selected = select_github_primary_email(
            [
                {"email": "123+octo@users.noreply.github.com", "primary": False, "verified": True},
                {"email": "Octo@Example.com", "primary": True, "verified": True},
            ]
        )
        self.assertEqual(selected, "octo@example.com")

        with self.assertRaises(OAuthUnverifiedEmailError):
            select_github_primary_email(
                [{"email": "123+octo@users.noreply.github.com", "primary": True, "verified": True}]
            )

        with self.assertRaises(OAuthUnverifiedEmailError):
            select_github_primary_email(
                [{"email": "octo@example.com", "primary": True, "verified": False}]
            )

    def test_outbox_delivery_idempotency_reconciliation_and_backoff(self) -> None:
        import httpx

        from app.auth.email import ResendClient, deliver_outbox_entry
        from app.auth.repository import compute_backoff_until

        anchor = datetime(2026, 1, 1, 0, 0, 0, tzinfo=UTC)
        self.assertEqual(compute_backoff_until(1, now=anchor), anchor + timedelta(seconds=30))
        self.assertEqual(compute_backoff_until(2, now=anchor), anchor + timedelta(seconds=60))
        self.assertEqual(compute_backoff_until(20, now=anchor), anchor + timedelta(seconds=3600))

        seen_headers: list[dict[str, str]] = []

        def handler(request: httpx.Request) -> httpx.Response:
            seen_headers.append(dict(request.headers))
            if request.method == "POST" and request.url.path == "/emails":
                return httpx.Response(200, json={"id": "re_msg_123"})
            if request.method == "GET" and request.url.path == "/emails/re_msg_existing":
                return httpx.Response(
                    200, json={"id": "re_msg_existing", "last_event": "delivered"}
                )
            return httpx.Response(500, json={"error": "boom"})

        http_client = httpx.Client(transport=httpx.MockTransport(handler))
        resend = ResendClient(api_key="re_test_key", http_client=http_client)
        settings = load_settings({"RESEND_ENABLED": "true", "RESEND_API_KEY": "re_test_key"})

        conn = FakeConnection()
        outcome = deliver_outbox_entry(
            conn,
            {
                "id": "outbox-1",
                "idempotency_key": "welcome:user-1",
                "from_email": DEFAULT_RESEND_WELCOME_FROM_EMAIL,
                "to_email": "alice@mailox.me",
                "subject": "Welcome",
                "html_body": "<p>Hi</p>",
                "text_body": "Hi",
                "attempts": 0,
                "max_attempts": 5,
                "provider_message_id": None,
            },
            resend,
            settings,
            claim_owner="worker-1",
        )
        self.assertEqual(outcome, "sent")
        self.assertEqual(seen_headers[0]["idempotency-key"], "welcome:user-1")

        # Reconciliation via GET /emails/{id} when provider_message_id already exists
        reconcile_outcome = deliver_outbox_entry(
            conn,
            {
                "id": "outbox-2",
                "idempotency_key": "welcome:user-2",
                "from_email": DEFAULT_RESEND_WELCOME_FROM_EMAIL,
                "to_email": "bob@mailox.me",
                "subject": "Welcome",
                "html_body": "<p>Hi</p>",
                "text_body": "Hi",
                "attempts": 0,
                "max_attempts": 5,
                "provider_message_id": "re_msg_existing",
            },
            resend,
            settings,
            claim_owner="worker-1",
        )
        self.assertEqual(reconcile_outcome, "reconciled")

    def test_google_oidc_rs256_jwks_and_nonce_verification(self) -> None:
        import httpx
        import jwt
        from cryptography.hazmat.primitives.asymmetric import rsa

        from app.auth.oauth import (
            GoogleJwksCache,
            OAuthTokenVerificationError,
            verify_google_id_token,
        )

        private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        public_jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(private_key.public_key()))
        public_jwk["kid"] = "google-test-kid-1"
        public_jwk["use"] = "sig"
        public_jwk["alg"] = "RS256"

        def jwks_handler(_request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                json={"keys": [public_jwk]},
                headers={"Cache-Control": "public, max-age=3600"},
            )

        client = httpx.Client(transport=httpx.MockTransport(jwks_handler))
        cache = GoogleJwksCache()
        now = int(datetime.now(UTC).timestamp())
        id_token = jwt.encode(
            {
                "iss": "https://accounts.google.com",
                "aud": "google-client-123",
                "sub": "google-sub-999",
                "email": "alice@gmail.com",
                "email_verified": True,
                "nonce": "expected-nonce-abc",
                "name": "Alice",
                "iat": now,
                "exp": now + 300,
            },
            private_key,
            algorithm="RS256",
            headers={"kid": "google-test-kid-1"},
        )
        claims = verify_google_id_token(
            id_token,
            client_id="google-client-123",
            expected_nonce="expected-nonce-abc",
            jwks_cache=cache,
            http_client=client,
        )
        self.assertEqual(claims["sub"], "google-sub-999")
        self.assertEqual(claims["email"], "alice@gmail.com")

        with self.assertRaises(OAuthTokenVerificationError):
            verify_google_id_token(
                id_token,
                client_id="google-client-123",
                expected_nonce="wrong-nonce",
                jwks_cache=cache,
                http_client=client,
            )

    def test_build_signup_otp_email_editorial_design(self) -> None:
        from app.auth.email import build_signup_otp_email

        subject, html_body, text_body = build_signup_otp_email(
            "alice+test@mailox.me",
            "482913",
            10,
        )
        self.assertEqual(subject, "Your Mailox verification code")
        self.assertIn("<!DOCTYPE html>", html_body)
        self.assertIn(
            "Enter this 6-digit verification code to finish setting up your Mailox workspace.",
            html_body,
        )
        for token in ("#f7f4ee", "#fdfbf7", "#e5dfd4", "#1f1b16", "#5e554a", "#0f766e"):
            self.assertIn(token, html_body)
        self.assertIn("482913", html_body)
        self.assertIn("alice+test@mailox.me", html_body)
        self.assertIn("10 minutes", html_body)
        self.assertIn("482913", text_body)
        self.assertIn("alice+test@mailox.me", text_body)
        self.assertIn("10 minutes", text_body)

        _, escaped_html, _ = build_signup_otp_email("<script>@mailox.me", "123456", 5)
        self.assertNotIn("<script>", escaped_html)
        self.assertIn("&lt;script&gt;@mailox.me", escaped_html)

    def test_build_login_otp_email_templates_and_preheader(self) -> None:
        from app.auth.email import build_login_otp_email

        for method, expected_label in (
            ("password", "your password"),
            ("google", "Google"),
            ("github", "GitHub"),
        ):
            subject, html_body, text_body = build_login_otp_email(
                "alice+login@mailox.me",
                "918273",
                10,
                auth_method=method,
            )
            self.assertEqual(subject, "Your Mailox sign-in verification code")
            self.assertIn("<!DOCTYPE html>", html_body)
            self.assertIn(
                "Use this 6-digit security code to confirm your Mailox sign-in.",
                html_body,
            )
            self.assertIn('<table role="presentation"', html_body)
            for token in ("#f7f4ee", "#fdfbf7", "#e5dfd4", "#1f1b16", "#5e554a", "#0f766e"):
                self.assertIn(token, html_body)
            self.assertIn("918273", html_body)
            self.assertIn("alice+login@mailox.me", html_body)
            self.assertIn(expected_label, html_body)
            self.assertIn("10 minutes", html_body)
            self.assertIn("Connected Accounts", html_body)

            self.assertIn("Mailox - Confirm your sign-in", text_body)
            self.assertIn("918273", text_body)
            self.assertIn("alice+login@mailox.me", text_body)
            self.assertIn(expected_label, text_body)
            self.assertIn("10 minutes", text_body)
            self.assertIn("Connected Accounts", text_body)

        _, escaped_html, _ = build_login_otp_email(
            "<script>@mailox.me",
            "123456",
            5,
            auth_method="google",
        )
        self.assertNotIn("<script>", escaped_html)
        self.assertIn("&lt;script&gt;@mailox.me", escaped_html)

    def test_build_welcome_body_html_and_plain_text_bullets(self) -> None:
        from app.auth.email import build_welcome_body

        html_body, text_body = build_welcome_body(
            "alice@mailox.me",
            "Alice <Owner>",
            "https://mailox.me/",
        )
        self.assertIn("<!DOCTYPE html>", html_body)
        self.assertIn(
            "Your Personal workspace is active: zero-rule inbox triage, "
            "confidence scores, and unified security.",
            html_body,
        )
        self.assertIn("Welcome to Mailox, Alice &lt;Owner&gt;", html_body)
        self.assertIn("Personal workspace", html_body)
        self.assertIn("<ul", html_body)
        self.assertEqual(html_body.count("<li"), 3)
        self.assertIn("Zero-rule inbox triage", html_body)
        self.assertIn("Subcategories &amp; confidence scores", html_body)
        self.assertIn("Simple, secure access", html_body)
        self.assertIn("Open Mailox Inbox", html_body)
        self.assertIn('href="https://mailox.me/inbox"', html_body)
        for token in ("#f7f4ee", "#fdfbf7", "#0f766e"):
            self.assertIn(token, html_body)

        self.assertIn("Welcome to Mailox, Alice <Owner>!", text_body)
        self.assertIn("Personal workspace", text_body)
        self.assertIn("- Zero-rule inbox triage:", text_body)
        self.assertIn("- Subcategories & confidence scores:", text_body)
        self.assertIn("- Simple, secure access:", text_body)
        self.assertIn("Open Mailox Inbox: https://mailox.me/inbox", text_body)

    def test_claim_outbox_entry_by_id(self) -> None:
        from app.auth.repository import claim_outbox_entry_by_id

        expected_row = {
            "id": "ob-123",
            "idempotency_key": "signup-otp:otp-1:0",
            "kind": "signup_otp",
            "from_email": DEFAULT_RESEND_FROM_EMAIL,
            "to_email": "alice@mailox.me",
            "subject": "Your Mailox verification code",
            "html_body": "<p>123456</p>",
            "text_body": "123456",
            "status": "sending",
            "attempts": 0,
            "max_attempts": 5,
            "provider_message_id": None,
            "last_error": None,
        }
        conn = FakeConnection(responses=[[expected_row], []])

        claimed = claim_outbox_entry_by_id(
            conn,
            entry_id="ob-123",
            claim_owner="api:test",
            lease_seconds=45,
        )
        self.assertEqual(claimed, expected_row)
        sql, params = conn.cursor_obj.queries[0]
        self.assertIn("UPDATE email_outbox", sql)
        self.assertIn("eo.status = 'pending'", sql)
        self.assertEqual(params, ("api:test", 45, "ob-123"))

        not_claimed = claim_outbox_entry_by_id(
            conn,
            entry_id="ob-123",
            claim_owner="api:test",
        )
        self.assertIsNone(not_claimed)


if __name__ == "__main__":
    unittest.main()
