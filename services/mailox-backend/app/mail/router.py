"""FastAPI router for Mailox Gmail accounts, search, attachments, drafts, send, and webhooks."""

from __future__ import annotations

import contextlib
import hashlib
import inspect
import json
import logging
import re
import uuid
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from email.utils import formataddr, parseaddr
from typing import Any, Literal
from urllib.parse import quote

from fastapi import (
    APIRouter,
    Body,
    Depends,
    File,
    Form,
    Header,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
    status,
)
from fastapi.responses import RedirectResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from app.auth import repository as auth_repository
from app.auth.router import _error_response, get_app_settings, get_current_token_claims
from app.cache import (
    MAX_CACHED_ATTACHMENT_BYTES,
    attachment_blob_cache,
    labels_cache,
    preferences_cache,
    user_workspace_cache,
)
from app.config import Settings
from app.db import get_db_conn
from app.mail import gmail_client, mime_parser
from app.mail import oauth as mail_oauth
from app.mail import pubsub as mail_pubsub
from app.mail import sse as mail_sse
from app.mail.commands import SendCommand
from app.mail.crypto import AesGcmTokenCipher, TokenCipherConfigError
from app.mail.mongo import create_gridfs_bucket
from app.mail.repository import (
    DraftNotFoundError,
    DraftRevisionConflictError,
    MailRepository,
    MailRepositoryError,
    SendJobNotCancellableError,
    SendJobNotFoundError,
)
from app.security import (
    constant_time_equals,
    generate_browser_binding_token,
    generate_oauth_nonce,
    generate_oauth_state,
    generate_pkce_pair,
    hash_token,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/mail", tags=["mail"])

GMAIL_MODIFY_SCOPE = "https://www.googleapis.com/auth/gmail.modify"
MAIL_OAUTH_COOKIE_NAME = "mailox_mail_oauth_state"
MAIL_OAUTH_COOKIE_PATH = "/api/v1/mail/accounts/google"
DEFAULT_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024
DEFAULT_UNDO_SEND_SECONDS = 5

_SAFE_FILENAME_RE = re.compile(r"[^A-Za-z0-9._-]+")
_EXECUTABLE_SIGNATURES: tuple[bytes, ...] = (
    b"MZ",  # PE / Windows DOS/EXE/DLL
    b"\x7fELF",  # ELF
    b"\xfe\xed\xfa\xce",  # Mach-O 32-bit BE
    b"\xfe\xed\xfa\xcf",  # Mach-O 64-bit BE
    b"\xce\xfa\xed\xfe",  # Mach-O 32-bit LE
    b"\xcf\xfa\xed\xfe",  # Mach-O 64-bit LE
    b"\xca\xfe\xba\xbe",  # Mach-O universal / Java class
    b"#!",  # Shebang script
    b"\x4c\x00\x00\x00\x01\x14\x02\x00",  # Windows .lnk shortcut
)
_BLOCKED_EXTENSIONS = frozenset(
    {
        ".exe",
        ".dll",
        ".so",
        ".dylib",
        ".bat",
        ".cmd",
        ".sh",
        ".bash",
        ".zsh",
        ".ps1",
        ".vbs",
        ".vbe",
        ".js",
        ".jse",
        ".mjs",
        ".cjs",
        ".msi",
        ".scr",
        ".com",
        ".pif",
        ".hta",
        ".jar",
        ".app",
        ".deb",
        ".rpm",
        ".pkg",
        ".dmg",
        ".elf",
        ".lnk",
        ".svg",
        ".html",
        ".htm",
    }
)
_TEXT_SAFE_EXTENSIONS = frozenset({".txt", ".csv", ".json", ".md", ".ics", ".log", ".tsv"})
_ZIP_SAFE_EXTENSIONS = frozenset({".zip", ".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp"})
_ACTIVE_HTML_PREFIXES = (b"<html", b"<!doctype html", b"<svg", b"<script", b"<?xml")


class StartGmailConnectRequest(BaseModel):
    """Optional request payload to start Gmail mailbox OAuth connect/reconnect."""

    model_config = ConfigDict(extra="forbid")

    reconnect_account_id: str | None = Field(default=None, max_length=128)


class PatchMailboxAccountRequest(BaseModel):
    """Mutable user-controlled settings on a connected mailbox account."""

    model_config = ConfigDict(extra="forbid")

    display_name: str | None = Field(default=None, max_length=120)
    sync_enabled: bool | None = None
    is_primary: bool | None = None
    is_default_sender: bool | None = None
    signature: str | None = Field(default=None, max_length=4000)


class BatchThreadsRequest(BaseModel):
    """Batch mutation payload for mail threads."""

    model_config = ConfigDict(extra="forbid")

    thread_ids: list[str] = Field(min_length=1, max_length=100)
    action: Literal[
        "archive",
        "unarchive",
        "mark_read",
        "mark_unread",
        "star",
        "unstar",
        "trash",
        "untrash",
        "snooze",
        "add_label",
        "remove_label",
    ]
    label_id: str | None = Field(default=None, max_length=128)
    snooze_until: datetime | None = None


class CreateDraftRequest(BaseModel):
    """Create a new email draft."""

    model_config = ConfigDict(extra="forbid")

    account_id: str = Field(min_length=1, max_length=128)
    to: list[Any] = Field(default_factory=list, max_length=50)
    cc: list[Any] = Field(default_factory=list, max_length=50)
    bcc: list[Any] = Field(default_factory=list, max_length=50)
    subject: str = Field(default="", max_length=500)
    body_html: str = Field(default="", max_length=500000)
    body_text: str = Field(default="", max_length=500000)
    attachment_ids: list[str] = Field(default_factory=list, max_length=25)
    thread_id: str | None = Field(default=None, max_length=128)
    in_reply_to: str | None = Field(default=None, max_length=500)
    references: list[str] = Field(default_factory=list, max_length=50)


class PatchDraftRequest(BaseModel):
    """Update a draft with optimistic concurrency check."""

    model_config = ConfigDict(extra="forbid")

    expected_revision: int = Field(ge=1)
    to: list[Any] | None = Field(default=None, max_length=50)
    cc: list[Any] | None = Field(default=None, max_length=50)
    bcc: list[Any] | None = Field(default=None, max_length=50)
    subject: str | None = Field(default=None, max_length=500)
    body_html: str | None = Field(default=None, max_length=500000)
    body_text: str | None = Field(default=None, max_length=500000)
    attachment_ids: list[str] | None = Field(default=None, max_length=25)


class SendEmailRequest(BaseModel):
    """Queue an outbound email for immediate/undo-windowed or scheduled send."""

    model_config = ConfigDict(extra="forbid")

    account_id: str = Field(min_length=1, max_length=128)
    draft_id: str | None = Field(default=None, max_length=128)
    to: list[Any] = Field(min_length=1, max_length=50)
    cc: list[Any] = Field(default_factory=list, max_length=50)
    bcc: list[Any] = Field(default_factory=list, max_length=50)
    subject: str = Field(default="", max_length=500)
    body_html: str = Field(default="", max_length=500000)
    body_text: str = Field(default="", max_length=500000)
    attachment_ids: list[str] = Field(default_factory=list, max_length=25)
    thread_id: str | None = Field(default=None, max_length=128)
    in_reply_to: str | None = Field(default=None, max_length=500)
    references: list[str] = Field(default_factory=list, max_length=50)
    scheduled_at: datetime | None = None
    undo_window_seconds: int | None = Field(default=None, ge=0, le=60)


class PatchPreferencesRequest(BaseModel):
    """Update user mail and AI preferences."""

    model_config = ConfigDict(extra="forbid")

    ai_consent_granted: bool | None = None
    undo_send_seconds: int | None = Field(default=None, ge=0, le=60)
    block_remote_images: bool | None = None
    signature: str | None = Field(default=None, max_length=4000)
    density: Literal["compact", "comfortable"] | None = None
    default_account_id: str | None = Field(default=None, max_length=128)


def _utcnow() -> datetime:
    return datetime.now(UTC)


def _serialize_value(value: Any) -> Any:
    if isinstance(value, datetime):
        dt = value.astimezone(UTC) if value.tzinfo else value.replace(tzinfo=UTC)
        return dt.isoformat()
    if isinstance(value, dict):
        return {k: _serialize_value(v) for k, v in value.items() if k != "_id"}
    if isinstance(value, list):
        return [_serialize_value(v) for v in value]
    return value


def _serialize_doc(doc: dict[str, Any] | None) -> dict[str, Any] | None:
    if doc is None:
        return None
    out: dict[str, Any] = {}
    for k, v in doc.items():
        if k == "_id":
            if "id" not in doc:
                out["id"] = str(v)
            continue
        out[k] = _serialize_value(v)
    return out


def _normalize_addr_inputs(items: list[Any] | None) -> list[dict[str, str]]:
    normalized: list[dict[str, str]] = []
    for item in items or []:
        if isinstance(item, str):
            email = item.strip().lower()
            if email:
                normalized.append({"email": email, "name": ""})
        elif isinstance(item, dict):
            email = str(item.get("email") or "").strip().lower()
            name = str(item.get("name") or "").strip()
            if email:
                normalized.append({"email": email, "name": name})
    return normalized


def _resolve_active_user(claims: dict[str, Any], conn: Any) -> dict[str, Any]:
    """Authenticate user strictly from verified JWT `sub` + Postgres active check."""
    user_id = str(claims.get("sub") or "").strip()
    if not user_id:
        raise _error_response(
            status.HTTP_401_UNAUTHORIZED,
            "UNAUTHORIZED",
            "Missing subject claim in token",
        )
    cached_user = user_workspace_cache.get(user_id)
    if isinstance(cached_user, dict) and cached_user.get("is_active", True):
        return dict(cached_user)
    user = auth_repository.get_user_with_workspace_by_id(conn, user_id)
    if user is None or not user.get("is_active", True):
        raise _error_response(
            status.HTTP_401_UNAUTHORIZED,
            "UNAUTHORIZED",
            "User account is inactive or not found",
        )
    user_workspace_cache.set(user_id, dict(user))
    return user


def _get_cached_preferences(repo: MailRepository, user_id: str) -> dict[str, Any]:
    cached = preferences_cache.get(user_id)
    if isinstance(cached, dict):
        return dict(cached)
    prefs = repo.get_or_create_preferences(user_id)
    if isinstance(prefs, dict):
        preferences_cache.set(user_id, dict(prefs))
    return prefs


def _parse_expires_at(raw_value: Any) -> datetime | None:
    if raw_value is None:
        return None
    if isinstance(raw_value, datetime):
        if raw_value.tzinfo is None:
            return raw_value.replace(tzinfo=UTC)
        return raw_value.astimezone(UTC)
    if isinstance(raw_value, str) and raw_value.strip():
        try:
            parsed = datetime.fromisoformat(raw_value.strip())
            return parsed.replace(tzinfo=UTC) if parsed.tzinfo is None else parsed.astimezone(UTC)
        except ValueError:
            return None
    return None


def _extract_refreshed_token_bundle(
    refreshed: Any,
) -> tuple[str, datetime, str | None, list[str] | None]:
    now = _utcnow()
    if isinstance(refreshed, dict):
        access_token = str(refreshed.get("access_token") or "")
        expires_at = _parse_expires_at(refreshed.get("expires_at"))
        if expires_at is None and refreshed.get("expires_in") is not None:
            expires_at = now + timedelta(seconds=int(refreshed["expires_in"]))
        refresh_token = refreshed.get("refresh_token")
        granted_scopes = refreshed.get("granted_scopes")
    else:
        access_token = str(getattr(refreshed, "access_token", "") or "")
        expires_at = _parse_expires_at(getattr(refreshed, "expires_at", None))
        if expires_at is None and getattr(refreshed, "expires_in", None) is not None:
            expires_at = now + timedelta(seconds=int(refreshed.expires_in))
        refresh_token = getattr(refreshed, "refresh_token", None)
        granted_scopes = getattr(refreshed, "granted_scopes", None)

    if not access_token:
        raise mail_oauth.GmailReauthRequiredError(
            "gmail_reauth_required",
            "OAuth refresh response missing access_token",
        )
    resolved_refresh = (
        str(refresh_token) if isinstance(refresh_token, str) and refresh_token else None
    )
    resolved_scopes = (
        [str(s) for s in granted_scopes] if isinstance(granted_scopes, (list, tuple)) else None
    )
    return (
        access_token,
        expires_at or (now + timedelta(minutes=55)),
        resolved_refresh,
        resolved_scopes,
    )


def _get_valid_access_token(
    repo: MailRepository,
    settings: Settings,
    user_id: str,
    account_id: str,
    *,
    force_refresh: bool = False,
) -> str:
    """Return a valid Gmail access token, refreshing and persisting it if expired or missing."""
    tokens = repo.get_decrypted_mailbox_tokens(user_id, account_id)
    if tokens is None:
        raise mail_oauth.GmailReauthRequiredError(
            "gmail_reauth_required",
            "Mailbox credentials not found",
        )

    now = _utcnow()
    access_token = str(tokens.get("access_token") or "")
    refresh_token = str(tokens.get("refresh_token") or "")
    expires_at = _parse_expires_at(
        tokens.get("expires_at") or tokens.get("access_token_expires_at")
    )

    needs_refresh = (
        force_refresh
        or not access_token
        or expires_at is None
        or expires_at <= now + timedelta(seconds=60)
    )
    if not needs_refresh:
        return access_token

    if not refresh_token:
        raise mail_oauth.GmailReauthRequiredError(
            "gmail_reauth_required",
            "Missing refresh token; mailbox reconnection is required",
        )

    refreshed = mail_oauth.refresh_gmail_access_token(settings, refresh_token=refresh_token)
    new_token, new_expires_at, rotated_refresh, granted_scopes = _extract_refreshed_token_bundle(
        refreshed
    )
    if hasattr(repo, "update_mailbox_tokens"):
        repo.update_mailbox_tokens(
            user_id,
            account_id,
            access_token=new_token,
            expires_at=new_expires_at,
            refresh_token=rotated_refresh,
            granted_scopes=granted_scopes,
        )
    else:
        repo.store_refreshed_access_token(
            user_id,
            account_id,
            new_token,
            new_expires_at,
            refresh_token=rotated_refresh,
            granted_scopes=granted_scopes,
        )
    return new_token


def _call_gmail_with_refresh[T](
    repo: MailRepository,
    settings: Settings,
    user_id: str,
    account_id: str,
    fn: Callable[[str], T],
) -> T:
    """Execute a Gmail API call with automatic token refresh and one 401 retry."""
    try:
        access_token = _get_valid_access_token(repo, settings, user_id, account_id)
        return fn(access_token)
    except gmail_client.GmailUnauthorizedError:
        try:
            refreshed_token = _get_valid_access_token(
                repo, settings, user_id, account_id, force_refresh=True
            )
            return fn(refreshed_token)
        except (mail_oauth.GmailOAuthError, gmail_client.GmailUnauthorizedError) as exc:
            with contextlib.suppress(Exception):
                repo.mark_mailbox_needs_reauth(user_id, account_id, reason=str(exc))
            raise
    except mail_oauth.GmailOAuthError as exc:
        with contextlib.suppress(Exception):
            repo.mark_mailbox_needs_reauth(user_id, account_id, reason=str(exc))
        raise


def _gmail_get_message(
    access_token: str,
    message_id: str,
    *,
    format: str = "raw",
) -> dict[str, Any]:
    fn = getattr(gmail_client, "get_message", None)
    if callable(fn):
        return fn(access_token, message_id, format=format)
    client = gmail_client.GmailApiClient()
    try:
        return client.get_message(access_token, message_id, format=format)
    finally:
        client.close()


def _gmail_list_messages(
    access_token: str,
    *,
    query: str,
    max_results: int = 25,
) -> dict[str, Any]:
    fn = getattr(gmail_client, "list_messages", None)
    if callable(fn):
        try:
            params = inspect.signature(fn).parameters
        except (TypeError, ValueError):
            params = {}
        if "q" in params and "query" not in params:
            return fn(access_token, q=query, max_results=max_results)
        return fn(access_token, query=query, max_results=max_results)
    client = gmail_client.GmailApiClient()
    try:
        return client.list_messages(access_token, q=query, max_results=max_results)
    finally:
        client.close()


def _require_mail_enabled(request: Request, settings: Settings) -> Any:
    if not getattr(settings, "gmail_sync_enabled", False):
        raise _error_response(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "MAIL_DISABLED",
            "Gmail mail synchronization is currently disabled",
        )
    mongo_db = getattr(request.app.state, "mongo_db", None)
    if mongo_db is None:
        raise _error_response(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "MAIL_DISABLED",
            "Mail store is currently unavailable",
        )
    return mongo_db


def _build_cipher(settings: Settings) -> AesGcmTokenCipher | None:
    raw_key = str(getattr(settings, "gmail_oauth_encryption_key", "") or "").strip()
    if not raw_key:
        return None
    try:
        return AesGcmTokenCipher(raw_key)
    except TokenCipherConfigError:
        return None


def _get_gridfs_bucket(request: Request, mongo_db: Any) -> Any:
    bucket = getattr(request.app.state, "mail_gridfs_bucket", None)
    if bucket is not None:
        return bucket
    if mongo_db is None:
        return None
    try:
        return create_gridfs_bucket(mongo_db)
    except Exception:
        return None


def _get_mail_repo(request: Request, settings: Settings, mongo_db: Any) -> MailRepository:
    existing = getattr(request.app.state, "mail_repository", None)
    if isinstance(existing, MailRepository):
        return existing
    bucket = _get_gridfs_bucket(request, mongo_db)
    cipher = _build_cipher(settings)
    return MailRepository(mongo_db, gridfs_bucket=bucket, cipher=cipher)


def _get_gmail_redirect_uri(settings: Settings) -> str:
    return settings.get_oauth_redirect_uri("google", intent="connect_mailbox")


def _set_mail_oauth_cookie(response: Response, token: str, settings: Settings) -> None:
    response.set_cookie(
        key=getattr(settings, "mail_oauth_state_cookie_name", MAIL_OAUTH_COOKIE_NAME),
        value=token,
        max_age=settings.oauth_state_ttl_seconds,
        path=getattr(settings, "mail_oauth_cookie_path", MAIL_OAUTH_COOKIE_PATH),
        domain=settings.cookie_domain,
        secure=settings.cookie_secure,
        httponly=True,
        samesite="lax",
    )


def _clear_mail_oauth_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        key=getattr(settings, "mail_oauth_state_cookie_name", MAIL_OAUTH_COOKIE_NAME),
        path=getattr(settings, "mail_oauth_cookie_path", MAIL_OAUTH_COOKIE_PATH),
        domain=settings.cookie_domain,
        secure=settings.cookie_secure,
        httponly=True,
        samesite="lax",
    )


