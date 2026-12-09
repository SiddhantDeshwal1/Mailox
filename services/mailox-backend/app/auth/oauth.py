"""Google OIDC (RS256 JWKS + nonce + PKCE) and GitHub OAuth (PKCE) clients."""

from __future__ import annotations

import hmac
import re
import threading
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlencode

import httpx
import jwt
from jwt import InvalidTokenError

from app.config import Settings

SUPPORTED_OAUTH_PROVIDERS = ("google", "github")

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs"
GOOGLE_ISSUERS = frozenset({"https://accounts.google.com", "accounts.google.com"})

GITHUB_AUTH_URL = "https://github.com/login/oauth/authorize"
GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token"
GITHUB_USER_URL = "https://api.github.com/user"
GITHUB_EMAILS_URL = "https://api.github.com/user/emails"

_MAX_AGE_RE = re.compile(r"max-age=(\d+)", re.IGNORECASE)


class OAuthError(Exception):
    """Base error for OAuth authorization/exchange failures."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class OAuthProviderError(OAuthError):
    """Raised when the upstream OAuth provider returns an error or invalid payload."""


class OAuthTokenVerificationError(OAuthError):
    """Raised when OIDC ID token signature, issuer, audience, or nonce verification fails."""


class OAuthUnverifiedEmailError(OAuthError):
    """Raised when the provider account has no verified usable email address."""


@dataclass(frozen=True, slots=True)
class OAuthUserProfile:
    """Normalized verified identity profile returned by an OAuth provider."""

    provider: str
    provider_user_id: str
    email: str
    email_verified: bool
    display_name: str


def is_github_noreply_email(email: str) -> bool:
    """Return True if an email address is a synthetic GitHub noreply address."""
    lowered = email.strip().lower()
    return lowered.endswith("@users.noreply.github.com") or lowered.endswith("@noreply.github.com")


def select_github_primary_email(emails: list[dict[str, Any]]) -> str:
    """Select the primary, verified, non-noreply email from GitHub /user/emails."""
    for entry in emails:
        if not isinstance(entry, dict):
            continue
        raw_email = str(entry.get("email") or "").strip()
        if not raw_email:
            continue
        if entry.get("primary") is True and entry.get("verified") is True:
            if is_github_noreply_email(raw_email):
                raise OAuthUnverifiedEmailError(
                    "oauth_unverified_email",
                    "GitHub primary email must not be a GitHub noreply address",
                )
            return raw_email.lower()
    raise OAuthUnverifiedEmailError(
        "oauth_unverified_email",
        "GitHub account must have a primary verified email address",
    )


class GoogleJwksCache:
    """Thread-safe in-memory cache for Google OIDC JWKS public keys."""

    def __init__(
        self,
        *,
        jwks_url: str = GOOGLE_JWKS_URL,
        default_ttl_seconds: int = 3600,
    ) -> None:
        self._jwks_url = jwks_url
        self._default_ttl_seconds = default_ttl_seconds
        self._lock = threading.Lock()
        self._keys_by_kid: dict[str, dict[str, Any]] = {}
        self._expires_at: float = 0.0

    def _parse_ttl(self, cache_control: str | None) -> int:
        if cache_control:
            match = _MAX_AGE_RE.search(cache_control)
            if match:
                return max(60, min(int(match.group(1)), 86400))
        return self._default_ttl_seconds

    def get_key(
        self,
        kid: str,
        *,
        http_client: httpx.Client | None = None,
        force_refresh: bool = False,
    ) -> dict[str, Any] | None:
        """Retrieve a JWK dict by key ID, refreshing from Google JWKS endpoint when stale."""
        now = time.monotonic()
        with self._lock:
            if not force_refresh and now < self._expires_at and kid in self._keys_by_kid:
                return self._keys_by_kid[kid]

        client = http_client or httpx.Client(timeout=10.0)
        owns_client = http_client is None
        try:
            response = client.get(self._jwks_url)
            if response.status_code != 200:
                raise OAuthProviderError(
                    "oauth_provider_error",
                    f"Failed to fetch Google JWKS ({response.status_code})",
                )
            payload = response.json()
            ttl = self._parse_ttl(response.headers.get("Cache-Control"))
        except httpx.HTTPError as exc:
            raise OAuthProviderError(
                "oauth_provider_error",
                f"Failed to contact Google JWKS endpoint: {exc.__class__.__name__}",
            ) from exc
        finally:
            if owns_client:
                client.close()

        raw_keys = payload.get("keys") if isinstance(payload, dict) else None
        if not isinstance(raw_keys, list):
            raise OAuthProviderError("oauth_provider_error", "Malformed Google JWKS payload")

        parsed: dict[str, dict[str, Any]] = {}
        for key in raw_keys:
            if isinstance(key, dict) and isinstance(key.get("kid"), str):
                parsed[key["kid"]] = key

        with self._lock:
            self._keys_by_kid = parsed
            self._expires_at = time.monotonic() + ttl
            return self._keys_by_kid.get(kid)


_DEFAULT_GOOGLE_JWKS_CACHE = GoogleJwksCache()


def verify_google_id_token(
    id_token: str,
    *,
    client_id: str,
    expected_nonce: str,
    jwks_cache: GoogleJwksCache | None = None,
    http_client: httpx.Client | None = None,
) -> dict[str, Any]:
    """Verify Google OIDC ID token signature (RS256 JWKS), iss, aud, exp, nonce, and email."""
    cache = jwks_cache or _DEFAULT_GOOGLE_JWKS_CACHE
    try:
        header = jwt.get_unverified_header(id_token)
    except InvalidTokenError as exc:
        raise OAuthTokenVerificationError(
            "oauth_provider_error",
            "Malformed Google ID token header",
        ) from exc

    if header.get("alg") != "RS256":
        raise OAuthTokenVerificationError(
            "oauth_provider_error",
            "Unexpected Google ID token signing algorithm",
        )

    kid = header.get("kid")
    if not isinstance(kid, str) or not kid:
        raise OAuthTokenVerificationError(
            "oauth_provider_error",
            "Google ID token missing key id (kid)",
        )

    jwk_dict = cache.get_key(kid, http_client=http_client, force_refresh=False)
    if jwk_dict is None:
        jwk_dict = cache.get_key(kid, http_client=http_client, force_refresh=True)
    if jwk_dict is None:
        raise OAuthTokenVerificationError(
            "oauth_provider_error",
            "Unable to find matching Google JWKS signing key",
        )

    try:
        signing_key = jwt.PyJWK.from_dict(jwk_dict).key
        claims = jwt.decode(
            id_token,
            signing_key,
            algorithms=["RS256"],
            audience=client_id,
            options={"require": ["sub", "iss", "aud", "exp", "iat"]},
        )
    except InvalidTokenError as exc:
        raise OAuthTokenVerificationError(
            "oauth_provider_error",
            "Google ID token verification failed",
        ) from exc

    if claims.get("iss") not in GOOGLE_ISSUERS:
        raise OAuthTokenVerificationError(
            "oauth_provider_error",
            "Invalid Google ID token issuer",
        )

    token_nonce = claims.get("nonce")
    if not isinstance(token_nonce, str) or not hmac.compare_digest(token_nonce, expected_nonce):
        raise OAuthTokenVerificationError(
            "oauth_state_invalid",
            "Google ID token nonce mismatch",
        )

    if claims.get("email_verified") is not True:
        raise OAuthUnverifiedEmailError(
            "oauth_unverified_email",
            "Google account email is not verified",
        )

    email = str(claims.get("email") or "").strip().lower()
    sub = str(claims.get("sub") or "").strip()
    if not email or not sub:
        raise OAuthUnverifiedEmailError(
            "oauth_unverified_email",
            "Google ID token missing email or subject",
        )

    return dict(claims)


def build_authorize_url(
    settings: Settings,
    *,
    provider: str,
    state: str,
    code_challenge: str,
    nonce: str | None,
    redirect_uri: str,
) -> str:
    """Build the provider OAuth authorization redirect URL with PKCE S256."""
    if provider == "google":
        params = {
            "client_id": settings.google_client_id,
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "scope": "openid email profile",
            "state": state,
            "code_challenge": code_challenge,
            "code_challenge_method": "S256",
            "nonce": nonce or "",
            "access_type": "online",
            "prompt": "select_account",
        }
        return f"{GOOGLE_AUTH_URL}?{urlencode(params)}"

    if provider == "github":
        params = {
            "client_id": settings.github_client_id,
            "redirect_uri": redirect_uri,
            "scope": "read:user user:email",
            "state": state,
            "code_challenge": code_challenge,
            "code_challenge_method": "S256",
        }
        return f"{GITHUB_AUTH_URL}?{urlencode(params)}"

    raise OAuthProviderError("unsupported_provider", f"Unsupported OAuth provider: {provider}")


def exchange_code_for_profile(
    settings: Settings,
    *,
    provider: str,
    code: str,
    code_verifier: str,
    redirect_uri: str,
    expected_nonce: str | None = None,
    jwks_cache: GoogleJwksCache | None = None,
    http_client: httpx.Client | None = None,
) -> OAuthUserProfile:
    """Exchange an authorization code with the OAuth provider and return a verified profile."""
    if provider == "google":
        return _exchange_google_code(
            settings,
            code=code,
            code_verifier=code_verifier,
            redirect_uri=redirect_uri,
            expected_nonce=expected_nonce or "",
            jwks_cache=jwks_cache,
            http_client=http_client,
        )
    if provider == "github":
        return _exchange_github_code(
            settings,
            code=code,
            code_verifier=code_verifier,
            redirect_uri=redirect_uri,
            http_client=http_client,
        )
    raise OAuthProviderError("unsupported_provider", f"Unsupported OAuth provider: {provider}")


def _exchange_google_code(
    settings: Settings,
    *,
    code: str,
    code_verifier: str,
    redirect_uri: str,
    expected_nonce: str,
    jwks_cache: GoogleJwksCache | None = None,
    http_client: httpx.Client | None = None,
) -> OAuthUserProfile:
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
                f"Google token exchange failed ({resp.status_code})",
            )
        token_payload = resp.json()
        id_token = token_payload.get("id_token") if isinstance(token_payload, dict) else None
        if not isinstance(id_token, str) or not id_token:
            raise OAuthProviderError(
                "oauth_provider_error", "Google token response missing id_token"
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
            f"Google token exchange network error: {exc.__class__.__name__}",
        ) from exc
    finally:
        if owns_client:
            client.close()

    email = str(claims["email"]).strip().lower()
    display_name = str(claims.get("name") or "").strip() or email.split("@")[0]
    return OAuthUserProfile(
        provider="google",
        provider_user_id=str(claims["sub"]),
        email=email,
        email_verified=True,
        display_name=display_name,
    )


def _exchange_github_code(
    settings: Settings,
    *,
    code: str,
    code_verifier: str,
    redirect_uri: str,
    http_client: httpx.Client | None = None,
) -> OAuthUserProfile:
    client = http_client or httpx.Client(timeout=10.0)
    owns_client = http_client is None
    try:
        token_resp = client.post(
            GITHUB_TOKEN_URL,
            data={
                "client_id": settings.github_client_id,
                "client_secret": settings.github_client_secret,
                "code": code,
                "code_verifier": code_verifier,
                "redirect_uri": redirect_uri,
            },
            headers={"Accept": "application/json"},
        )
        if token_resp.status_code != 200:
            raise OAuthProviderError(
                "oauth_provider_error",
                f"GitHub token exchange failed ({token_resp.status_code})",
            )
        token_payload = token_resp.json()
        access_token = (
            token_payload.get("access_token") if isinstance(token_payload, dict) else None
        )
        if not isinstance(access_token, str) or not access_token:
            raise OAuthProviderError(
                "oauth_provider_error", "GitHub token response missing access_token"
            )

        gh_headers = {
            "Authorization": f"Bearer {access_token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        }
        user_resp = client.get(GITHUB_USER_URL, headers=gh_headers)
        if user_resp.status_code != 200:
            raise OAuthProviderError(
                "oauth_provider_error",
                f"GitHub user fetch failed ({user_resp.status_code})",
            )
        user_data = user_resp.json()
        provider_user_id = str(user_data.get("id") or "").strip()
        if not provider_user_id:
            raise OAuthProviderError("oauth_provider_error", "GitHub user profile missing id")

        emails_resp = client.get(GITHUB_EMAILS_URL, headers=gh_headers)
        if emails_resp.status_code != 200:
            raise OAuthProviderError(
                "oauth_provider_error",
                f"GitHub emails fetch failed ({emails_resp.status_code})",
            )
        emails_data = emails_resp.json()
        if not isinstance(emails_data, list):
            raise OAuthProviderError("oauth_provider_error", "Malformed GitHub emails payload")

        primary_email = select_github_primary_email(emails_data)
        display_name = (
            str(user_data.get("name") or "").strip()
            or str(user_data.get("login") or "").strip()
            or primary_email.split("@")[0]
        )
    except httpx.HTTPError as exc:
        raise OAuthProviderError(
            "oauth_provider_error",
            f"GitHub OAuth network error: {exc.__class__.__name__}",
        ) from exc
    finally:
        if owns_client:
            client.close()

    return OAuthUserProfile(
        provider="github",
        provider_user_id=provider_user_id,
        email=primary_email,
        email_verified=True,
        display_name=display_name,
    )
