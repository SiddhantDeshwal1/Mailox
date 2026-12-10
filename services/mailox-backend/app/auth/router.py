"""FastAPI authentication router for password, OTP signup, refresh, OAuth, and identities."""

from __future__ import annotations

import contextlib
import logging
import re
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import quote, urlencode

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response, status
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator

from app.auth import email as email_service
from app.auth import oauth, repository
from app.config import Settings, get_settings, is_placeholder_secret
from app.db import get_db_conn
from app.security import (
    InvalidAccessTokenError,
    constant_time_equals,
    create_access_token,
    decode_access_token,
    generate_browser_binding_token,
    generate_exchange_code,
    generate_login_challenge_token,
    generate_oauth_nonce,
    generate_oauth_state,
    generate_otp_code,
    generate_pkce_pair,
    generate_refresh_token,
    hash_login_otp,
    hash_password,
    hash_signup_otp,
    hash_token,
    password_needs_rehash,
    verify_dummy_password,
    verify_password,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_OTP_RE = re.compile(r"^\d{6}$")


def _normalize_email(value: str) -> str:
    cleaned = value.strip().lower()
    if len(cleaned) > 320 or not _EMAIL_RE.match(cleaned):
        raise ValueError("Invalid email address format")
    return cleaned


def _validate_password_policy(password: str) -> str:
    if len(password) < 8:
        raise ValueError("Password must be at least 8 characters long")
    if len(password) > 128:
        raise ValueError("Password must not exceed 128 characters")
    return password


def _validate_otp_code(value: str) -> str:
    cleaned = value.strip()
    if not _OTP_RE.match(cleaned):
        raise ValueError("Verification code must be a 6-digit numeric string")
    return cleaned


class LoginRequest(BaseModel):
    """Credentials payload for password sign-in."""

    model_config = ConfigDict(extra="forbid")

    email: str
    password: str = Field(min_length=1, max_length=128)

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str) -> str:
        return _normalize_email(value)


class SignupStartRequest(BaseModel):
    """Payload to initiate email OTP verification for account registration."""

    model_config = ConfigDict(extra="forbid")

    email: str
    password: str | None = None
    name: str | None = Field(default=None, max_length=120)

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str) -> str:
        return _normalize_email(value)

    @field_validator("password")
    @classmethod
    def validate_password(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return _validate_password_policy(value)


class SignupResendRequest(BaseModel):
    """Payload to resend a pending signup OTP code."""

    model_config = ConfigDict(extra="forbid")

    email: str

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str) -> str:
        return _normalize_email(value)


class SignupVerifyRequest(BaseModel):
    """Payload to verify a 6-digit signup OTP and provision the user workspace."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    email: str
    otp: str = Field(validation_alias=AliasChoices("otp", "code"))
    password: str | None = None
    name: str | None = Field(default=None, max_length=120)

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str) -> str:
        return _normalize_email(value)

    @field_validator("otp")
    @classmethod
    def validate_otp(cls, value: str) -> str:
        return _validate_otp_code(value)

    @field_validator("password")
    @classmethod
    def validate_password(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return _validate_password_policy(value)


class LoginResendRequest(BaseModel):
    """Payload to resend a pending login 2FA OTP code."""

    model_config = ConfigDict(extra="forbid")

    challenge_token: str = Field(min_length=16, max_length=256)


class LoginVerifyRequest(BaseModel):
    """Payload to verify a 6-digit login 2FA OTP and establish a session."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    challenge_token: str = Field(min_length=16, max_length=256)
    otp: str = Field(validation_alias=AliasChoices("otp", "code"))

    @field_validator("otp")
    @classmethod
    def validate_otp(cls, value: str) -> str:
        return _validate_otp_code(value)


class OAuthExchangeRequest(BaseModel):
    """Single-use exchange code payload returned after OAuth redirect."""

    model_config = ConfigDict(extra="ignore")

    code: str = Field(min_length=16, max_length=256)
    provider: str | None = None
    intent: str | None = None


def get_app_settings(request: Request) -> Settings:
    """Resolve runtime Settings from app state or cached environment settings."""
    app_settings = getattr(request.app.state, "settings", None)
    return app_settings if isinstance(app_settings, Settings) else get_settings()


def _error_response(
    status_code: int,
    code: str,
    message: str,
    *,
    headers: dict[str, str] | None = None,
) -> HTTPException:
    return HTTPException(
        status_code=status_code,
        detail={"code": code, "message": message},
        headers=headers,
    )


def _get_client_ip(request: Request, settings: Settings) -> str:
    if settings.trust_proxy_headers:
        forwarded_for = request.headers.get("x-forwarded-for", "")
        if forwarded_for:
            first_ip = forwarded_for.split(",")[0].strip()
            if first_ip:
                return first_ip
        real_ip = request.headers.get("x-real-ip", "").strip()
        if real_ip:
            return real_ip
    if request.client and request.client.host:
        return request.client.host
    return "0.0.0.0"


def _parse_workspace_headers(
    x_workspace_id: str | None = Header(default=None, alias="X-Workspace-Id"),
    x_org_id: str | None = Header(default=None, alias="X-Org-Id"),
) -> tuple[str | None, str | None]:
    for header_name, raw_val in (("X-Workspace-Id", x_workspace_id), ("X-Org-Id", x_org_id)):
        if raw_val is not None and raw_val.strip():
            try:
                uuid.UUID(raw_val.strip())
            except ValueError as exc:
                raise _error_response(
                    status.HTTP_400_BAD_REQUEST,
                    "INVALID_TENANT_HEADER",
                    f"{header_name} must be a valid UUID",
                ) from exc
    return (
        x_workspace_id.strip() if x_workspace_id and x_workspace_id.strip() else None,
        x_org_id.strip() if x_org_id and x_org_id.strip() else None,
    )


