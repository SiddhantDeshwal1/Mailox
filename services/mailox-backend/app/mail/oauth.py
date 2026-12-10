"""Gmail OAuth 2.0 authorization, code exchange, token refresh, and best-effort revocation."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlencode

import httpx

from app.auth.oauth import (
    GOOGLE_AUTH_URL,
    GOOGLE_TOKEN_URL,
    GoogleJwksCache,
    OAuthError,
    OAuthProviderError,
    OAuthUserProfile,
    verify_google_id_token,
)
from app.config import Settings

logger = logging.getLogger(__name__)

GMAIL_MODIFY_SCOPE = "https://www.googleapis.com/auth/gmail.modify"
GMAIL_CONNECT_SCOPES: tuple[str, ...] = ("openid", "email", "profile", GMAIL_MODIFY_SCOPE)
GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke"


class GmailOAuthError(OAuthError):
    """Base error for Gmail OAuth authorization, token exchange, and refresh failures."""


class GmailReauthRequiredError(GmailOAuthError):
    """Raised when Google returns `invalid_grant` or refresh credentials are revoked/missing."""


class GmailInsufficientScopeError(GmailOAuthError):
    """Raised when the user completes Google OAuth without granting `gmail.modify`."""


@dataclass(frozen=True, slots=True)
class GmailTokenExchangeResult:
    """Verified Google OIDC profile and OAuth token bundle for a connected Gmail mailbox."""

    access_token: str
    refresh_token: str | None
    expires_in: int
    expires_at: datetime
    token_type: str
    granted_scopes: list[str]
    profile: OAuthUserProfile

    @property
    def has_modify_scope(self) -> bool:
        """Return True if `https://www.googleapis.com/auth/gmail.modify` was granted."""
        return GMAIL_MODIFY_SCOPE in self.granted_scopes

    @property
    def email(self) -> str:
        """Return verified lowercase Google account email."""
        return self.profile.email

    @property
    def provider_user_id(self) -> str:
        """Return verified Google OIDC subject identifier."""
        return self.profile.provider_user_id

    @property
    def display_name(self) -> str:
        """Return display name from Google profile."""
        return self.profile.display_name

    @property
    def token_expires_at(self) -> datetime:
        """Return UTC expiration timestamp for the access token."""
        return self.expires_at


@dataclass(frozen=True, slots=True)
class GmailRefreshedToken:
    """Refreshed Google OAuth access token bundle."""

    access_token: str
    expires_in: int
    expires_at: datetime
    token_type: str
    granted_scopes: list[str]
    refresh_token: str | None = None


def _parse_scopes(raw_scope: Any) -> list[str]:
    if isinstance(raw_scope, str):
        return [item for item in raw_scope.strip().split() if item]
    if isinstance(raw_scope, (list, tuple)):
        return [str(item).strip() for item in raw_scope if str(item).strip()]
    return []


def _parse_expires_in(raw_expires: Any, *, default: int = 3600) -> int:
    try:
        parsed = int(raw_expires)
    except (TypeError, ValueError):
        return default
    return max(60, parsed)


def build_gmail_authorize_url(
    settings: Settings,
    *,
    state: str,
    code_challenge: str,
    nonce: str,
    redirect_uri: str,
    login_hint: str | None = None,
    scopes: tuple[str, ...] = GMAIL_CONNECT_SCOPES,
    access_type: str = "offline",
    prompt: str = "consent",
    include_granted_scopes: bool = True,
) -> str:
    """Build the Google OAuth2 authorization URL with PKCE S256 and `gmail.modify` scope."""
    params: dict[str, str] = {
        "client_id": settings.google_client_id,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": " ".join(scopes),
        "state": state,
        "code_challenge": code_challenge,
        "code_challenge_method": "S256",
        "nonce": nonce,
        "access_type": access_type,
        "prompt": prompt,
        "include_granted_scopes": "true" if include_granted_scopes else "false",
    }
    if login_hint and login_hint.strip():
        params["login_hint"] = login_hint.strip()
    return f"{GOOGLE_AUTH_URL}?{urlencode(params)}"


def exchange_gmail_code(
    settings: Settings,
    *,
    code: str,
    code_verifier: str,
    redirect_uri: str,
    expected_nonce: str,
    jwks_cache: GoogleJwksCache | None = None,
    http_client: httpx.Client | None = None,
) -> GmailTokenExchangeResult:
    """Exchange a Gmail OAuth code for tokens, scopes, and a verified Google ID profile."""
    client = http_client or httpx.Client(timeout=10.0)
    owns_client = http_client is None
    try:
        resp = client.post(
            GOOGLE_TOKEN_URL,
            data={
                "client_id": settings.google_client_id,
                "client_secret": settings.google_client_secret,
                "code": code,
                "code_verifier": code_verifier,
                "redirect_uri": redirect_uri,
                "grant_type": "authorization_code",
            },
            headers={"Accept": "application/json"},
        )
        if resp.status_code != 200:
            raise OAuthProviderError(
                "oauth_provider_error",
                f"Gmail OAuth token exchange failed ({resp.status_code})",
            )
        token_payload = resp.json()
        if not isinstance(token_payload, dict):
            raise OAuthProviderError("oauth_provider_error", "Malformed Google token payload")

        id_token = token_payload.get("id_token")
        if not isinstance(id_token, str) or not id_token:
            raise OAuthProviderError(
                "oauth_provider_error",
                "Google token response missing id_token",
            )

        access_token = token_payload.get("access_token")
        if not isinstance(access_token, str) or not access_token:
            raise OAuthProviderError(
                "oauth_provider_error",
                "Google token response missing access_token",
            )

        claims = verify_google_id_token(
            id_token,
            client_id=settings.google_client_id,
            expected_nonce=expected_nonce,
            jwks_cache=jwks_cache,
            http_client=client,
        )
    except httpx.HTTPError as exc:
        raise OAuthProviderError(
            "oauth_provider_error",
            f"Gmail OAuth token exchange network error: {exc.__class__.__name__}",
        ) from exc
    finally:
        if owns_client:
            client.close()

    email = str(claims["email"]).strip().lower()
    display_name = str(claims.get("name") or "").strip() or email.split("@")[0]
    profile = OAuthUserProfile(
        provider="google",
        provider_user_id=str(claims["sub"]),
        email=email,
        email_verified=True,
        display_name=display_name,
    )

    raw_refresh = token_payload.get("refresh_token")
    refresh_token = raw_refresh if isinstance(raw_refresh, str) and raw_refresh else None
    expires_in = _parse_expires_in(token_payload.get("expires_in"))
    expires_at = datetime.now(UTC) + timedelta(seconds=expires_in)
    granted_scopes = _parse_scopes(token_payload.get("scope"))
    token_type = str(token_payload.get("token_type") or "Bearer")

    return GmailTokenExchangeResult(
        access_token=access_token,
        refresh_token=refresh_token,
        expires_in=expires_in,
        expires_at=expires_at,
        token_type=token_type,
        granted_scopes=granted_scopes,
        profile=profile,
    )


def refresh_gmail_access_token(
    settings: Settings,
    *,
    refresh_token: str,
    http_client: httpx.Client | None = None,
) -> GmailRefreshedToken:
    """Refresh an OAuth access token, raising `GmailReauthRequiredError` on `invalid_grant`."""
    if not refresh_token or not refresh_token.strip():
        raise GmailReauthRequiredError(
            "gmail_reauth_required",
            "Missing refresh token; mailbox reconnection is required",
        )

    client = http_client or httpx.Client(timeout=10.0)
    owns_client = http_client is None
    try:
        resp = client.post(
            GOOGLE_TOKEN_URL,
            data={
                "client_id": settings.google_client_id,
                "client_secret": settings.google_client_secret,
                "refresh_token": refresh_token,
                "grant_type": "refresh_token",
            },
            headers={"Accept": "application/json"},
        )
    except httpx.HTTPError as exc:
        raise OAuthProviderError(
            "oauth_provider_error",
            f"Google token refresh network error: {exc.__class__.__name__}",
        ) from exc
    finally:
        if owns_client:
            client.close()

    try:
        payload = resp.json()
    except ValueError:
        payload = {}

    if resp.status_code != 200:
        err_code = (
            str(payload.get("error") or "").strip().lower() if isinstance(payload, dict) else ""
        )
        if err_code == "invalid_grant":
            raise GmailReauthRequiredError(
                "gmail_reauth_required",
                "Google refresh token expired or revoked (invalid_grant)",
            )
        raise OAuthProviderError(
            "oauth_provider_error",
            f"Google token refresh failed ({resp.status_code})",
        )

    if not isinstance(payload, dict) or not isinstance(payload.get("access_token"), str):
        raise OAuthProviderError(
            "oauth_provider_error",
            "Google token refresh response missing access_token",
        )

    expires_in = _parse_expires_in(payload.get("expires_in"))
    expires_at = datetime.now(UTC) + timedelta(seconds=expires_in)
    raw_rotated_refresh = payload.get("refresh_token")
    rotated_refresh = (
        raw_rotated_refresh
        if isinstance(raw_rotated_refresh, str) and raw_rotated_refresh
        else None
    )
    return GmailRefreshedToken(
        access_token=payload["access_token"],
        expires_in=expires_in,
        expires_at=expires_at,
        token_type=str(payload.get("token_type") or "Bearer"),
        granted_scopes=_parse_scopes(payload.get("scope")),
        refresh_token=rotated_refresh,
    )


def revoke_google_token(
    token: str,
    *,
    http_client: httpx.Client | None = None,
) -> bool:
    """Best-effort Google OAuth token revocation; never raises or logs token material."""
    if not token or not token.strip():
        return False

    client = http_client or httpx.Client(timeout=5.0)
    owns_client = http_client is None
    try:
        resp = client.post(
            GOOGLE_REVOKE_URL,
            data={"token": token},
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )
        return resp.status_code == 200
    except Exception as exc:
        logger.warning("Best-effort Google token revocation failed: %s", exc.__class__.__name__)
        return False
    finally:
        if owns_client:
            client.close()