def _create_mail_oauth_state(
    conn: Any,
    *,
    state_hash: str,
    user_id: str,
    code_verifier: str,
    nonce: str,
    browser_binding_hash: str,
    ttl_seconds: int,
    mailbox_account_id: str | None,
) -> str:
    kwargs: dict[str, Any] = {
        "state_hash": state_hash,
        "provider": "google",
        "intent": "connect_mailbox",
        "user_id": user_id,
        "code_verifier": code_verifier,
        "nonce": nonce,
        "browser_binding_hash": browser_binding_hash,
        "redirect_to": None,
        "ttl_seconds": ttl_seconds,
    }
    sig = inspect.signature(auth_repository.create_oauth_state)
    if "mailbox_account_id" in sig.parameters:
        kwargs["mailbox_account_id"] = mailbox_account_id
    return auth_repository.create_oauth_state(conn, **kwargs)


def _sanitize_filename(raw_name: str | None) -> str:
    name = (raw_name or "attachment.bin").strip().split("/")[-1].split("\\")[-1]
    cleaned = _SAFE_FILENAME_RE.sub("_", name).strip("._")
    return (cleaned or "attachment.bin")[:180]


def _get_extension(filename: str) -> str:
    dot_idx = filename.rfind(".")
    if dot_idx == -1:
        return ""
    return filename[dot_idx:].lower()