def get_current_token_claims(
    authorization: str | None = Header(default=None),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Authenticate Bearer JWT access token from the Authorization header."""
    if not authorization:
        raise _error_response(
            status.HTTP_401_UNAUTHORIZED,
            "UNAUTHORIZED",
            "Missing Authorization header",
        )
    parts = authorization.split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1].strip():
        raise _error_response(
            status.HTTP_401_UNAUTHORIZED,
            "UNAUTHORIZED",
            "Invalid Authorization header format",
        )
    try:
        return decode_access_token(
            parts[1].strip(),
            secret=settings.jwt_secret,
            issuer=settings.jwt_issuer,
            audience=settings.jwt_audience,
        )
    except InvalidAccessTokenError as exc:
        raise _error_response(
            status.HTTP_401_UNAUTHORIZED,
            "UNAUTHORIZED",
            str(exc),
        ) from exc


def _set_refresh_cookie(response: Response, raw_token: str, settings: Settings) -> None:
    response.set_cookie(
        key=settings.refresh_cookie_name,
        value=raw_token,
        max_age=settings.refresh_token_ttl_days * 86400,
        path=settings.cookie_path,
        domain=settings.cookie_domain,
        secure=settings.cookie_secure,
        httponly=True,
        samesite="lax",
    )


def _clear_refresh_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        key=settings.refresh_cookie_name,
        path=settings.cookie_path,
        domain=settings.cookie_domain,
        secure=settings.cookie_secure,
        httponly=True,
        samesite="lax",
    )


def _set_oauth_state_cookie(response: Response, token: str, settings: Settings) -> None:
    response.set_cookie(
        key=settings.oauth_state_cookie_name,
        value=token,
        max_age=settings.oauth_state_ttl_seconds,
        path=settings.cookie_path,
        domain=settings.cookie_domain,
        secure=settings.cookie_secure,
        httponly=True,
        samesite="lax",
    )


def _clear_oauth_state_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        key=settings.oauth_state_cookie_name,
        path=settings.cookie_path,
        domain=settings.cookie_domain,
        secure=settings.cookie_secure,
        httponly=True,
        samesite="lax",
    )


def _build_session_payload(
    context: dict[str, Any],
    access_token: str,
    settings: Settings,
) -> dict[str, Any]:
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "expires_in": settings.access_token_ttl_seconds,
        "user": {
            "id": context["user_id"],
            "email": context["email"],
            "name": context.get("display_name") or context["email"].split("@")[0],
            "role": context["role"],
        },
        "org": {
            "id": context["org_id"],
            "name": context["org_name"],
            "slug": context["org_slug"],
        },
        "workspace": {
            "id": context["workspace_id"],
            "name": context["workspace_name"],
            "slug": context["workspace_slug"],
        },
        "role": context["role"],
    }


def _issue_session_tokens(
    conn: Any,
    response: Response,
    request: Request,
    context: dict[str, Any],
    settings: Settings,
) -> dict[str, Any]:
    raw_refresh = generate_refresh_token()
    refresh_expires = datetime.now(UTC) + timedelta(days=settings.refresh_token_ttl_days)
    repository.create_refresh_token(
        conn,
        user_id=context["user_id"],
        org_id=context["org_id"],
        workspace_id=context["workspace_id"],
        token_hash=hash_token(raw_refresh),
        expires_at=refresh_expires,
        user_agent=request.headers.get("user-agent"),
        ip_address=_get_client_ip(request, settings),
    )
    access_token = create_access_token(
        user_id=context["user_id"],
        email=context["email"],
        org_id=context["org_id"],
        workspace_id=context["workspace_id"],
        role=context["role"],
        secret=settings.jwt_secret,
        ttl_seconds=settings.access_token_ttl_seconds,
        issuer=settings.jwt_issuer,
        audience=settings.jwt_audience,
    )
    _set_refresh_cookie(response, raw_refresh, settings)
    return _build_session_payload(context, access_token, settings)


def _validate_provider(provider: str, settings: Settings) -> str:
    normalized = provider.strip().lower()
    if normalized not in oauth.SUPPORTED_OAUTH_PROVIDERS:
        raise _error_response(
            status.HTTP_404_NOT_FOUND,
            "UNSUPPORTED_PROVIDER",
            f"Unsupported OAuth provider: {provider}",
        )
    if normalized == "google" and not settings.google_oauth_enabled:
        raise _error_response(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "OAUTH_PROVIDER_DISABLED",
            "Google OAuth is not enabled",
        )
    if normalized == "github" and not settings.github_oauth_enabled:
        raise _error_response(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "OAUTH_PROVIDER_DISABLED",
            "GitHub OAuth is not enabled",
        )
    return normalized


def _sanitize_redirect_to(redirect_to: str | None) -> str | None:
    if not redirect_to:
        return None
    cleaned = redirect_to.strip()
    if not cleaned.startswith("/") or cleaned.startswith("//") or "\\" in cleaned:
        return None
    return cleaned


def _oauth_error_redirect(
    settings: Settings,
    error_code: str,
    *,
    path: str = "/login",
) -> RedirectResponse:
    target = f"{settings.public_web_url.rstrip('/')}{path}?{urlencode({'error': error_code})}"
    resp = RedirectResponse(url=target, status_code=status.HTTP_302_FOUND)
    _clear_oauth_state_cookie(resp, settings)
    return resp


def _try_deliver_outbox_immediately(
    conn: Any,
    settings: Settings,
    outbox_id: str | None,
) -> str | None:
    """Best-effort immediate outbox delivery; falls back durably to the outbox worker."""
    if (
        not outbox_id
        or not settings.resend_enabled
        or is_placeholder_secret(settings.resend_api_key)
    ):
        return None

    claim_owner = f"api:{uuid.uuid4().hex[:12]}"
    resend_client: email_service.ResendClient | None = None
    try:
        entry = repository.claim_outbox_entry_by_id(
            conn,
            entry_id=outbox_id,
            claim_owner=claim_owner,
            lease_seconds=settings.outbox_lease_seconds,
        )
        if entry is None:
            return None

        resend_client = email_service.ResendClient(
            api_key=settings.resend_api_key,
            base_url=settings.resend_base_url,
            timeout_seconds=5.0,
        )
        return email_service.deliver_outbox_entry(
            conn,
            entry,
            resend_client,
            settings,
            claim_owner=claim_owner,
        )
    except Exception as exc:
        logger.warning(
            "Immediate outbox delivery failed for %s; worker will retry: %s",
            outbox_id,
            exc,
        )
        return None
    finally:
        if resend_client is not None:
            with contextlib.suppress(Exception):
                resend_client.close()


def _initiate_login_otp_challenge(
    conn: Any,
    request: Request,
    user_ctx: dict[str, Any],
    settings: Settings,
    *,
    auth_method: str,
) -> dict[str, Any]:
    """Create a login 2FA OTP challenge, enqueue email, and attempt immediate delivery."""
    challenge_id = str(uuid.uuid4())
    raw_challenge_token = generate_login_challenge_token()
    otp = generate_otp_code()
    otp_hash = hash_login_otp(user_ctx["email"], challenge_id, otp, settings.effective_otp_secret)
    subject, html_body, text_body = email_service.build_login_otp_email(
        user_ctx["email"],
        otp,
        settings.otp_ttl_minutes,
        auth_method=auth_method,
    )

    try:
        result = repository.start_login_otp(
            conn,
            challenge_id=challenge_id,
            user_id=user_ctx["user_id"],
            org_id=user_ctx["org_id"],
            workspace_id=user_ctx["workspace_id"],
            email=user_ctx["email"],
            auth_method=auth_method,
            challenge_token_hash=hash_token(raw_challenge_token),
            otp_hash=otp_hash,
            ip_address=_get_client_ip(request, settings),
            user_agent=request.headers.get("user-agent"),
            ttl_minutes=settings.otp_ttl_minutes,
            max_attempts=settings.otp_max_attempts,
            cooldown_seconds=settings.otp_resend_cooldown_seconds,
            daily_email_cap=settings.otp_daily_email_cap,
            daily_ip_cap=settings.otp_daily_ip_cap,
            from_email=settings.resend_from_email,
            otp_subject=subject,
            otp_html=html_body,
            otp_text=text_body,
            outbox_max_attempts=settings.outbox_max_attempts,
        )
    except repository.RateLimitError as exc:
        headers = {"Retry-After": str(exc.retry_after)} if exc.retry_after else None
        raise _error_response(
            status.HTTP_429_TOO_MANY_REQUESTS,
            exc.code,
            exc.message,
            headers=headers,
        ) from exc

    _try_deliver_outbox_immediately(conn, settings, result.get("outbox_id"))
    return {
        "status": "otp_required",
        "challenge_token": raw_challenge_token,
        "email": user_ctx["email"],
        "auth_method": auth_method,
        "resend_cooldown_seconds": settings.otp_resend_cooldown_seconds,
        "expires_in_seconds": settings.otp_ttl_minutes * 60,
    }


@router.get("/capabilities")
def get_capabilities(
    response: Response,
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Return enabled authentication capabilities with no-store caching."""
    response.headers["Cache-Control"] = "no-store"
    return {
        "email_signup_enabled": settings.resend_enabled,
        "google_oauth_enabled": settings.google_oauth_enabled,
        "github_oauth_enabled": settings.github_oauth_enabled,
        "login_otp_required": settings.requires_login_otp,
        "gmail_connect_enabled": settings.is_gmail_connect_enabled,
        "ai_enabled": settings.is_nvidia_ai_enabled,
    }


@router.post("/login", response_model=None)
def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
    tenant: tuple[str | None, str | None] = Depends(_parse_workspace_headers),
) -> dict[str, Any] | JSONResponse:
    """Authenticate a user with email and password, enforcing Argon2id and lockout rules."""
    req_workspace_id, req_org_id = tenant
    try:
        user_ctx = repository.get_user_with_credentials_by_email(
            conn,
            payload.email,
            workspace_id=req_workspace_id,
            org_id=req_org_id,
        )
    except repository.WorkspaceForbiddenError as exc:
        raise _error_response(status.HTTP_403_FORBIDDEN, exc.code, exc.message) from exc

    if user_ctx is None:
        verify_dummy_password(payload.password)
        raise _error_response(
            status.HTTP_401_UNAUTHORIZED,
            "INVALID_CREDENTIALS",
            "Invalid email or password",
        )

    locked_until = user_ctx.get("locked_until")
    now = datetime.now(UTC)
    if locked_until is not None:
        if locked_until.tzinfo is None:
            locked_until = locked_until.replace(tzinfo=UTC)
        if locked_until > now:
            retry_after = max(1, int((locked_until - now).total_seconds()))
            raise _error_response(
                status.HTTP_429_TOO_MANY_REQUESTS,
                "ACCOUNT_LOCKED",
                "Account temporarily locked due to repeated failed sign-in attempts",
                headers={"Retry-After": str(retry_after)},
            )

    password_hash = user_ctx.get("password_hash")
    if not password_hash:
        verify_dummy_password(payload.password)
        raise _error_response(
            status.HTTP_401_UNAUTHORIZED,
            "INVALID_CREDENTIALS",
            "Invalid email or password",
        )

    if not verify_password(payload.password, password_hash):
        lock_state = repository.record_failed_login(
            conn,
            user_ctx["user_id"],
            max_attempts=settings.login_max_attempts,
            lockout_minutes=settings.login_lockout_minutes,
        )
        new_locked_until = lock_state.get("locked_until")
        if new_locked_until is not None:
            raise _error_response(
                status.HTTP_429_TOO_MANY_REQUESTS,
                "ACCOUNT_LOCKED",
                "Account temporarily locked due to repeated failed sign-in attempts",
                headers={"Retry-After": str(settings.login_lockout_minutes * 60)},
            )
        raise _error_response(
            status.HTTP_401_UNAUTHORIZED,
            "INVALID_CREDENTIALS",
            "Invalid email or password",
        )

    if not user_ctx.get("is_active", False):
        raise _error_response(
            status.HTTP_403_FORBIDDEN,
            "ACCOUNT_DISABLED",
            "This account has been disabled",
        )

    repository.reset_login_failures(conn, user_ctx["user_id"])
    if password_needs_rehash(password_hash):
        repository.upgrade_password_hash(conn, user_ctx["user_id"], hash_password(payload.password))

    if settings.requires_login_otp:
        return JSONResponse(
            status_code=status.HTTP_202_ACCEPTED,
            content=_initiate_login_otp_challenge(
                conn,
                request,
                user_ctx,
                settings,
                auth_method="password",
            ),
        )

    return _issue_session_tokens(conn, response, request, user_ctx, settings)


