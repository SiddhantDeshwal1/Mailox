"""Google Cloud Pub/Sub OIDC push JWT verification and Gmail notification decoding."""

from __future__ import annotations

import base64
import binascii
import hmac
import json
from typing import Any

import httpx
import jwt
from jwt import InvalidTokenError

from app.auth.oauth import GOOGLE_ISSUERS, GoogleJwksCache, OAuthError


class PubSubVerificationError(Exception):
    """Raised when a Pub/Sub push request fails OIDC bearer authentication."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class PubSubPayloadError(Exception):
    """Raised when a Pub/Sub push webhook body is malformed or missing Gmail fields."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def _extract_bearer_token(authorization_header: str | None) -> str:
    if not authorization_header or not isinstance(authorization_header, str):
        raise PubSubVerificationError("pubsub_missing_auth", "Missing Authorization bearer header")
    parts = authorization_header.strip().split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1].strip():
        raise PubSubVerificationError("pubsub_invalid_auth", "Invalid Authorization bearer header")
    return parts[1].strip()


_DEFAULT_PUBSUB_JWKS_CACHE = GoogleJwksCache()


def verify_pubsub_oidc_bearer(
    authorization_header: str | None,
    *,
    audience: str,
    expected_email: str = "",
    expected_sa_email: str | None = None,
    jwks_cache: GoogleJwksCache | None = None,
    http_client: httpx.Client | None = None,
) -> dict[str, Any]:
    """Verify a Google Pub/Sub OIDC push bearer token against Google JWKS and expected claims."""
    clean_audience = audience.strip()
    resolved_email = expected_sa_email if expected_sa_email is not None else expected_email
    clean_expected_email = resolved_email.strip().lower()
    cache = jwks_cache or _DEFAULT_PUBSUB_JWKS_CACHE
    if not clean_audience or not clean_expected_email:
        raise PubSubVerificationError(
            "pubsub_not_configured",
            "Pub/Sub push audience and service account email must be configured",
        )

    token = _extract_bearer_token(authorization_header)

    try:
        header = jwt.get_unverified_header(token)
    except InvalidTokenError as exc:
        raise PubSubVerificationError(
            "pubsub_invalid_token",
            "Malformed Pub/Sub OIDC token header",
        ) from exc

    if header.get("alg") != "RS256":
        raise PubSubVerificationError(
            "pubsub_invalid_token",
            "Unexpected Pub/Sub OIDC token signing algorithm",
        )

    kid = header.get("kid")
    if not isinstance(kid, str) or not kid.strip():
        raise PubSubVerificationError(
            "pubsub_invalid_token",
            "Pub/Sub OIDC token missing key id (kid)",
        )

    try:
        jwk_dict = cache.get_key(kid, http_client=http_client, force_refresh=False)
        if jwk_dict is None:
            jwk_dict = cache.get_key(kid, http_client=http_client, force_refresh=True)
    except OAuthError as exc:
        raise PubSubVerificationError(
            "pubsub_jwks_unavailable",
            f"Unable to fetch Google JWKS: {exc.message}",
        ) from exc

    if jwk_dict is None:
        raise PubSubVerificationError(
            "pubsub_invalid_token",
            "Unable to find matching Google JWKS signing key",
        )

    try:
        signing_key = jwt.PyJWK.from_dict(jwk_dict).key
        claims = jwt.decode(
            token,
            signing_key,
            algorithms=["RS256"],
            audience=clean_audience,
            options={"require": ["iss", "aud", "exp", "iat"]},
        )
    except InvalidTokenError as exc:
        raise PubSubVerificationError(
            "pubsub_invalid_token",
            "Pub/Sub OIDC token signature or claims verification failed",
        ) from exc

    if claims.get("iss") not in GOOGLE_ISSUERS:
        raise PubSubVerificationError(
            "pubsub_invalid_token",
            "Invalid Pub/Sub OIDC token issuer",
        )

    if claims.get("email_verified") is not True:
        raise PubSubVerificationError(
            "pubsub_unverified_email",
            "Pub/Sub OIDC token email is not verified",
        )

    token_email = str(claims.get("email") or "").strip().lower()
    if not token_email or not hmac.compare_digest(token_email, clean_expected_email):
        raise PubSubVerificationError(
            "pubsub_unauthorized_sender",
            "Pub/Sub OIDC token service account email mismatch",
        )

    return dict(claims)


def _decode_base64_json(encoded: str) -> dict[str, Any]:
    raw_str = encoded.strip()
    if not raw_str:
        raise PubSubPayloadError("pubsub_empty_data", "Pub/Sub message.data is empty")
    padded = raw_str + ("=" * ((-len(raw_str)) % 4))
    try:
        decoded_bytes = base64.b64decode(padded, validate=False)
        payload = json.loads(decoded_bytes.decode("utf-8"))
    except (binascii.Error, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise PubSubPayloadError(
            "pubsub_invalid_data",
            "Pub/Sub message.data is not valid base64-encoded JSON",
        ) from exc

    if not isinstance(payload, dict):
        raise PubSubPayloadError(
            "pubsub_invalid_data", "Pub/Sub decoded payload must be a JSON object"
        )
    return payload


def decode_pubsub_push_payload(body: dict[str, Any]) -> tuple[str, str]:
    """Decode a Gmail Pub/Sub push JSON envelope into `(email_address, history_id)`."""
    if not isinstance(body, dict):
        raise PubSubPayloadError("pubsub_invalid_body", "Pub/Sub push body must be a JSON object")

    message = body.get("message")
    if not isinstance(message, dict):
        raise PubSubPayloadError("pubsub_missing_message", "Pub/Sub push body missing 'message'")

    encoded_data = message.get("data")
    if not isinstance(encoded_data, str) or not encoded_data.strip():
        raise PubSubPayloadError("pubsub_missing_data", "Pub/Sub message missing base64 'data'")

    payload = _decode_base64_json(encoded_data)

    email_address = payload.get("emailAddress")
    history_id = payload.get("historyId")
    if not isinstance(email_address, str) or not email_address.strip():
        raise PubSubPayloadError(
            "pubsub_missing_email",
            "Pub/Sub Gmail payload missing 'emailAddress'",
        )
    if history_id is None or (isinstance(history_id, str) and not history_id.strip()):
        raise PubSubPayloadError(
            "pubsub_missing_history_id",
            "Pub/Sub Gmail payload missing 'historyId'",
        )

    return email_address.strip().lower(), str(history_id).strip()