def _detect_and_validate_attachment(
    data: bytes,
    *,
    filename: str,
    declared_content_type: str | None,
) -> str:
    """Validate attachment bytes against safe magic signatures and block executables/scripts."""
    ext = _get_extension(filename)
    if ext in _BLOCKED_EXTENSIONS:
        raise _error_response(
            status.HTTP_400_BAD_REQUEST,
            "UNSUPPORTED_ATTACHMENT_TYPE",
            f"Attachment extension {ext!r} is not permitted",
        )

    for sig in _EXECUTABLE_SIGNATURES:
        if data.startswith(sig):
            raise _error_response(
                status.HTTP_400_BAD_REQUEST,
                "UNSUPPORTED_ATTACHMENT_TYPE",
                "Executable or script binary signatures are not allowed",
            )

    if data.startswith(b"%PDF-"):
        return "application/pdf"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data.startswith((b"PK\x03\x04", b"PK\x05\x06")):
        if ext and ext not in _ZIP_SAFE_EXTENSIONS:
            raise _error_response(
                status.HTTP_400_BAD_REQUEST,
                "UNSUPPORTED_ATTACHMENT_TYPE",
                "Unsupported archive or container extension",
            )
        ooxml_map = {
            ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            ".zip": "application/zip",
        }
        return ooxml_map.get(ext, "application/zip")

    if b"\x00" not in data:
        head_lower = data[:512].lstrip().lower()
        if head_lower.startswith(_ACTIVE_HTML_PREFIXES):
            raise _error_response(
                status.HTTP_400_BAD_REQUEST,
                "UNSUPPORTED_ATTACHMENT_TYPE",
                "Active HTML/SVG attachments are not permitted",
            )
        try:
            data.decode("utf-8")
        except UnicodeDecodeError:
            pass
        else:
            declared = (declared_content_type or "").split(";")[0].strip().lower()
            if ext in _TEXT_SAFE_EXTENSIONS or declared in {
                "text/plain",
                "text/csv",
                "application/json",
                "text/markdown",
                "text/calendar",
            }:
                ext_mime = {
                    ".csv": "text/csv",
                    ".json": "application/json",
                    ".md": "text/markdown",
                    ".ics": "text/calendar",
                }
                return ext_mime.get(ext, declared or "text/plain")

    raise _error_response(
        status.HTTP_400_BAD_REQUEST,
        "UNSUPPORTED_ATTACHMENT_TYPE",
        "Unsupported or unrecognized attachment file signature",
    )


def _require_owned_mailbox(repo: MailRepository, user_id: str, account_id: str) -> dict[str, Any]:
    account = repo.get_user_mailbox(user_id, account_id)
    if account is None:
        raise _error_response(
            status.HTTP_404_NOT_FOUND,
            "ACCOUNT_NOT_FOUND",
            "Mailbox account not found",
        )
    return account


def _emit_user_event(
    repo: MailRepository,
    user_id: str,
    event_type: str,
    *,
    mailbox_account_id: str | None = None,
    payload: dict[str, Any] | None = None,
) -> None:
    with contextlib.suppress(Exception):
        repo.emit_event(
            user_id,
            event_type,
            mailbox_account_id=mailbox_account_id,
            payload=payload,
        )
    with contextlib.suppress(Exception):
        mail_sse.publish_event(user_id, event_type, payload or {})


def _find_attachment_record(
    mongo_db: Any,
    *,
    user_id: str,
    attachment_id: str,
) -> tuple[str, dict[str, Any]] | tuple[None, None]:
    for col_name in ("mail_attachments", "mail_draft_attachments", "mail_incoming_attachments"):
        doc = mongo_db[col_name].find_one({"id": attachment_id, "user_id": user_id})
        if doc is None:
            doc = mongo_db[col_name].find_one({"attachment_id": attachment_id, "user_id": user_id})
        if doc is None:
            doc = mongo_db[col_name].find_one({"_id": attachment_id, "user_id": user_id})
        if doc is not None:
            return col_name, dict(doc)
    return None, None


@router.post("/accounts/google/start")
def start_google_mailbox_connect(
    request: Request,
    response: Response,
    payload: StartGmailConnectRequest | None = Body(default=None),
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, str]:
    """Start Google OAuth flow to connect or reconnect a Gmail mailbox."""
    user = _resolve_active_user(claims, conn)
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)

    if not getattr(settings, "google_oauth_enabled", False) or not settings.google_client_id:
        raise _error_response(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "MAIL_OAUTH_DISABLED",
            "Google OAuth is not configured",
        )

    reconnect_id = payload.reconnect_account_id if payload else None
    login_hint: str | None = None
    if reconnect_id:
        existing = _require_owned_mailbox(repo, user["user_id"], reconnect_id)
        login_hint = existing.get("email")

    raw_state = generate_oauth_state()
    browser_binding_token = generate_browser_binding_token()
    code_verifier, code_challenge = generate_pkce_pair()
    nonce = generate_oauth_nonce()

    _create_mail_oauth_state(
        conn,
        state_hash=hash_token(raw_state),
        user_id=user["user_id"],
        code_verifier=code_verifier,
        nonce=nonce,
        browser_binding_hash=hash_token(browser_binding_token),
        ttl_seconds=settings.oauth_state_ttl_seconds,
        mailbox_account_id=reconnect_id,
    )

    authorization_url = mail_oauth.build_gmail_authorize_url(
        settings,
        state=raw_state,
        code_challenge=code_challenge,
        nonce=nonce,
        redirect_uri=_get_gmail_redirect_uri(settings),
        login_hint=login_hint,
    )
    _set_mail_oauth_cookie(response, browser_binding_token, settings)
    return {"authorization_url": authorization_url}