@router.post("/login/resend", status_code=status.HTTP_202_ACCEPTED)
def login_resend(
    payload: LoginResendRequest,
    request: Request,
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Resend a pending login 2FA OTP code enforcing cooldown and daily rate limits."""
    if not settings.resend_enabled:
        raise _error_response(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "LOGIN_OTP_UNAVAILABLE",
            "Email verification delivery is currently unavailable",
        )

    otp = generate_otp_code()
    try:
        result = repository.resend_login_otp(
            conn,
            challenge_token_hash=hash_token(payload.challenge_token),
            new_otp=otp,
            otp_secret=settings.effective_otp_secret,
            ip_address=_get_client_ip(request, settings),
            ttl_minutes=settings.otp_ttl_minutes,
            cooldown_seconds=settings.otp_resend_cooldown_seconds,
            daily_email_cap=settings.otp_daily_email_cap,
            daily_ip_cap=settings.otp_daily_ip_cap,
            from_email=settings.resend_from_email,
            otp_email_builder=lambda em, code, method: email_service.build_login_otp_email(
                em, code, settings.otp_ttl_minutes, auth_method=method
            ),
            outbox_max_attempts=settings.outbox_max_attempts,
        )
    except repository.OtpInvalidOrExpiredError as exc:
        raise _error_response(status.HTTP_400_BAD_REQUEST, exc.code, exc.message) from exc
    except repository.RateLimitError as exc:
        headers = {"Retry-After": str(exc.retry_after)} if exc.retry_after else None
        raise _error_response(
            status.HTTP_429_TOO_MANY_REQUESTS,
            exc.code,
            exc.message,
            headers=headers,
        ) from exc

    _try_deliver_outbox_immediately(conn, settings, result.get("outbox_id"))
    return {
        "status": "verification_sent",
        "resend_cooldown_seconds": settings.otp_resend_cooldown_seconds,
        "expires_in_seconds": settings.otp_ttl_minutes * 60,
    }


@router.post("/login/verify")
def login_verify(
    payload: LoginVerifyRequest,
    request: Request,
    response: Response,
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Verify a 6-digit login 2FA OTP, issue session tokens, and deliver deferred welcome."""
    try:
        user_ctx = repository.verify_login_otp(
            conn,
            challenge_token_hash=hash_token(payload.challenge_token),
            otp=payload.otp,
            otp_secret=settings.effective_otp_secret,
            welcome_from_email=settings.resend_welcome_from_email,
            welcome_subject_builder=email_service.build_welcome_subject,
            welcome_body_builder=lambda em, dn: email_service.build_welcome_body(
                em, dn, settings.public_web_url
            ),
            outbox_max_attempts=settings.outbox_max_attempts,
        )
    except repository.OtpMaxAttemptsError as exc:
        raise _error_response(status.HTTP_429_TOO_MANY_REQUESTS, exc.code, exc.message) from exc
    except (repository.OtpInvalidOrExpiredError, repository.OtpInvalidError) as exc:
        raise _error_response(status.HTTP_400_BAD_REQUEST, exc.code, exc.message) from exc
    except repository.WorkspaceForbiddenError as exc:
        raise _error_response(status.HTTP_403_FORBIDDEN, exc.code, exc.message) from exc

    if not user_ctx.get("is_active", False):
        raise _error_response(
            status.HTTP_403_FORBIDDEN,
            "ACCOUNT_DISABLED",
            "This account has been disabled",
        )

    session_payload = _issue_session_tokens(conn, response, request, user_ctx, settings)
    auth_method = user_ctx.get("auth_method")
    if auth_method:
        session_payload["auth_method"] = auth_method
        if auth_method in oauth.SUPPORTED_OAUTH_PROVIDERS:
            session_payload["provider"] = auth_method
    _try_deliver_outbox_immediately(conn, settings, user_ctx.get("welcome_outbox_id"))
    return session_payload


@router.post("/refresh")
def refresh_session(
    request: Request,
    response: Response,
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
    tenant: tuple[str | None, str | None] = Depends(_parse_workspace_headers),
) -> dict[str, Any]:
    """Rotate the refresh token family cookie and issue a fresh JWT access token."""
    raw_refresh = request.cookies.get(settings.refresh_cookie_name)
    if not raw_refresh:
        raise _error_response(
            status.HTTP_401_UNAUTHORIZED,
            "REFRESH_TOKEN_MISSING",
            "Refresh cookie is missing",
        )

    token_row = repository.get_refresh_token_by_hash(conn, hash_token(raw_refresh))
    if token_row is None:
        _clear_refresh_cookie(response, settings)
        raise _error_response(
            status.HTTP_401_UNAUTHORIZED,
            "INVALID_REFRESH_TOKEN",
            "Refresh token is invalid",
        )

    if token_row.get("revoked_at") is not None:
        with conn.transaction():
            repository.revoke_refresh_family(
                conn,
                token_row["family_id"],
                reason="replay_detected",
            )
        _clear_refresh_cookie(response, settings)
        raise _error_response(
            status.HTTP_401_UNAUTHORIZED,
            "REFRESH_TOKEN_REUSED",
            "Refresh token reuse detected; session family revoked",
        )

    expires_at = token_row["expires_at"]
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=UTC)
    if expires_at <= datetime.now(UTC):
        _clear_refresh_cookie(response, settings)
        raise _error_response(
            status.HTTP_401_UNAUTHORIZED,
            "REFRESH_TOKEN_EXPIRED",
            "Refresh token has expired",
        )

    req_workspace_id, req_org_id = tenant
    effective_workspace_id = req_workspace_id or token_row["workspace_id"]
    effective_org_id = req_org_id or token_row["org_id"]

    try:
        user_ctx = repository.get_user_with_workspace_by_id(
            conn,
            token_row["user_id"],
            workspace_id=effective_workspace_id,
            org_id=effective_org_id,
        )
    except repository.WorkspaceForbiddenError as exc:
        raise _error_response(status.HTTP_403_FORBIDDEN, exc.code, exc.message) from exc

    if user_ctx is None or not user_ctx.get("is_active", False):
        with conn.transaction():
            repository.revoke_refresh_family(
                conn,
                token_row["family_id"],
                reason="account_disabled",
            )
        _clear_refresh_cookie(response, settings)
        raise _error_response(
            status.HTTP_403_FORBIDDEN,
            "ACCOUNT_DISABLED",
            "This account is disabled or unavailable",
        )

    new_raw_refresh = generate_refresh_token()
    new_expires_at = datetime.now(UTC) + timedelta(days=settings.refresh_token_ttl_days)
    rotated = repository.rotate_refresh_token(
        conn,
        old_token_id=token_row["id"],
        family_id=token_row["family_id"],
        user_id=user_ctx["user_id"],
        org_id=user_ctx["org_id"],
        workspace_id=user_ctx["workspace_id"],
        new_token_hash=hash_token(new_raw_refresh),
        expires_at=new_expires_at,
        user_agent=request.headers.get("user-agent"),
        ip_address=_get_client_ip(request, settings),
    )
    if rotated is None:
        _clear_refresh_cookie(response, settings)
        raise _error_response(
            status.HTTP_401_UNAUTHORIZED,
            "REFRESH_TOKEN_REUSED",
            "Refresh token reuse detected; session family revoked",
        )

    access_token = create_access_token(
        user_id=user_ctx["user_id"],
        email=user_ctx["email"],
        org_id=user_ctx["org_id"],
        workspace_id=user_ctx["workspace_id"],
        role=user_ctx["role"],
        secret=settings.jwt_secret,
        ttl_seconds=settings.access_token_ttl_seconds,
        issuer=settings.jwt_issuer,
        audience=settings.jwt_audience,
    )
    _set_refresh_cookie(response, new_raw_refresh, settings)
    return _build_session_payload(user_ctx, access_token, settings)


