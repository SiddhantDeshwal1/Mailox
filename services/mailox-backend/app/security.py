"""Cryptographic primitives for passwords, JWTs, opaque tokens, OTPs, and PKCE."""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import time
import uuid
from typing import Any

import jwt
from argon2 import PasswordHasher, Type
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from jwt import InvalidTokenError

_PASSWORD_HASHER = PasswordHasher(type=Type.ID)
DUMMY_PASSWORD_HASH: str = _PASSWORD_HASHER.hash("mailox-timing-guard-dummy-secret")


class InvalidAccessTokenError(Exception):
    """Raised when a bearer access token cannot be verified or lacks required claims."""


def hash_password(password: str) -> str:
    """Hash a plaintext password using Argon2id."""
    return _PASSWORD_HASHER.hash(password)


def verify_password(password: str, password_hash: str) -> bool:
    """Verify a plaintext password against an Argon2id hash in constant-ish time."""
    if not password or not password_hash:
        return False
    try:
        return _PASSWORD_HASHER.verify(password_hash, password)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


def verify_dummy_password(password: str) -> bool:
    """Execute Argon2id verification against a precomputed dummy hash to equalize timing."""
    verify_password(password or "dummy", DUMMY_PASSWORD_HASH)
    return False


def password_needs_rehash(password_hash: str) -> bool:
    """Return True if an existing Argon2 hash should be upgraded to current parameters."""
    try:
        return _PASSWORD_HASHER.check_needs_rehash(password_hash)
    except Exception:
        return False


def create_access_token(
    *,
    user_id: str,
    email: str,
    org_id: str,
    workspace_id: str,
    role: str,
    secret: str,
    ttl_seconds: int = 900,
    issuer: str | None = None,
    audience: str | None = None,
) -> str:
    """Mint a signed HS256 JWT access token with workspace/org tenancy claims."""
    now = int(time.time())
    payload: dict[str, Any] = {
        "sub": user_id,
        "email": email,
        "org_id": org_id,
        "workspace_id": workspace_id,
        "role": role,
        "type": "access",
        "jti": str(uuid.uuid4()),
        "iat": now,
        "exp": now + ttl_seconds,
    }
    if issuer:
        payload["iss"] = issuer
    if audience:
        payload["aud"] = audience
    token = jwt.encode(payload, secret, algorithm="HS256")
    return token if isinstance(token, str) else token.decode("utf-8")


def decode_access_token(
    token: str,
    *,
    secret: str,
    issuer: str | None = None,
    audience: str | None = None,
) -> dict[str, Any]:
    """Decode and strictly verify an HS256 access JWT."""
    options: dict[str, Any] = {
        "require": ["sub", "email", "org_id", "workspace_id", "role", "type", "jti", "iat", "exp"],
    }
    kwargs: dict[str, Any] = {
        "algorithms": ["HS256"],
        "options": options,
    }
    if issuer:
        kwargs["issuer"] = issuer
    if audience:
        kwargs["audience"] = audience
    else:
        options["verify_aud"] = False

    try:
        payload = jwt.decode(token, secret, **kwargs)
    except InvalidTokenError as exc:
        raise InvalidAccessTokenError("Invalid or expired access token") from exc

    if payload.get("type") != "access":
        raise InvalidAccessTokenError("Token type is not access")

    for required_str_claim in ("sub", "email", "org_id", "workspace_id", "role", "jti"):
        val = payload.get(required_str_claim)
        if not isinstance(val, str) or not val:
            raise InvalidAccessTokenError(f"Missing or invalid claim: {required_str_claim}")

    return payload


def generate_refresh_token() -> str:
    """Generate a 48-byte URL-safe opaque refresh token."""
    return secrets.token_urlsafe(48)


def generate_exchange_code() -> str:
    """Generate a 32-byte URL-safe single-use OAuth exchange code."""
    return secrets.token_urlsafe(32)


def generate_browser_binding_token() -> str:
    """Generate a 32-byte URL-safe OAuth browser binding token."""
    return secrets.token_urlsafe(32)


def generate_oauth_state() -> str:
    """Generate a 32-byte URL-safe OAuth state parameter."""
    return secrets.token_urlsafe(32)


def generate_oauth_nonce() -> str:
    """Generate a 32-byte URL-safe OIDC nonce."""
    return secrets.token_urlsafe(32)


def generate_login_challenge_token() -> str:
    """Generate a 32-byte URL-safe opaque login challenge token."""
    return secrets.token_urlsafe(32)


def hash_token(raw_token: str) -> str:
    """Compute the SHA-256 hex digest of an opaque token."""
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def generate_otp_code() -> str:
    """Generate a cryptographically random 6-digit numeric OTP string."""
    return f"{secrets.randbelow(1_000_000):06d}"


def hash_signup_otp(email: str, otp: str, secret: str) -> str:
    """Compute HMAC-SHA256 digest for 'signup-otp:{email_lower}:{otp}'."""
    email_lower = email.strip().lower()
    message = f"signup-otp:{email_lower}:{otp}".encode()
    return hmac.new(secret.encode("utf-8"), message, hashlib.sha256).hexdigest()


def verify_signup_otp(email: str, otp: str, expected_digest: str, secret: str) -> bool:
    """Constant-time verification of a 6-digit signup OTP against its HMAC-SHA256 digest."""
    if not otp or not expected_digest or not secret:
        return False
    computed = hash_signup_otp(email, otp.strip(), secret)
    return hmac.compare_digest(computed, expected_digest)


def hash_login_otp(email: str, challenge_id: str, otp: str, secret: str) -> str:
    """Compute HMAC-SHA256 digest for 'login-otp:{email_lower}:{challenge_id}:{otp}'."""
    email_lower = email.strip().lower()
    message = f"login-otp:{email_lower}:{challenge_id}:{otp}".encode()
    return hmac.new(secret.encode("utf-8"), message, hashlib.sha256).hexdigest()


def verify_login_otp(
    email: str, challenge_id: str, otp: str, expected_digest: str, secret: str
) -> bool:
    """Constant-time verification of a 6-digit login OTP against its HMAC-SHA256 digest."""
    if not otp or not expected_digest or not secret or not challenge_id:
        return False
    computed = hash_login_otp(email, challenge_id, otp.strip(), secret)
    return hmac.compare_digest(computed, expected_digest)


def generate_pkce_verifier() -> str:
    """Generate an RFC 7636 PKCE code verifier (64 URL-safe characters)."""
    return secrets.token_urlsafe(48)


def compute_pkce_challenge(verifier: str) -> str:
    """Compute the S256 PKCE code challenge from a code verifier."""
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def generate_pkce_pair() -> tuple[str, str]:
    """Generate a (verifier, s256_challenge) pair for OAuth PKCE."""
    verifier = generate_pkce_verifier()
    return verifier, compute_pkce_challenge(verifier)


def constant_time_equals(a: str, b: str) -> bool:
    """Compare two strings using hmac.compare_digest."""
    return hmac.compare_digest(a.encode("utf-8"), b.encode("utf-8"))