@router.get("/accounts/google/callback")
def google_mailbox_callback(
    request: Request,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> RedirectResponse:
    """Handle Google OAuth callback for Gmail mailbox connection."""
    inbox_base = f"{settings.public_web_url.rstrip('/')}/inbox"
    cookie_name = getattr(settings, "mail_oauth_state_cookie_name", MAIL_OAUTH_COOKIE_NAME)

    def _redirect(query: str) -> RedirectResponse:
        resp = RedirectResponse(url=f"{inbox_base}?{query}", status_code=status.HTTP_302_FOUND)
        _clear_mail_oauth_cookie(resp, settings)
        return resp

    if error:
        if error == "access_denied":
            return _redirect("mailbox_connect=access_denied")
        return _redirect(f"mailbox_connect={quote(error, safe='')}")

    cookie_binding = request.cookies.get(cookie_name)
    if not code or not state or not cookie_binding:
        return _redirect("mailbox_connect=state_invalid")

    state_row = auth_repository.consume_oauth_state(
        conn,
        state_hash=hash_token(state),
        provider="google",
        intent="connect_mailbox",
    )
    if state_row is None or not constant_time_equals(
        hash_token(cookie_binding), state_row["browser_binding_hash"]
    ):
        return _redirect("mailbox_connect=state_invalid")

    user_id = str(state_row.get("user_id") or "").strip()
    if not user_id:
        return _redirect("mailbox_connect=state_invalid")

    user = auth_repository.get_user_with_workspace_by_id(conn, user_id)
    if user is None or not user.get("is_active", True):
        return _redirect("mailbox_connect=unauthorized")

    if not getattr(settings, "gmail_sync_enabled", False):
        return _redirect("mailbox_connect=disabled")
    mongo_db = getattr(request.app.state, "mongo_db", None)
    if mongo_db is None:
        return _redirect("mailbox_connect=disabled")

    repo = _get_mail_repo(request, settings, mongo_db)
    if repo._cipher is None:
        return _redirect("mailbox_connect=crypto_unconfigured")

    try:
        token_result = mail_oauth.exchange_gmail_code(
            settings,
            code=code,
            code_verifier=state_row["code_verifier"],
            redirect_uri=_get_gmail_redirect_uri(settings),
            expected_nonce=state_row.get("nonce"),
        )
    except Exception:
        logger.warning("Gmail OAuth code exchange failed", exc_info=True)
        return _redirect("mailbox_connect=oauth_exchange_failed")

    if isinstance(token_result, dict):
        raw_scopes = token_result.get("granted_scopes", ())
        granted_scopes = (
            raw_scopes.split() if isinstance(raw_scopes, str) else [str(s) for s in raw_scopes]
        )
        gmail_email = str(token_result.get("email") or "").strip().lower()
        provider_sub = str(token_result.get("provider_user_id") or token_result.get("sub") or "")
        display_name = str(token_result.get("display_name") or gmail_email)
        access_token = str(token_result.get("access_token") or "")
        refresh_token = token_result.get("refresh_token")
        expires_at = token_result.get("token_expires_at") or token_result.get("expires_at")
        if expires_at is None and token_result.get("expires_in"):
            expires_at = _utcnow() + timedelta(seconds=int(token_result["expires_in"]))
        token_type = str(token_result.get("token_type") or "Bearer")
    else:
        granted_scopes = [str(s) for s in token_result.granted_scopes]
        gmail_email = token_result.profile.email
        provider_sub = token_result.profile.provider_user_id
        display_name = token_result.profile.display_name
        access_token = token_result.access_token
        refresh_token = token_result.refresh_token
        expires_at = token_result.expires_at
        token_type = token_result.token_type

    if GMAIL_MODIFY_SCOPE not in set(granted_scopes):
        return _redirect("mailbox_connect=scope_missing")

    account = repo.upsert_connected_mailbox(
        user_id=user_id,
        provider_account_id=provider_sub,
        email=gmail_email,
        display_name=display_name,
        access_token=access_token,
        refresh_token=str(refresh_token) if refresh_token else None,
        expires_at=expires_at or (_utcnow() + timedelta(hours=1)),
        granted_scopes=granted_scopes,
        org_id=user.get("org_id"),
        workspace_id=user.get("workspace_id"),
        provider="google",
        token_type=token_type,
        mailbox_account_id=state_row.get("mailbox_account_id"),
    )
    account_id = str(account["id"])

    repo.enqueue_sync_job(
        user_id=user_id,
        mailbox_account_id=account_id,
        job_type="watch_setup",
        priority=20,
    )
    repo.enqueue_sync_job(
        user_id=user_id,
        mailbox_account_id=account_id,
        job_type="initial_sync",
        priority=10,
    )
    _emit_user_event(
        repo,
        user_id,
        "mailbox_connected",
        mailbox_account_id=account_id,
        payload={"account_id": account_id, "email": gmail_email},
    )

    return _redirect(f"mailbox_connected={quote(account_id, safe='')}")


@router.get("/accounts")
def list_mailbox_accounts(
    request: Request,
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """List connected mailbox accounts strictly owned by the authenticated user."""
    user = _resolve_active_user(claims, conn)
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)
    accounts = repo.list_user_mailboxes(user["user_id"])
    return {"accounts": [_serialize_doc(acc) for acc in accounts]}


@router.patch("/accounts/{account_id}")
def update_mailbox_account(
    account_id: str,
    payload: PatchMailboxAccountRequest,
    request: Request,
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Update user settings for an owned mailbox account."""
    user = _resolve_active_user(claims, conn)
    user_id = user["user_id"]
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)
    _require_owned_mailbox(repo, user_id, account_id)

    updates = payload.model_dump(exclude_none=True)
    if updates.pop("is_primary", None) is True or updates.pop("is_default_sender", None) is True:
        repo.set_default_sender(user_id, account_id)

    if updates:
        updates["updated_at"] = _utcnow()
        mongo_db["mailbox_accounts"].update_one(
            {"id": account_id, "user_id": user_id},
            {"$set": updates},
        )

    updated = _require_owned_mailbox(repo, user_id, account_id)
    return {"account": _serialize_doc(updated)}


@router.post("/accounts/{account_id}/sync", status_code=status.HTTP_202_ACCEPTED)
def trigger_mailbox_sync(
    account_id: str,
    request: Request,
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Enqueue an on-demand sync job for an owned mailbox account."""
    user = _resolve_active_user(claims, conn)
    user_id = user["user_id"]
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)
    account = _require_owned_mailbox(repo, user_id, account_id)

    if account.get("status") == "needs_reauth" or account.get("needs_reauth"):
        raise _error_response(
            status.HTTP_409_CONFLICT,
            "MAILBOX_NEEDS_REAUTH",
            "Mailbox needs re-authentication before syncing",
        )

    sync_state = repo.get_sync_state(user_id, account_id) or {}
    history_id = sync_state.get("history_id")
    job_type = "history_sync" if history_id else "initial_sync"
    job = repo.enqueue_sync_job(
        user_id=user_id,
        mailbox_account_id=account_id,
        job_type=job_type,
        payload={"history_id": str(history_id)} if history_id else None,
        priority=15,
    )
    labels_cache.delete_prefix(f"{user_id}:")
    return {"status": "queued", "job_id": job.get("id"), "job_type": job_type}


@router.delete("/accounts/{account_id}")
def delete_mailbox_account(
    account_id: str,
    request: Request,
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Best-effort revoke/stop watch and cascade-purge all MongoDB data for an owned mailbox."""
    user = _resolve_active_user(claims, conn)
    user_id = user["user_id"]
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)
    _require_owned_mailbox(repo, user_id, account_id)

    with contextlib.suppress(Exception):
        tokens = repo.get_decrypted_mailbox_tokens(user_id, account_id)
        if tokens:
            with contextlib.suppress(Exception):
                _call_gmail_with_refresh(
                    repo,
                    settings,
                    user_id,
                    account_id,
                    lambda token: gmail_client.stop_watch(token),
                )
            refresh_token = tokens.get("refresh_token")
            revoke_target = str(refresh_token or tokens.get("access_token") or "")
            if revoke_target:
                with contextlib.suppress(Exception):
                    mail_oauth.revoke_google_token(revoke_target)

    repo.disconnect_and_purge_mailbox(user_id, account_id)
    labels_cache.delete_prefix(f"{user_id}:")
    attachment_blob_cache.delete_prefix(f"{user_id}:")
    _emit_user_event(
        repo,
        user_id,
        "mailbox_disconnected",
        mailbox_account_id=account_id,
        payload={"account_id": account_id},
    )
    return {"ok": True, "deleted_account_id": account_id}


@router.post("/webhooks/google")
async def google_pubsub_webhook(
    request: Request,
    authorization: str | None = Header(default=None),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, bool]:
    """Receive Google Cloud Pub/Sub push notifications after strict OIDC verification."""
    try:
        mail_pubsub.verify_pubsub_oidc_bearer(
            authorization,
            audience=getattr(settings, "google_pubsub_push_audience", ""),
            expected_sa_email=getattr(settings, "google_pubsub_push_sa_email", ""),
        )
    except Exception as exc:
        raise _error_response(
            status.HTTP_401_UNAUTHORIZED,
            "PUBSUB_UNAUTHORIZED",
            str(exc) or "Invalid Pub/Sub OIDC token",
        ) from exc

    mongo_db = getattr(request.app.state, "mongo_db", None)
    if mongo_db is None or not getattr(settings, "gmail_sync_enabled", False):
        raise _error_response(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "MAIL_DISABLED",
            "Mail synchronization is disabled",
        )

    try:
        body = await request.json()
    except ValueError as exc:
        raise _error_response(
            status.HTTP_400_BAD_REQUEST,
            "INVALID_PUBSUB_PAYLOAD",
            "Malformed Pub/Sub JSON body",
        ) from exc

    message = body.get("message") if isinstance(body, dict) else None
    if not isinstance(message, dict):
        raise _error_response(
            status.HTTP_400_BAD_REQUEST,
            "INVALID_PUBSUB_PAYLOAD",
            "Pub/Sub payload missing message object",
        )

    message_id = str(message.get("messageId") or message.get("message_id") or "").strip()
    if message_id:
        existing_evt = mongo_db["mail_webhook_events"].find_one({"id": message_id})
        if existing_evt is None:
            existing_evt = mongo_db["mail_webhook_events"].find_one({"_id": message_id})
        if existing_evt is not None and existing_evt.get("enqueued"):
            return {"ok": True}

    try:
        notification = mail_pubsub.decode_pubsub_push_payload(body)
        if isinstance(notification, tuple):
            email_address, history_id = (
                str(notification[0]).strip().lower(),
                str(notification[1]).strip(),
            )
        else:
            email_address = str(notification["email_address"]).strip().lower()
            history_id = str(notification["history_id"]).strip()
    except Exception:
        return {"ok": True}

    repo = _get_mail_repo(request, settings, mongo_db)
    accounts = list(
        mongo_db["mailbox_accounts"].find(
            {
                "email": email_address,
                "status": {"$in": ["connected", "active", "pending_initial_sync", "syncing"]},
            }
        )
    )
    for acc in accounts:
        if acc.get("sync_enabled") is False:
            continue
        account_id = str(acc.get("id") or acc.get("_id"))
        repo.enqueue_sync_job(
            user_id=str(acc["user_id"]),
            mailbox_account_id=account_id,
            job_type="history_sync",
            payload={"history_id": history_id},
            priority=20,
        )

    # Record deduplication only after every mailbox has durable pending work.
    # Concurrent deliveries may increment the work generation twice; replay is safe.
    if message_id:
        mongo_db["mail_webhook_events"].update_one(
            {"_id": message_id},
            {"$set": {"id": message_id, "received_at": _utcnow(), "enqueued": True}},
            upsert=True,
        )

    return {"ok": True}


@router.get("/threads")
def list_threads(
    request: Request,
    account_id: str | None = None,
    label: str | None = None,
    category: str | None = None,
    folder: str | None = None,
    unread: bool | None = None,
    starred: bool | None = None,
    has_attachment: bool | None = None,
    sort: str = Query(default="newest"),
    cursor: str | None = None,
    limit: int = Query(default=25, ge=1, le=100),
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """List mail threads strictly scoped to the authenticated user."""
    user = _resolve_active_user(claims, conn)
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)

    result = repo.list_threads(
        user["user_id"],
        mailbox_account_id=account_id,
        folder=folder,
        category=None if (category and category.lower() == "all") else category,
        label_id=label,
        unread_only=bool(unread),
        starred_only=bool(starred),
        has_attachments=bool(has_attachment),
        sort=sort,
        cursor=cursor,
        limit=limit,
    )
    return {
        "threads": [_serialize_doc(t) for t in result["items"]],
        "next_cursor": result["next_cursor"],
        "unread_counts": result.get("unread_counts", {}),
    }


@router.get("/threads/{thread_id}")
def get_thread_detail(
    thread_id: str,
    request: Request,
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Fetch a thread and its messages strictly owned by the authenticated user."""
    user = _resolve_active_user(claims, conn)
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)

    detail = repo.get_thread_with_messages(user["user_id"], thread_id)
    if detail is None:
        raise _error_response(
            status.HTTP_404_NOT_FOUND,
            "THREAD_NOT_FOUND",
            "Thread not found",
        )
    return {
        "thread": _serialize_doc(detail["thread"]),
        "messages": [_serialize_doc(m) for m in detail["messages"]],
    }


def _build_remote_thread_summary(
    *,
    user_id: str,
    account_id: str,
    ext_thread_id: str,
    meta_msg: dict[str, Any],
) -> dict[str, Any]:
    payload = meta_msg.get("payload") if isinstance(meta_msg.get("payload"), dict) else {}
    raw_headers = payload.get("headers") if isinstance(payload.get("headers"), list) else []
    headers: dict[str, str] = {}
    for entry in raw_headers:
        if isinstance(entry, dict) and entry.get("name"):
            headers[str(entry["name"]).strip().lower()] = str(entry.get("value") or "")
    label_ids = [str(lbl) for lbl in (meta_msg.get("labelIds") or []) if lbl]
    internal_ms = meta_msg.get("internalDate")
    last_message_at = _utcnow()
    if internal_ms is not None:
        with contextlib.suppress(TypeError, ValueError):
            last_message_at = datetime.fromtimestamp(int(internal_ms) / 1000.0, tz=UTC)
    from_raw = headers.get("from", "")
    parsed_name, parsed_email = parseaddr(from_raw)
    participants = (
        [{"name": parsed_name, "email": parsed_email.lower()}] if parsed_email else []
    )
    return {
        "id": ext_thread_id,
        "external_thread_id": ext_thread_id,
        "user_id": user_id,
        "mailbox_account_id": account_id,
        "subject": headers.get("subject", ""),
        "snippet": str(meta_msg.get("snippet") or ""),
        "participants": participants,
        "participant_emails": [p["email"] for p in participants],
        "label_ids": label_ids,
        "is_unread": "UNREAD" in label_ids,
        "is_starred": "STARRED" in label_ids,
        "has_attachments": False,
        "last_message_at": last_message_at,
    }


def _thread_matches_search_filters(
    thread: dict[str, Any],
    *,
    folder: str | None,
    has_attachment: bool | None,
    from_email: str | None,
) -> bool:
    if folder:
        norm_folder = folder.strip().lower()
        folders = [str(f).lower() for f in (thread.get("folders") or [])]
        if norm_folder in {"trash", "spam"}:
            if norm_folder not in folders:
                return False
        elif folders and (norm_folder not in folders or "trash" in folders or "spam" in folders):
            return False
    if has_attachment and not thread.get("has_attachments"):
        return False
    if from_email and from_email.strip():
        needle = from_email.strip().lower()
        emails = [str(e).lower() for e in (thread.get("participant_emails") or [])]
        names = [
            str(p.get("name") or "").lower()
            for p in (thread.get("participants") or [])
            if isinstance(p, dict)
        ]
        if not any(needle in e for e in emails) and not any(needle in n for n in names):
            return False
    return True


def _search_remote_gmail_threads(
    repo: MailRepository,
    mongo_db: Any,
    settings: Settings,
    *,
    user_id: str,
    query: str,
    account_id: str | None,
    folder: str | None,
    has_attachment: bool | None,
    from_email: str | None,
    limit: int,
) -> list[dict[str, Any]]:
    gmail_parts = [query.strip()]
    lower_q = query.lower()
    if has_attachment and "has:attachment" not in lower_q:
        gmail_parts.append("has:attachment")
    if from_email and from_email.strip() and "from:" not in lower_q:
        gmail_parts.append(f"from:{from_email.strip()}")
    gmail_query = " ".join(part for part in gmail_parts if part)

    if account_id:
        acc = _require_owned_mailbox(repo, user_id, account_id)
        accounts = (
            [acc]
            if acc.get("status") in {"connected", "active", None} and not acc.get("needs_reauth")
            else []
        )
    else:
        accounts = [
            acc
            for acc in repo.list_user_mailboxes(user_id)
            if acc.get("status") in {"connected", "active", None} and not acc.get("needs_reauth")
        ]

    results: list[dict[str, Any]] = []
    seen_thread_keys: set[tuple[str, str]] = set()
    for acc in accounts:
        acc_id = str(acc.get("id") or acc.get("_id") or "")
        if not acc_id:
            continue
        try:
            listing = _call_gmail_with_refresh(
                repo,
                settings,
                user_id,
                acc_id,
                lambda token: _gmail_list_messages(token, query=gmail_query, max_results=limit),
            )
        except Exception as exc:
            logger.warning("Remote Gmail search failed for account=%s: %s", acc_id, exc)
            continue

        refs = listing.get("messages") if isinstance(listing, dict) else None
        if not isinstance(refs, list) or not refs:
            continue

        ordered_pairs: list[tuple[str, str]] = []
        ext_thread_ids: list[str] = []
        for ref in refs:
            if not isinstance(ref, dict):
                continue
            ext_tid = str(ref.get("threadId") or ref.get("id") or "").strip()
            msg_id = str(ref.get("id") or "").strip()
            if not ext_tid:
                continue
            key = (acc_id, ext_tid)
            if key in seen_thread_keys:
                continue
            seen_thread_keys.add(key)
            ordered_pairs.append((ext_tid, msg_id))
            ext_thread_ids.append(ext_tid)

        if not ext_thread_ids:
            continue

        cached_docs = list(
            mongo_db["mail_threads"].find(
                {
                    "user_id": user_id,
                    "mailbox_account_id": acc_id,
                    "$or": [
                        {"external_thread_id": {"$in": ext_thread_ids}},
                        {"id": {"$in": ext_thread_ids}},
                    ],
                }
            )
        )
        by_ext_id: dict[str, dict[str, Any]] = {}
        for doc in cached_docs:
            ext_key = str(doc.get("external_thread_id") or doc.get("id") or "")
            if ext_key:
                by_ext_id[ext_key] = doc
            doc_id = str(doc.get("id") or "")
            if doc_id:
                by_ext_id[doc_id] = doc

        for ext_tid, msg_id in ordered_pairs:
            matched_doc = by_ext_id.get(ext_tid)
            if matched_doc is not None:
                if _thread_matches_search_filters(
                    matched_doc,
                    folder=folder,
                    has_attachment=has_attachment,
                    from_email=from_email,
                ):
                    results.append(matched_doc)
            elif msg_id:
                meta_msg: dict[str, Any] | None = None
                with contextlib.suppress(Exception):
                    meta_msg = _call_gmail_with_refresh(
                        repo,
                        settings,
                        user_id,
                        acc_id,
                        lambda token, mid=msg_id: _gmail_get_message(
                            token, mid, format="metadata"
                        ),
                    )
                if isinstance(meta_msg, dict) and meta_msg:
                    summary = _build_remote_thread_summary(
                        user_id=user_id,
                        account_id=acc_id,
                        ext_thread_id=ext_tid,
                        meta_msg=meta_msg,
                    )
                    if _thread_matches_search_filters(
                        summary,
                        folder=folder,
                        has_attachment=has_attachment,
                        from_email=from_email,
                    ):
                        results.append(summary)
            if len(results) >= limit:
                return results[:limit]

    return results[:limit]


@router.get("/search")
def search_threads(
    request: Request,
    q: str = Query(default="", max_length=300),
    account_id: str | None = None,
    folder: str | None = None,
    mode: str = Query(default="cached"),
    has_attachment: bool | None = None,
    from_email: str | None = None,
    sort: str = Query(default="newest"),
    cursor: str | None = None,
    limit: int = Query(default=25, ge=1, le=100),
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Search user-owned mail threads by query operators and text."""
    user = _resolve_active_user(claims, conn)
    user_id = user["user_id"]
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)

    if mode.strip().lower() == "gmail" and q.strip():
        remote_threads = _search_remote_gmail_threads(
            repo,
            mongo_db,
            settings,
            user_id=user_id,
            query=q,
            account_id=account_id,
            folder=folder,
            has_attachment=has_attachment,
            from_email=from_email,
            limit=limit,
        )
        if remote_threads:
            return {
                "threads": [_serialize_doc(t) for t in remote_threads],
                "next_cursor": None,
            }

    result = repo.search_cached_threads(
        user_id,
        q,
        mailbox_account_id=account_id,
        folder=folder,
        has_attachment=has_attachment,
        from_email=from_email,
        sort=sort,
        cursor=cursor,
        limit=limit,
    )
    return {
        "threads": [_serialize_doc(t) for t in result["items"]],
        "next_cursor": result["next_cursor"],
    }


@router.post("/threads/batch")
def batch_mutate_threads(
    payload: BatchThreadsRequest,
    request: Request,
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Apply batch thread mutations (archive/read/star/trash/snooze/labels) in Gmail + MongoDB."""
    user = _resolve_active_user(claims, conn)
    user_id = user["user_id"]
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)

    if payload.action in {"add_label", "remove_label"} and not payload.label_id:
        raise _error_response(
            status.HTTP_400_BAD_REQUEST,
            "MISSING_LABEL_ID",
            "label_id is required for add_label/remove_label actions",
        )
    if payload.action == "snooze" and payload.snooze_until is None:
        raise _error_response(
            status.HTTP_400_BAD_REQUEST,
            "MISSING_SNOOZE_UNTIL",
            "snooze_until is required for snooze action",
        )

    owned_threads: list[dict[str, Any]] = []
    for tid in payload.thread_ids:
        thread = mongo_db["mail_threads"].find_one({"id": tid, "user_id": user_id})
        if thread is None:
            raise _error_response(
                status.HTTP_404_NOT_FOUND,
                "THREAD_NOT_FOUND",
                f"Thread {tid} not found",
            )
        owned_threads.append(thread)

    # Best-effort sync to Gmail API per thread.
    if payload.action != "snooze":
        for thread in owned_threads:
            account_id = str(thread.get("mailbox_account_id") or "")
            gmail_tid = str(thread.get("external_thread_id") or thread.get("id") or "")
            if account_id and gmail_tid:
                try:
                    _call_gmail_with_refresh(
                        repo,
                        settings,
                        user_id,
                        account_id,
                        lambda token, tid=gmail_tid: gmail_client.modify_thread_labels(
                            token,
                            thread_id=tid,
                            action=payload.action,
                            label_id=payload.label_id,
                        ),
                    )
                except Exception as exc:
                    logger.warning(
                        "Best-effort Gmail mutation skipped for account=%s thread=%s: %s",
                        account_id,
                        gmail_tid,
                        exc,
                    )

    if payload.action == "snooze":
        snooze_dt = payload.snooze_until
        if snooze_dt and snooze_dt.tzinfo is None:
            snooze_dt = snooze_dt.replace(tzinfo=UTC)
        now = _utcnow()
        for tid in payload.thread_ids:
            mongo_db["mail_threads"].update_one(
                {"id": tid, "user_id": user_id},
                {
                    "$set": {"snoozed_until": snooze_dt, "updated_at": now},
                    "$addToSet": {"folders": "snoozed"},
                },
            )
        updated_count = len(owned_threads)
    else:
        try:
            res = repo.apply_thread_batch_action(
                user_id,
                payload.thread_ids,
                action=payload.action,
                label_id=payload.label_id,
            )
        except MailRepositoryError as exc:
            raise _error_response(status.HTTP_400_BAD_REQUEST, exc.code, exc.message) from exc
        updated_count = int(res["updated_count"])

    _emit_user_event(
        repo,
        user_id,
        "threads_updated",
        payload={"thread_ids": payload.thread_ids, "action": payload.action},
    )
    return {"ok": True, "updated_count": updated_count}


def _serialize_label(doc: dict[str, Any]) -> dict[str, Any]:
    out = _serialize_doc(doc) or {}
    unread = out.get("threads_unread") or out.get("messages_unread") or 0
    total = out.get("threads_total") or out.get("messages_total") or 0
    if "unread_count" not in out:
        out["unread_count"] = int(unread)
    if "total_count" not in out:
        out["total_count"] = int(total)
    return out


@router.get("/labels")
def list_labels(
    request: Request,
    account_id: str | None = None,
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """List synced Gmail labels scoped to the authenticated user."""
    user = _resolve_active_user(claims, conn)
    user_id = user["user_id"]
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)
    cache_key = f"{user_id}:{account_id or 'all'}"
    cached = labels_cache.get(cache_key)
    if isinstance(cached, list):
        return {"labels": [dict(lbl) for lbl in cached]}
    labels = repo.list_labels(user_id, mailbox_account_id=account_id)
    serialized = [_serialize_label(lbl) for lbl in labels]
    labels_cache.set(cache_key, [dict(lbl) for lbl in serialized])
    return {"labels": serialized}


@router.post("/attachments/upload", status_code=status.HTTP_201_CREATED)
async def upload_attachment(
    request: Request,
    file: UploadFile = File(...),
    account_id: str | None = Form(default=None),
    draft_id: str | None = Form(default=None),
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Upload and validate an attachment into GridFS `mail_attachment_blobs`."""
    user = _resolve_active_user(claims, conn)
    user_id = user["user_id"]
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)

    if account_id:
        _require_owned_mailbox(repo, user_id, account_id)

    max_bytes = int(getattr(settings, "attachment_max_bytes", DEFAULT_ATTACHMENT_MAX_BYTES))
    raw_bytes = await file.read(max_bytes + 1)
    if len(raw_bytes) == 0:
        raise _error_response(
            status.HTTP_400_BAD_REQUEST,
            "EMPTY_ATTACHMENT",
            "Attachment file must not be empty",
        )
    if len(raw_bytes) > max_bytes:
        raise _error_response(
            status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            "ATTACHMENT_TOO_LARGE",
            f"Attachment exceeds maximum allowed size of {max_bytes} bytes",
        )

    safe_name = _sanitize_filename(file.filename)
    detected_mime = _detect_and_validate_attachment(
        raw_bytes,
        filename=safe_name,
        declared_content_type=file.content_type,
    )
    sha256_hex = hashlib.sha256(raw_bytes).hexdigest()

    if repo._gridfs_bucket is None:
        raise _error_response(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "STORAGE_UNAVAILABLE",
            "Attachment GridFS storage is unavailable",
        )

    attachment_id = str(uuid.uuid4())
    gridfs_file_id = repo.store_attachment_blob(
        filename=safe_name,
        content=raw_bytes,
        content_type=detected_mime,
        metadata={
            "user_id": user_id,
            "attachment_id": attachment_id,
            "sha256": sha256_hex,
        },
    )

    scan_mode = str(getattr(settings, "attachment_scan_mode", "disabled")).strip().lower()
    scan_status = "clean" if scan_mode == "disabled" else "pending"
    now = _utcnow()
    doc = {
        "id": attachment_id,
        "attachment_id": attachment_id,
        "user_id": user_id,
        "mailbox_account_id": account_id,
        "account_id": account_id,
        "draft_id": draft_id,
        "filename": safe_name,
        "mime_type": detected_mime,
        "content_type": detected_mime,
        "size_bytes": len(raw_bytes),
        "sha256": sha256_hex,
        "gridfs_file_id": gridfs_file_id,
        "gridfs_id": gridfs_file_id,
        "scan_status": scan_status,
        "created_at": now,
    }
    mongo_db["mail_attachments"].insert_one(doc)
    if draft_id:
        draft_doc = repo.get_draft(user_id, draft_id)
        if draft_doc is None:
            raise _error_response(
                status.HTTP_404_NOT_FOUND,
                "DRAFT_NOT_FOUND",
                "Draft not found",
            )
        mongo_db["mail_draft_attachments"].insert_one(dict(doc))
        mongo_db["mail_drafts"].update_one(
            {"user_id": user_id, "id": draft_id},
            {"$addToSet": {"attachment_ids": attachment_id}, "$set": {"updated_at": now}},
        )

    return {"attachment": _serialize_doc(doc)}


def _serve_incoming_attachment_part(
    *,
    repo: MailRepository,
    mongo_db: Any,
    settings: Settings,
    user_id: str,
    mailbox_account_id: str,
    gmail_message_id: str,
    part_id: str,
    cache_control: str = "private, max-age=3600",
) -> Response:
    _require_owned_mailbox(repo, user_id, mailbox_account_id)

    part_cache_key = f"{user_id}:part:{mailbox_account_id}:{gmail_message_id}:{part_id}"
    cached_entry = attachment_blob_cache.get(part_cache_key)
    if isinstance(cached_entry, tuple) and len(cached_entry) == 4:
        cached_bytes, cached_mime, cached_name, cached_inline = cached_entry
        disp_kind = (
            "inline"
            if cached_inline
            and str(cached_mime).startswith("image/")
            and cached_mime != "image/svg+xml"
            else "attachment"
        )
        return Response(
            content=cached_bytes,
            media_type=cached_mime,
            headers={
                "Cache-Control": cache_control,
                "X-Content-Type-Options": "nosniff",
                "Content-Disposition": f'{disp_kind}; filename="{cached_name}"',
            },
        )

    msg_doc = mongo_db["mail_messages"].find_one(
        {
            "user_id": user_id,
            "mailbox_account_id": mailbox_account_id,
            "$or": [
                {"external_message_id": gmail_message_id},
                {"gmail_message_id": gmail_message_id},
                {"id": gmail_message_id},
            ],
        }
    )
    resolved_gmail_msg_id = gmail_message_id
    att_meta: dict[str, Any] | None = None
    if isinstance(msg_doc, dict):
        resolved_gmail_msg_id = str(
            msg_doc.get("external_message_id")
            or msg_doc.get("gmail_message_id")
            or gmail_message_id
        )
        for item in msg_doc.get("attachments") or []:
            if isinstance(item, dict) and str(item.get("part_id") or "") == part_id:
                att_meta = item
                break

    if att_meta is not None:
        scan_status = att_meta.get("scan_status")
        if scan_status in {"infected", "quarantined"}:
            raise _error_response(
                status.HTTP_403_FORBIDDEN,
                "ATTACHMENT_BLOCKED",
                "Attachment failed security scan",
            )
        if scan_status == "pending":
            raise _error_response(
                status.HTTP_409_CONFLICT,
                "ATTACHMENT_SCAN_PENDING",
                "Attachment security scan is still pending",
            )

    content_bytes: bytes | None = None
    media_type = str(
        (att_meta or {}).get("mime_type")
        or (att_meta or {}).get("content_type")
        or "application/octet-stream"
    )
    raw_filename = (att_meta or {}).get("filename")
    is_inline = bool((att_meta or {}).get("is_inline"))

    cached_meta = repo.get_incoming_attachment_cache(
        user_id, mailbox_account_id, resolved_gmail_msg_id, part_id
    )
    if cached_meta is None and resolved_gmail_msg_id != gmail_message_id:
        cached_meta = repo.get_incoming_attachment_cache(
            user_id, mailbox_account_id, gmail_message_id, part_id
        )
    if cached_meta is not None:
        blob_id = cached_meta.get("gridfs_file_id") or cached_meta.get("gridfs_id")
        if blob_id is not None and repo._gridfs_bucket is not None:
            with contextlib.suppress(Exception):
                stream = repo.open_attachment_blob(blob_id)
                content_bytes = stream.read()
                media_type = str(cached_meta.get("mime_type") or media_type)
                raw_filename = cached_meta.get("filename") or raw_filename

    if content_bytes is None:
        try:
            raw_msg = _call_gmail_with_refresh(
                repo,
                settings,
                user_id,
                mailbox_account_id,
                lambda token: _gmail_get_message(token, resolved_gmail_msg_id, format="raw"),
            )
        except (mail_oauth.GmailOAuthError, gmail_client.GmailUnauthorizedError) as exc:
            raise _error_response(
                status.HTTP_409_CONFLICT,
                "MAILBOX_NEEDS_REAUTH",
                "Mailbox needs re-authentication before fetching attachments",
            ) from exc
        except gmail_client.GmailNotFoundError as exc:
            raise _error_response(
                status.HTTP_404_NOT_FOUND,
                "ATTACHMENT_NOT_FOUND",
                "Message or attachment not found in Gmail",
            ) from exc
        except gmail_client.GmailApiError as exc:
            raise _error_response(
                status.HTTP_502_BAD_GATEWAY,
                "GMAIL_UPSTREAM_ERROR",
                "Failed to fetch message from Gmail",
            ) from exc

        raw_b64 = str((raw_msg or {}).get("raw") or "")
        if not raw_b64.strip():
            raise _error_response(
                status.HTTP_404_NOT_FOUND,
                "ATTACHMENT_BLOB_NOT_FOUND",
                "Gmail raw message payload is empty",
            )
        raw_bytes = gmail_client.decode_gmail_raw_message(raw_b64)
        extracted = mime_parser.extract_attachment_payload(raw_bytes, part_id)
        if extracted is None:
            raise _error_response(
                status.HTTP_404_NOT_FOUND,
                "ATTACHMENT_NOT_FOUND",
                "Attachment part not found in message",
            )
        content_bytes, parsed_mime, parsed_filename = extracted
        media_type = parsed_mime or media_type
        raw_filename = parsed_filename or raw_filename
        if att_meta is None:
            with contextlib.suppress(Exception):
                parsed_msg = mime_parser.parse_raw_rfc822(raw_bytes)
                for desc in parsed_msg.attachments:
                    if str(desc.get("part_id") or "") == part_id:
                        is_inline = bool(desc.get("is_inline"))
                        break

        if repo._gridfs_bucket is not None and isinstance(content_bytes, bytes):
            safe_store_name = _sanitize_filename(raw_filename)
            with contextlib.suppress(Exception):
                stored_id = repo.store_attachment_blob(
                    filename=safe_store_name,
                    content=content_bytes,
                    content_type=media_type,
                    metadata={
                        "user_id": user_id,
                        "mailbox_account_id": mailbox_account_id,
                        "gmail_message_id": resolved_gmail_msg_id,
                        "part_id": part_id,
                    },
                )
                repo.register_incoming_attachment_cache(
                    user_id=user_id,
                    mailbox_account_id=mailbox_account_id,
                    message_id=resolved_gmail_msg_id,
                    attachment_id=part_id,
                    gridfs_file_id=stored_id,
                    filename=safe_store_name,
                    mime_type=media_type,
                    size_bytes=len(content_bytes),
                    sha256=hashlib.sha256(content_bytes).hexdigest(),
                    ttl_hours=24 * 7,
                )

    safe_filename = _sanitize_filename(raw_filename)
    if len(content_bytes) <= MAX_CACHED_ATTACHMENT_BYTES:
        attachment_blob_cache.set(
            part_cache_key,
            (content_bytes, media_type, safe_filename, is_inline),
        )

    disp_kind = (
        "inline"
        if is_inline and media_type.startswith("image/") and media_type != "image/svg+xml"
        else "attachment"
    )
    return Response(
        content=content_bytes,
        media_type=media_type,
        headers={
            "Cache-Control": cache_control,
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": f'{disp_kind}; filename="{safe_filename}"',
        },
    )


@router.get("/attachments/{mailbox_account_id}/{gmail_message_id}/{part_id}")
def download_incoming_attachment_part(
    mailbox_account_id: str,
    gmail_message_id: str,
    part_id: str,
    request: Request,
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> Response:
    """Download or inline-serve an incoming message attachment/CID part by message & part ID."""
    user = _resolve_active_user(claims, conn)
    user_id = user["user_id"]
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)
    return _serve_incoming_attachment_part(
        repo=repo,
        mongo_db=mongo_db,
        settings=settings,
        user_id=user_id,
        mailbox_account_id=mailbox_account_id,
        gmail_message_id=gmail_message_id,
        part_id=part_id,
        cache_control="private, max-age=3600",
    )


@router.get("/attachments/{attachment_id}")
def download_attachment(
    attachment_id: str,
    request: Request,
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> Response:
    """Download a user-owned attachment from GridFS cache or on-demand from Gmail."""
    user = _resolve_active_user(claims, conn)
    user_id = user["user_id"]
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)

    col_name, att = _find_attachment_record(mongo_db, user_id=user_id, attachment_id=attachment_id)
    if att is None:
        if ":" in attachment_id:
            msg_id_part, part_id = attachment_id.split(":", 1)
            msg_doc = mongo_db["mail_messages"].find_one(
                {
                    "user_id": user_id,
                    "$or": [
                        {"external_message_id": msg_id_part},
                        {"gmail_message_id": msg_id_part},
                        {"id": msg_id_part},
                    ],
                }
            )
            if isinstance(msg_doc, dict) and msg_doc.get("mailbox_account_id"):
                return _serve_incoming_attachment_part(
                    repo=repo,
                    mongo_db=mongo_db,
                    settings=settings,
                    user_id=user_id,
                    mailbox_account_id=str(msg_doc["mailbox_account_id"]),
                    gmail_message_id=str(
                        msg_doc.get("external_message_id")
                        or msg_doc.get("gmail_message_id")
                        or msg_id_part
                    ),
                    part_id=part_id,
                    cache_control="private, no-store",
                )
        raise _error_response(
            status.HTTP_404_NOT_FOUND,
            "ATTACHMENT_NOT_FOUND",
            "Attachment not found",
        )

    scan_status = att.get("scan_status")
    if scan_status in {"infected", "quarantined"}:
        raise _error_response(
            status.HTTP_403_FORBIDDEN,
            "ATTACHMENT_BLOCKED",
            "Attachment failed security scan",
        )
    if scan_status == "pending":
        raise _error_response(
            status.HTTP_409_CONFLICT,
            "ATTACHMENT_SCAN_PENDING",
            "Attachment security scan is still pending",
        )

    safe_filename = _sanitize_filename(att.get("filename"))
    media_type = str(att.get("mime_type") or att.get("content_type") or "application/octet-stream")
    att_cache_key = f"{user_id}:att:{attachment_id}"
    cached_bytes = attachment_blob_cache.get(att_cache_key)
    if isinstance(cached_bytes, bytes):
        return Response(
            content=cached_bytes,
            media_type=media_type,
            headers={
                "Cache-Control": "private, no-store",
                "X-Content-Type-Options": "nosniff",
                "Content-Disposition": f'attachment; filename="{safe_filename}"',
            },
        )

    blob_id = att.get("gridfs_file_id") or att.get("gridfs_id")
    content_bytes: bytes | None = None
    if blob_id is not None and repo._gridfs_bucket is not None:
        stream = repo.open_attachment_blob(blob_id)
        content_bytes = stream.read()
    elif (
        att.get("gmail_message_id")
        and att.get("gmail_attachment_id")
        and (att.get("mailbox_account_id") or att.get("account_id"))
    ):
        account_id = str(att.get("mailbox_account_id") or att.get("account_id"))
        try:
            content_bytes = _call_gmail_with_refresh(
                repo,
                settings,
                user_id,
                account_id,
                lambda token: gmail_client.get_message_attachment(
                    token,
                    message_id=str(att["gmail_message_id"]),
                    attachment_id=str(att["gmail_attachment_id"]),
                ),
            )
        except (mail_oauth.GmailOAuthError, gmail_client.GmailUnauthorizedError) as exc:
            raise _error_response(
                status.HTTP_409_CONFLICT,
                "MAILBOX_NEEDS_REAUTH",
                "Mailbox needs re-authentication before downloading attachments",
            ) from exc
        except gmail_client.GmailNotFoundError as exc:
            raise _error_response(
                status.HTTP_404_NOT_FOUND,
                "ATTACHMENT_BLOB_NOT_FOUND",
                "Attachment not found in Gmail",
            ) from exc
        except gmail_client.GmailApiError as exc:
            raise _error_response(
                status.HTTP_502_BAD_GATEWAY,
                "GMAIL_UPSTREAM_ERROR",
                "Failed to fetch attachment from Gmail",
            ) from exc
        if repo._gridfs_bucket is not None and isinstance(content_bytes, bytes):
            stored_id = repo.store_attachment_blob(
                filename=safe_filename,
                content=content_bytes,
                content_type=media_type,
                metadata={"user_id": user_id, "attachment_id": attachment_id},
            )
            expires_at = _utcnow() + timedelta(days=7)
            if col_name:
                mongo_db[col_name].update_one(
                    {"id": att.get("id", attachment_id), "user_id": user_id},
                    {
                        "$set": {
                            "gridfs_file_id": stored_id,
                            "gridfs_id": stored_id,
                            "expires_at": expires_at,
                        }
                    },
                )
            with contextlib.suppress(Exception):
                repo.register_incoming_attachment_cache(
                    user_id=user_id,
                    mailbox_account_id=account_id,
                    message_id=str(att["gmail_message_id"]),
                    attachment_id=str(att["gmail_attachment_id"]),
                    gridfs_file_id=stored_id,
                    filename=safe_filename,
                    mime_type=media_type,
                    size_bytes=len(content_bytes),
                    sha256=hashlib.sha256(content_bytes).hexdigest(),
                    ttl_hours=24 * 7,
                )

    if content_bytes is None:
        raise _error_response(
            status.HTTP_404_NOT_FOUND,
            "ATTACHMENT_BLOB_NOT_FOUND",
            "Attachment content unavailable",
        )

    if len(content_bytes) <= MAX_CACHED_ATTACHMENT_BYTES:
        attachment_blob_cache.set(att_cache_key, content_bytes)

    return Response(
        content=content_bytes,
        media_type=media_type,
        headers={
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": f'attachment; filename="{safe_filename}"',
        },
    )


@router.get("/drafts")
def list_drafts(
    request: Request,
    account_id: str | None = None,
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """List drafts strictly owned by the authenticated user."""
    user = _resolve_active_user(claims, conn)
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)
    drafts = repo.list_drafts(user["user_id"], mailbox_account_id=account_id)
    return {"drafts": [_serialize_doc(d) for d in drafts]}


@router.post("/drafts", status_code=status.HTTP_201_CREATED)
def create_draft(
    payload: CreateDraftRequest,
    request: Request,
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Create a new draft for an owned mailbox account."""
    user = _resolve_active_user(claims, conn)
    user_id = user["user_id"]
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)
    _require_owned_mailbox(repo, user_id, payload.account_id)

    for att_id in payload.attachment_ids:
        _, att = _find_attachment_record(mongo_db, user_id=user_id, attachment_id=att_id)
        if att is None:
            raise _error_response(
                status.HTTP_404_NOT_FOUND,
                "ATTACHMENT_NOT_FOUND",
                f"Attachment {att_id} not found",
            )

    draft = repo.create_draft(
        user_id=user_id,
        mailbox_account_id=payload.account_id,
        thread_id=payload.thread_id,
        reply_to_message_id=payload.in_reply_to,
        to_addrs=_normalize_addr_inputs(payload.to),
        cc_addrs=_normalize_addr_inputs(payload.cc),
        bcc_addrs=_normalize_addr_inputs(payload.bcc),
        subject=payload.subject,
        body_html=payload.body_html,
        body_text=payload.body_text,
        attachment_ids=payload.attachment_ids,
    )
    return {"draft": _serialize_doc(draft)}


@router.patch("/drafts/{draft_id}")
def update_draft(
    draft_id: str,
    payload: PatchDraftRequest,
    request: Request,
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Atomically update a draft using expected_revision; 409 REVISION_CONFLICT on mismatch."""
    user = _resolve_active_user(claims, conn)
    user_id = user["user_id"]
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)

    if payload.attachment_ids is not None:
        for att_id in payload.attachment_ids:
            _, att = _find_attachment_record(mongo_db, user_id=user_id, attachment_id=att_id)
            if att is None:
                raise _error_response(
                    status.HTTP_404_NOT_FOUND,
                    "ATTACHMENT_NOT_FOUND",
                    f"Attachment {att_id} not found",
                )

    updates: dict[str, Any] = {}
    if payload.to is not None:
        updates["to_addrs"] = _normalize_addr_inputs(payload.to)
    if payload.cc is not None:
        updates["cc_addrs"] = _normalize_addr_inputs(payload.cc)
    if payload.bcc is not None:
        updates["bcc_addrs"] = _normalize_addr_inputs(payload.bcc)
    if payload.subject is not None:
        updates["subject"] = payload.subject
    if payload.body_html is not None:
        updates["body_html"] = payload.body_html
    if payload.body_text is not None:
        updates["body_text"] = payload.body_text
    if payload.attachment_ids is not None:
        updates["attachment_ids"] = payload.attachment_ids

    try:
        updated = repo.update_draft_cas(
            user_id,
            draft_id,
            expected_revision=payload.expected_revision,
            updates=updates,
        )
    except DraftNotFoundError as exc:
        raise _error_response(status.HTTP_404_NOT_FOUND, exc.code, exc.message) from exc
    except DraftRevisionConflictError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": exc.code,
                "message": exc.message,
                "latest_draft": _serialize_doc(exc.latest_draft),
            },
        ) from exc

    return {"draft": _serialize_doc(updated)}


@router.delete("/drafts/{draft_id}")
def delete_draft(
    draft_id: str,
    request: Request,
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Delete a user-owned draft."""
    user = _resolve_active_user(claims, conn)
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)
    deleted = repo.discard_draft(user["user_id"], draft_id)
    if not deleted:
        raise _error_response(
            status.HTTP_404_NOT_FOUND,
            "DRAFT_NOT_FOUND",
            "Draft not found",
        )
    return {"ok": True, "deleted_draft_id": draft_id}


@router.post("/send", status_code=status.HTTP_202_ACCEPTED)
def enqueue_send_email(
    payload: SendEmailRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Enqueue an outbound email send job with Idempotency-Key, undo window, or UTC schedule."""
    user = _resolve_active_user(claims, conn)
    user_id = user["user_id"]
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)

    if not idempotency_key or not idempotency_key.strip():
        raise _error_response(
            status.HTTP_400_BAD_REQUEST,
            "MISSING_IDEMPOTENCY_KEY",
            "Idempotency-Key header is required",
        )
    clean_idem_key = idempotency_key.strip()
    payload_hash = hashlib.sha256(
        json.dumps(payload.model_dump(mode="json"), sort_keys=True).encode("utf-8")
    ).hexdigest()

    existing_job = mongo_db["mail_send_jobs"].find_one(
        {"user_id": user_id, "idempotency_key": clean_idem_key}
    )
    if existing_job is not None:
        existing_hash = (existing_job.get("payload") or {}).get("payload_hash")
        if existing_hash != payload_hash:
            raise _error_response(
                status.HTTP_409_CONFLICT,
                "IDEMPOTENCY_CONFLICT",
                "Idempotency-Key already used with a different payload",
            )
        return {"send_job": _serialize_doc(existing_job)}

    account = _require_owned_mailbox(repo, user_id, payload.account_id)
    if account.get("status") in {
        "needs_reauth",
        "reconnect_required",
        "disconnected",
    } or account.get("needs_reauth"):
        raise _error_response(
            status.HTTP_409_CONFLICT,
            "MAILBOX_NEEDS_REAUTH",
            "Mailbox must be connected and authenticated before sending",
        )

    if payload.draft_id:
        draft = repo.get_draft(user_id, payload.draft_id)
        if draft is None or draft.get("mailbox_account_id") != payload.account_id:
            raise _error_response(404, "DRAFT_NOT_FOUND", "Draft not found in this mailbox")

    def addresses(items: list[Any]) -> tuple[str, ...]:
        result = []
        for item in items:
            if not isinstance(item, (str, dict)):
                raise _error_response(422, "INVALID_RECIPIENT", "Invalid recipient")
            raw = item if isinstance(item, str) else item.get("email", "")
            name = "" if isinstance(item, str) else item.get("name", "")
            if any(c in str(raw) + str(name) for c in "\r\n"):
                raise _error_response(422, "INVALID_RECIPIENT", "Invalid recipient")
            parsed_name, email = parseaddr(str(raw))
            if not email or "@" not in email or any(c.isspace() for c in email):
                raise _error_response(422, "INVALID_RECIPIENT", "Invalid recipient")
            result.append(formataddr((str(name or parsed_name), email)))
        return tuple(result)

    try:
        command = SendCommand(
            sender=account["email"],
            to=addresses(payload.to),
            cc=addresses(payload.cc),
            bcc=addresses(payload.bcc),
            subject=payload.subject,
            text_body=payload.body_text,
            html_body=payload.body_html,
            rfc822_message_id=f"<{uuid.uuid4()}@mailox.me>",
            gmail_thread_id=payload.thread_id,
            in_reply_to=payload.in_reply_to,
            references=tuple(payload.references),
        )
    except ValueError as exc:
        raise _error_response(422, "INVALID_MAIL_HEADERS", "Invalid mail headers") from exc

    attachments = []
    for att_id in payload.attachment_ids:
        _, att = _find_attachment_record(mongo_db, user_id=user_id, attachment_id=att_id)
        if att is None or att.get("mailbox_account_id") not in (None, payload.account_id):
            raise _error_response(404, "ATTACHMENT_NOT_FOUND", "Attachment not found")
        if att.get("draft_id") and att.get("draft_id") != payload.draft_id:
            raise _error_response(
                409, "ATTACHMENT_DRAFT_MISMATCH", "Attachment belongs to another draft"
            )
        if att.get("scan_status") != "clean":
            raise _error_response(
                409, "ATTACHMENT_NOT_CLEAN", "Attachment is not approved for sending"
            )
        attachments.append(att)

    prefs = _get_cached_preferences(repo, user_id)
    now = _utcnow()

    scheduled_utc: datetime | None = None
    if payload.scheduled_at is not None:
        scheduled_utc = (
            payload.scheduled_at.astimezone(UTC)
            if payload.scheduled_at.tzinfo
            else payload.scheduled_at.replace(tzinfo=UTC)
        )

    undo_seconds = (
        payload.undo_window_seconds
        if payload.undo_window_seconds is not None
        else int(prefs.get("undo_send_seconds", DEFAULT_UNDO_SEND_SECONDS))
    )

    undo_expires_at: datetime | None = None
    if scheduled_utc is not None and scheduled_utc > now:
        job_status = "scheduled"
        send_at = scheduled_utc
    elif undo_seconds > 0:
        job_status = "undo_pending"
        undo_expires_at = now + timedelta(seconds=undo_seconds)
        send_at = undo_expires_at
    else:
        job_status = "queued"
        send_at = now

    try:
        job = repo.accept_send_command(
            command=command,
            attachments=attachments,
            user_id=user_id,
            mailbox_account_id=payload.account_id,
            idempotency_key=clean_idem_key,
            payload_hash=payload_hash,
            draft_id=payload.draft_id,
            status=job_status,
            send_at=send_at,
            undo_expires_at=undo_expires_at,
        )
    except MailRepositoryError as exc:
        raise _error_response(409, exc.code, exc.message) from exc
    _emit_user_event(
        repo,
        user_id,
        "send_job_created",
        mailbox_account_id=payload.account_id,
        payload={"job_id": job.get("id"), "status": job_status},
    )
    return {"send_job": _serialize_doc(job)}


@router.get("/send-jobs")
def list_send_jobs(
    request: Request,
    account_id: str | None = None,
    status_filter: str | None = Query(default=None, alias="status"),
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """List outbound send jobs scoped to the authenticated user."""
    user = _resolve_active_user(claims, conn)
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)
    jobs = repo.list_user_send_jobs(
        user["user_id"],
        statuses=status_filter.split(",") if status_filter else None,
    )
    if account_id:
        jobs = [j for j in jobs if j.get("mailbox_account_id") == account_id]
    return {"send_jobs": [_serialize_doc(j) for j in jobs]}


@router.post("/send-jobs/{job_id}/cancel")
def cancel_send_job(
    job_id: str,
    request: Request,
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Cancel a pending/scheduled/undo-window send job before worker dispatch."""
    user = _resolve_active_user(claims, conn)
    user_id = user["user_id"]
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)

    try:
        cancelled = repo.cancel_send_job(user_id, job_id)
    except SendJobNotFoundError as exc:
        raise _error_response(status.HTTP_404_NOT_FOUND, exc.code, exc.message) from exc
    except SendJobNotCancellableError as exc:
        raise _error_response(status.HTTP_409_CONFLICT, exc.code, exc.message) from exc

    _emit_user_event(
        repo,
        user_id,
        "send_job_cancelled",
        mailbox_account_id=cancelled.get("mailbox_account_id"),
        payload={"job_id": job_id},
    )
    return {"send_job": _serialize_doc(cancelled)}


@router.get("/preferences")
def get_preferences(
    request: Request,
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Return or initialize mail/AI preferences for the authenticated user."""
    user = _resolve_active_user(claims, conn)
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)
    prefs = _get_cached_preferences(repo, user["user_id"])
    return {"preferences": _serialize_doc(prefs)}


@router.patch("/preferences")
def update_preferences(
    payload: PatchPreferencesRequest,
    request: Request,
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Update mail and AI consent preferences for the authenticated user."""
    user = _resolve_active_user(claims, conn)
    user_id = user["user_id"]
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)

    updates = payload.model_dump(exclude_none=True)
    if "default_account_id" in updates and updates["default_account_id"]:
        _require_owned_mailbox(repo, user_id, updates["default_account_id"])
    if "ai_consent_granted" in updates:
        updates["ai_consent_updated_at"] = _utcnow()

    updated = repo.update_preferences(user_id, updates)
    preferences_cache.delete(user_id)
    return {"preferences": _serialize_doc(updated)}


@contextlib.contextmanager
def _short_lived_db_conn(request: Request) -> Iterator[Any]:
    """Acquire a DB connection for pre-stream auth and release it before streaming starts."""
    overrides = getattr(request.app, "dependency_overrides", None) or {}
    provider = overrides.get(get_db_conn, get_db_conn)
    params = inspect.signature(provider).parameters
    result = provider(request) if "request" in params or len(params) >= 1 else provider()
    if inspect.isgenerator(result):
        exc_occurred = False
        try:
            conn = next(result)
        except StopIteration as exc:
            raise RuntimeError("DB dependency yielded no connection") from exc
        try:
            yield conn
        except BaseException as exc:
            exc_occurred = True
            with contextlib.suppress(StopIteration):
                result.throw(exc)
        finally:
            if not exc_occurred:
                with contextlib.suppress(StopIteration):
                    next(result)
            result.close()
    else:
        yield result


@router.get("/events")
def stream_mail_events(
    request: Request,
    account_id: str | None = None,
    last_event_id: str | None = Header(default=None, alias="Last-Event-ID"),
    max_polls: int | None = Query(default=None, ge=1, le=100),
    claims: dict[str, Any] = Depends(get_current_token_claims),
    settings: Settings = Depends(get_app_settings),
) -> StreamingResponse:
    """Server-Sent Events stream for real-time user-scoped mail updates."""
    with _short_lived_db_conn(request) as conn:
        user = _resolve_active_user(claims, conn)
    mongo_db = _require_mail_enabled(request, settings)
    repo = _get_mail_repo(request, settings, mongo_db)
    user_id = user["user_id"]

    stream = mail_sse.astream_mail_events(
        repo,
        user_id,
        account_id=account_id,
        last_event_id=last_event_id,
        is_disconnected=request.is_disconnected,
        max_polls=max_polls,
    )
    return StreamingResponse(
        stream,
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/metrics")
def get_mail_metrics(
    request: Request,
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Return strictly content-free operational counts and lag metrics for monitoring."""
    gmail_enabled = bool(getattr(settings, "gmail_sync_enabled", False))
    mongo_db = getattr(request.app.state, "mongo_db", None)

    if mongo_db is None:
        return {
            "gmail_sync_enabled": gmail_enabled,
            "mongo_connected": False,
            "accounts_total": 0,
            "accounts_connected": 0,
            "accounts_needs_reauth": 0,
            "sync_jobs_pending": 0,
            "sync_jobs_running": 0,
            "sync_jobs_failed": 0,
            "send_jobs_pending": 0,
            "send_jobs_sending": 0,
            "send_jobs_failed": 0,
            "oldest_pending_sync_job_lag_seconds": 0.0,
            "oldest_due_send_job_lag_seconds": 0.0,
        }

    repo = _get_mail_repo(request, settings, mongo_db)
    metrics = repo.get_operational_metrics()
    return {
        "gmail_sync_enabled": gmail_enabled,
        "mongo_connected": True,
        **metrics,
    }