@router.post("/logout")
def logout(
    request: Request,
    response: Response,
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, str]:
    """Revoke the active refresh token family and clear the refresh cookie."""
    raw_refresh = request.cookies.get(settings.refresh_cookie_name)
    if raw_refresh:
        repository.revoke_refresh_family_by_token_hash(
            conn,
            hash_token(raw_refresh),
            reason="logout",
        )
    _clear_refresh_cookie(response, settings)
    return {"status": "logged_out"}


@router.get("/me")
def get_me(
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    tenant: tuple[str | None, str | None] = Depends(_parse_workspace_headers),
) -> dict[str, Any]:
    """Return the authenticated user's profile and active workspace/organization."""
    req_workspace_id, req_org_id = tenant
    effective_workspace_id = req_workspace_id or claims.get("workspace_id")
    effective_org_id = req_org_id or claims.get("org_id")
    try:
        user_ctx = repository.get_user_with_workspace_by_id(
            conn,
            claims["sub"],
            workspace_id=effective_workspace_id,
            org_id=effective_org_id,
        )
    except repository.WorkspaceForbiddenError as exc:
        raise _error_response(status.HTTP_403_FORBIDDEN, exc.code, exc.message) from exc

    if user_ctx is None or not user_ctx.get("is_active", False):
        raise _error_response(
            status.HTTP_403_FORBIDDEN,
            "ACCOUNT_DISABLED",
            "This account is disabled or unavailable",
        )

    return {
        "user": {
            "id": user_ctx["user_id"],
            "email": user_ctx["email"],
            "name": user_ctx.get("display_name") or user_ctx["email"].split("@")[0],
            "role": user_ctx["role"],
        },
        "org": {
            "id": user_ctx["org_id"],
            "name": user_ctx["org_name"],
            "slug": user_ctx["org_slug"],
        },
        "workspace": {
            "id": user_ctx["workspace_id"],
            "name": user_ctx["workspace_name"],
            "slug": user_ctx["workspace_slug"],
        },
        "role": user_ctx["role"],
    }


@router.post("/signup/start", status_code=status.HTTP_202_ACCEPTED)
def signup_start(
    payload: SignupStartRequest,
    request: Request,
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Initiate enumeration-safe email OTP verification under a per-email advisory lock."""
    if not settings.resend_enabled:
        raise _error_response(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "SIGNUP_DISABLED",
            "Email registration is currently unavailable",
        )
    otp = generate_otp_code()
    otp_hash = hash_signup_otp(payload.email, otp, settings.effective_otp_secret)
    pending_password_hash = hash_password(payload.password) if payload.password else None
    subject, html_body, text_body = email_service.build_signup_otp_email(
        payload.email,
        otp,
        settings.otp_ttl_minutes,
    )

    try:
        result = repository.start_signup_otp(
            conn,
            email=payload.email,
            otp_hash=otp_hash,
            display_name=payload.name.strip() if payload.name else None,
            password_hash=pending_password_hash,
            ip_address=_get_client_ip(request, settings),
            ttl_minutes=settings.otp_ttl_minutes,
            max_attempts=settings.otp_max_attempts,
            cooldown_seconds=settings.otp_resend_cooldown_seconds,
            daily_email_cap=settings.otp_daily_email_cap,
            daily_ip_cap=settings.otp_daily_ip_cap,
            from_email=settings.resend_from_email,
            otp_subject=subject,
            otp_html=html_body,
            otp_text=text_body,
            outbox_max_attempts=settings.outbox_max_attempts,
        )
    except repository.RateLimitError as exc:
        headers = {"Retry-After": str(exc.retry_after)} if exc.retry_after else None
        raise _error_response(
            status.HTTP_429_TOO_MANY_REQUESTS,
            exc.code,
            exc.message,
            headers=headers,
        ) from exc

    _try_deliver_outbox_immediately(conn, settings, result.get("outbox_id"))
    return {
        "status": "verification_sent",
        "resend_cooldown_seconds": settings.otp_resend_cooldown_seconds,
        "expires_in_seconds": settings.otp_ttl_minutes * 60,
    }


@router.post("/signup/resend", status_code=status.HTTP_202_ACCEPTED)
def signup_resend(
    payload: SignupResendRequest,
    request: Request,
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Enumeration-safe OTP resend enforcing cooldown and daily email/IP caps."""
    if not settings.resend_enabled:
        raise _error_response(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "SIGNUP_DISABLED",
            "Email registration is currently unavailable",
        )
    otp = generate_otp_code()
    otp_hash = hash_signup_otp(payload.email, otp, settings.effective_otp_secret)
    subject, html_body, text_body = email_service.build_signup_otp_email(
        payload.email,
        otp,
        settings.otp_ttl_minutes,
    )

    try:
        result = repository.resend_signup_otp(
            conn,
            email=payload.email,
            new_otp_hash=otp_hash,
            ip_address=_get_client_ip(request, settings),
            ttl_minutes=settings.otp_ttl_minutes,
            cooldown_seconds=settings.otp_resend_cooldown_seconds,
            daily_email_cap=settings.otp_daily_email_cap,
            daily_ip_cap=settings.otp_daily_ip_cap,
            from_email=settings.resend_from_email,
            otp_subject=subject,
            otp_html=html_body,
            otp_text=text_body,
            outbox_max_attempts=settings.outbox_max_attempts,
        )
    except repository.RateLimitError as exc:
        headers = {"Retry-After": str(exc.retry_after)} if exc.retry_after else None
        raise _error_response(
            status.HTTP_429_TOO_MANY_REQUESTS,
            exc.code,
            exc.message,
            headers=headers,
        ) from exc

    _try_deliver_outbox_immediately(conn, settings, result.get("outbox_id"))
    return {
        "status": "verification_sent",
        "resend_cooldown_seconds": settings.otp_resend_cooldown_seconds,
        "expires_in_seconds": settings.otp_ttl_minutes * 60,
    }


@router.post("/signup/verify", status_code=status.HTTP_201_CREATED)
def signup_verify(
    payload: SignupVerifyRequest,
    request: Request,
    response: Response,
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Verify 6-digit OTP and atomically provision user, org, Personal workspace, and outbox."""
    password_hash = hash_password(payload.password) if payload.password else None

    try:
        created_ctx = repository.verify_signup_otp_and_create_account(
            conn,
            email=payload.email,
            otp=payload.otp,
            otp_secret=settings.effective_otp_secret,
            password_hash=password_hash,
            display_name=payload.name.strip() if payload.name else None,
            welcome_from_email=settings.resend_welcome_from_email,
            welcome_subject_builder=email_service.build_welcome_subject,
            welcome_body_builder=lambda em, dn: email_service.build_welcome_body(
                em, dn, settings.public_web_url
            ),
            outbox_max_attempts=settings.outbox_max_attempts,
        )
    except repository.OtpMaxAttemptsError as exc:
        raise _error_response(status.HTTP_429_TOO_MANY_REQUESTS, exc.code, exc.message) from exc
    except (repository.OtpInvalidOrExpiredError, repository.OtpInvalidError) as exc:
        raise _error_response(status.HTTP_400_BAD_REQUEST, exc.code, exc.message) from exc
    except repository.PasswordRequiredError as exc:
        raise _error_response(status.HTTP_422_UNPROCESSABLE_ENTITY, exc.code, exc.message) from exc
    except repository.EmailAlreadyRegisteredError as exc:
        raise _error_response(status.HTTP_409_CONFLICT, exc.code, exc.message) from exc

    session_payload = _issue_session_tokens(conn, response, request, created_ctx, settings)
    _try_deliver_outbox_immediately(conn, settings, created_ctx.get("welcome_outbox_id"))
    return session_payload


def _start_oauth_flow(
    *,
    conn: Any,
    settings: Settings,
    provider: str,
    intent: str,
    user_id: str | None,
    redirect_to: str | None,
) -> tuple[str, str]:
    raw_state = generate_oauth_state()
    browser_binding_token = generate_browser_binding_token()
    code_verifier, code_challenge = generate_pkce_pair()
    nonce = generate_oauth_nonce() if provider == "google" else None
    safe_redirect = _sanitize_redirect_to(redirect_to)

    repository.create_oauth_state(
        conn,
        state_hash=hash_token(raw_state),
        provider=provider,
        intent=intent,
        user_id=user_id,
        code_verifier=code_verifier,
        nonce=nonce,
        browser_binding_hash=hash_token(browser_binding_token),
        redirect_to=safe_redirect,
        ttl_seconds=settings.oauth_state_ttl_seconds,
    )
    authorize_url = oauth.build_authorize_url(
        settings,
        provider=provider,
        state=raw_state,
        code_challenge=code_challenge,
        nonce=nonce,
        redirect_uri=settings.get_oauth_redirect_uri(provider, intent=intent),
    )
    return authorize_url, browser_binding_token


@router.get("/oauth/{provider}/start")
def oauth_start(
    provider: str,
    redirect_to: str | None = None,
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> RedirectResponse:
    """Start an OAuth sign-in flow with PKCE S256 and browser binding cookie."""
    validated_provider = _validate_provider(provider, settings)
    authorize_url, browser_binding_token = _start_oauth_flow(
        conn=conn,
        settings=settings,
        provider=validated_provider,
        intent="authenticate",
        user_id=None,
        redirect_to=redirect_to,
    )
    resp = RedirectResponse(url=authorize_url, status_code=status.HTTP_302_FOUND)
    _set_oauth_state_cookie(resp, browser_binding_token, settings)
    return resp


@router.get("/oauth/{provider}/callback")
def oauth_callback(
    provider: str,
    request: Request,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> RedirectResponse:
    """Handle OAuth callback; aborts cleanly on email_collision without auto-merging accounts."""
    normalized_provider = provider.strip().lower()
    if normalized_provider not in oauth.SUPPORTED_OAUTH_PROVIDERS:
        return _oauth_error_redirect(settings, "unsupported_provider")
    if (normalized_provider == "google" and not settings.google_oauth_enabled) or (
        normalized_provider == "github" and not settings.github_oauth_enabled
    ):
        return _oauth_error_redirect(settings, "oauth_provider_disabled")

    if error:
        return _oauth_error_redirect(settings, "oauth_provider_error")

    if not code or not state:
        return _oauth_error_redirect(settings, "oauth_state_invalid")

    cookie_binding = request.cookies.get(settings.oauth_state_cookie_name)
    if not cookie_binding:
        return _oauth_error_redirect(settings, "oauth_state_invalid")

    state_row = repository.consume_oauth_state(
        conn,
        state_hash=hash_token(state),
        provider=normalized_provider,
        intent="authenticate",
    )
    if state_row is None:
        return _oauth_error_redirect(settings, "oauth_state_invalid")

    if not constant_time_equals(hash_token(cookie_binding), state_row["browser_binding_hash"]):
        return _oauth_error_redirect(settings, "oauth_state_invalid")

    try:
        profile = oauth.exchange_code_for_profile(
            settings,
            provider=normalized_provider,
            code=code,
            code_verifier=state_row["code_verifier"],
            redirect_uri=settings.get_oauth_redirect_uri(
                normalized_provider, intent="authenticate"
            ),
            expected_nonce=state_row.get("nonce"),
        )
    except oauth.OAuthError as exc:
        logger.warning("OAuth callback exchange error (%s): %s", normalized_provider, exc.code)
        return _oauth_error_redirect(settings, exc.code)

    identity = repository.get_oauth_identity(
        conn,
        provider=normalized_provider,
        provider_user_id=profile.provider_user_id,
    )
    if identity is not None:
        user_ctx = repository.get_user_with_workspace_by_id(conn, identity["user_id"])
        if user_ctx is None or not user_ctx.get("is_active", False):
            return _oauth_error_redirect(settings, "account_disabled")
    else:
        existing_user = repository.get_user_by_email(conn, profile.email)
        if existing_user is not None:
            # Explicit security invariant: never auto-merge OAuth onto an existing email account.
            return _oauth_error_redirect(settings, "email_collision")

        welcome_subject = email_service.build_welcome_subject(profile.display_name)
        welcome_html, welcome_text = email_service.build_welcome_body(
            profile.email,
            profile.display_name,
            settings.public_web_url,
        )
        user_ctx = repository.create_user_with_oauth_identity(
            conn,
            email=profile.email,
            display_name=profile.display_name,
            provider=normalized_provider,
            provider_user_id=profile.provider_user_id,
            provider_email=profile.email,
            email_verified=profile.email_verified,
            welcome_from_email=settings.resend_welcome_from_email,
            welcome_subject=welcome_subject,
            welcome_html=welcome_html,
            welcome_text=welcome_text,
            outbox_max_attempts=settings.outbox_max_attempts,
            mark_welcome_sent=not settings.requires_login_otp,
            enqueue_welcome=not settings.requires_login_otp,
        )

    raw_exchange_code = generate_exchange_code()
    repository.create_exchange_code(
        conn,
        code_hash=hash_token(raw_exchange_code),
        user_id=user_ctx["user_id"],
        org_id=user_ctx["org_id"],
        workspace_id=user_ctx["workspace_id"],
        provider=normalized_provider,
        ttl_seconds=settings.exchange_code_ttl_seconds,
    )
    _try_deliver_outbox_immediately(conn, settings, user_ctx.get("welcome_outbox_id"))

    callback_params = {
        "code": raw_exchange_code,
        "provider": normalized_provider,
        "intent": "authenticate",
    }
    if state_row.get("redirect_to"):
        callback_params["next"] = state_row["redirect_to"]
    redirect_target = (
        f"{settings.public_web_url.rstrip('/')}/auth/callback?{urlencode(callback_params)}"
    )
    resp = RedirectResponse(url=redirect_target, status_code=status.HTTP_302_FOUND)
    _clear_oauth_state_cookie(resp, settings)
    return resp


@router.post("/oauth/{provider}/link/start")
def oauth_link_start_post(
    provider: str,
    redirect_to: str | None = None,
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> JSONResponse:
    """Start an authenticated OAuth identity-link flow returning the provider authorize URL."""
    validated_provider = _validate_provider(provider, settings)
    authorize_url, browser_binding_token = _start_oauth_flow(
        conn=conn,
        settings=settings,
        provider=validated_provider,
        intent="link",
        user_id=claims["sub"],
        redirect_to=redirect_to,
    )
    resp = JSONResponse(
        content={"authorization_url": authorize_url, "provider": validated_provider},
        status_code=status.HTTP_200_OK,
    )
    _set_oauth_state_cookie(resp, browser_binding_token, settings)
    return resp


@router.get("/oauth/{provider}/link/start")
def oauth_link_start_get(
    provider: str,
    redirect_to: str | None = None,
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> RedirectResponse:
    """Start an authenticated OAuth identity-link flow via HTTP 302 redirect."""
    validated_provider = _validate_provider(provider, settings)
    authorize_url, browser_binding_token = _start_oauth_flow(
        conn=conn,
        settings=settings,
        provider=validated_provider,
        intent="link",
        user_id=claims["sub"],
        redirect_to=redirect_to,
    )
    resp = RedirectResponse(url=authorize_url, status_code=status.HTTP_302_FOUND)
    _set_oauth_state_cookie(resp, browser_binding_token, settings)
    return resp


@router.get("/oauth/{provider}/link/callback")
def oauth_link_callback(
    provider: str,
    request: Request,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> RedirectResponse:
    """Complete OAuth identity linking for an authenticated Mailox user."""
    normalized_provider = provider.strip().lower()
    if normalized_provider not in oauth.SUPPORTED_OAUTH_PROVIDERS:
        return _oauth_error_redirect(settings, "unsupported_provider", path="/settings")
    if (normalized_provider == "google" and not settings.google_oauth_enabled) or (
        normalized_provider == "github" and not settings.github_oauth_enabled
    ):
        return _oauth_error_redirect(settings, "oauth_provider_disabled", path="/settings")

    if error:
        return _oauth_error_redirect(settings, "oauth_provider_error", path="/settings")
    if not code or not state:
        return _oauth_error_redirect(settings, "oauth_state_invalid", path="/settings")

    cookie_binding = request.cookies.get(settings.oauth_state_cookie_name)
    if not cookie_binding:
        return _oauth_error_redirect(settings, "oauth_state_invalid", path="/settings")

    state_row = repository.consume_oauth_state(
        conn,
        state_hash=hash_token(state),
        provider=normalized_provider,
        intent="link",
    )
    if state_row is None or not state_row.get("user_id"):
        return _oauth_error_redirect(settings, "oauth_state_invalid", path="/settings")

    if not constant_time_equals(hash_token(cookie_binding), state_row["browser_binding_hash"]):
        return _oauth_error_redirect(settings, "oauth_state_invalid", path="/settings")

    try:
        profile = oauth.exchange_code_for_profile(
            settings,
            provider=normalized_provider,
            code=code,
            code_verifier=state_row["code_verifier"],
            redirect_uri=settings.get_oauth_redirect_uri(normalized_provider, intent="link"),
            expected_nonce=state_row.get("nonce"),
        )
    except oauth.OAuthError as exc:
        return _oauth_error_redirect(settings, exc.code, path="/settings")

    try:
        repository.link_oauth_identity(
            conn,
            user_id=state_row["user_id"],
            provider=normalized_provider,
            provider_user_id=profile.provider_user_id,
            provider_email=profile.email,
            email_verified=profile.email_verified,
        )
    except repository.OAuthIdentityCollisionError as exc:
        return _oauth_error_redirect(settings, exc.code, path="/settings")

    next_path = state_row.get("redirect_to") or "/settings"
    sep = "&" if "?" in next_path else "?"
    base_web = settings.public_web_url.rstrip("/")
    target = f"{base_web}{next_path}{sep}connected={quote(normalized_provider)}"
    resp = RedirectResponse(url=target, status_code=status.HTTP_302_FOUND)
    _clear_oauth_state_cookie(resp, settings)
    return resp


@router.post("/oauth/exchange")
def oauth_exchange(
    payload: OAuthExchangeRequest,
    request: Request,
    response: Response,
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Exchange a single-use 60-second OAuth exchange code for access and refresh tokens."""
    exchange_row = repository.consume_exchange_code(conn, code_hash=hash_token(payload.code))
    if exchange_row is None:
        raise _error_response(
            status.HTTP_401_UNAUTHORIZED,
            "INVALID_EXCHANGE_CODE",
            "OAuth exchange code is invalid or has expired",
        )

    user_ctx = repository.get_user_with_workspace_by_id(
        conn,
        exchange_row["user_id"],
        workspace_id=exchange_row["workspace_id"],
        org_id=exchange_row["org_id"],
    )
    if user_ctx is None or not user_ctx.get("is_active", False):
        raise _error_response(
            status.HTTP_403_FORBIDDEN,
            "ACCOUNT_DISABLED",
            "This account is disabled or unavailable",
        )

    provider = exchange_row.get("provider") or payload.provider
    intent = exchange_row.get("intent") or payload.intent or "authenticate"

    if intent == "authenticate" and settings.requires_login_otp:
        return {
            **_initiate_login_otp_challenge(
                conn,
                request,
                user_ctx,
                settings,
                auth_method=provider or "oauth",
            ),
            "provider": provider,
            "intent": "authenticate",
        }

    session_payload = _issue_session_tokens(conn, response, request, user_ctx, settings)
    session_payload["provider"] = provider
    session_payload["intent"] = intent
    return session_payload


@router.get("/identities")
def list_identities(
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
) -> dict[str, Any]:
    """List password availability and linked OAuth identities for the current user."""
    data = repository.list_user_identities(conn, claims["sub"])
    identities_list = [
        {
            "provider": item["provider"],
            "provider_user_id": item.get("provider_user_id"),
            "email": item["provider_email"],
            "email_verified": item["email_verified"],
            "connected": True,
            "linked_at": (
                item["created_at"].isoformat()
                if hasattr(item.get("created_at"), "isoformat")
                else item.get("created_at")
            ),
        }
        for item in data["identities"]
    ]
    return {
        "has_password": data["has_password"],
        "sign_in_methods_count": (1 if data["has_password"] else 0) + len(identities_list),
        "identities": identities_list,
    }


@router.delete("/identities/{provider}")
def unlink_identity(
    provider: str,
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
) -> dict[str, str]:
    """Unlink an OAuth identity, preventing removal of the user's last sign-in method."""
    normalized_provider = provider.strip().lower()
    if normalized_provider not in oauth.SUPPORTED_OAUTH_PROVIDERS:
        raise _error_response(
            status.HTTP_404_NOT_FOUND,
            "UNSUPPORTED_PROVIDER",
            f"Unsupported OAuth provider: {provider}",
        )

    try:
        repository.unlink_oauth_identity(
            conn,
            user_id=claims["sub"],
            provider=normalized_provider,
        )
    except repository.IdentityNotFoundError as exc:
        raise _error_response(status.HTTP_404_NOT_FOUND, exc.code, exc.message) from exc
    except repository.LastSignInMethodError as exc:
        raise _error_response(status.HTTP_409_CONFLICT, exc.code, exc.message) from exc

    return {"status": "unlinked", "provider": normalized_provider}
