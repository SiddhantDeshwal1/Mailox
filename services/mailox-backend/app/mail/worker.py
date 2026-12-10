"""Background Gmail sync, watch renewal, reconciliation, and send worker."""

from __future__ import annotations

import contextlib
import inspect
import logging
import os
import signal
import socket
import threading
import time
import uuid
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

import httpx

from app.auth.oauth import OAuthProviderError
from app.config import Settings, load_settings, validate_runtime_settings
from app.mail.crypto import AesGcmTokenCipher
from app.mail.gmail_client import (
    GmailApiClient,
    GmailBadRequestError,
    GmailHistoryExpiredError,
    GmailNotFoundError,
    GmailQuotaError,
    GmailTransientError,
    GmailUnauthorizedError,
    decode_gmail_raw_message,
)
from app.mail.html_sanitizer import sanitize_email_html
from app.mail.mime_parser import (
    build_raw_rfc822,
    make_deterministic_message_id,
    parse_raw_rfc822,
)
from app.mail.mongo import (
    close_mongo_client,
    create_gridfs_bucket,
    create_mongo_client,
    get_database,
)
from app.mail.oauth import GmailReauthRequiredError, refresh_gmail_access_token

if TYPE_CHECKING:
    from app.mail.repository import MailRepository

logger = logging.getLogger(__name__)

_DEFAULT_MAX_SYNC_ATTEMPTS = 8
_DEFAULT_MAX_SEND_ATTEMPTS = 5
_DEFAULT_MAINTENANCE_INTERVAL_SECONDS = 60.0
_TOKEN_REFRESH_LEEWAY_SECONDS = 120


def make_claim_owner() -> str:
    """Return a unique worker identifier for sync/send lease ownership."""
    return f"{socket.gethostname()}:{os.getpid()}:{uuid.uuid4().hex[:8]}"


def _utcnow() -> datetime:
    return datetime.now(UTC)


def _as_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def _epoch_ms_to_utc(value: Any) -> datetime | None:
    if value is None or value == "":
        return None
    try:
        ms = int(value)
    except (TypeError, ValueError):
        return None
    return datetime.fromtimestamp(ms / 1000.0, tz=UTC)


def _build_token_cipher(settings: Settings) -> AesGcmTokenCipher:
    if hasattr(AesGcmTokenCipher, "from_settings"):
        return AesGcmTokenCipher.from_settings(settings)  # type: ignore[attr-defined]
    raw_key = (
        getattr(settings, "gmail_oauth_encryption_key", "")
        or getattr(settings, "mail_token_encryption_key", "")
        or getattr(settings, "gmail_token_encryption_key", "")
        or getattr(settings, "token_encryption_key", "")
        or getattr(settings, "mail_encryption_key", "")
    )
    if hasattr(AesGcmTokenCipher, "from_base64"):
        return AesGcmTokenCipher.from_base64(raw_key)  # type: ignore[attr-defined]
    return AesGcmTokenCipher(raw_key)


def _call_with_accepted_kwargs(func: Any, *args: Any, **kwargs: Any) -> Any:
    try:
        sig = inspect.signature(func)
    except (TypeError, ValueError):
        return func(*args, **kwargs)

    params = sig.parameters
    if any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values()):
        return func(*args, **kwargs)
    filtered = {k: v for k, v in kwargs.items() if k in params}
    return func(*args, **filtered)


def _extract_refresh_result(result: Any, now: datetime) -> tuple[str, datetime]:
    if isinstance(result, dict):
        token = str(result.get("access_token") or "")
        expires_at = _as_utc(result.get("expires_at"))
        if expires_at is None and result.get("expires_in") is not None:
            expires_at = now + timedelta(seconds=int(result["expires_in"]))
    else:
        token = str(getattr(result, "access_token", "") or "")
        expires_at = _as_utc(getattr(result, "expires_at", None))
        if expires_at is None and getattr(result, "expires_in", None) is not None:
            expires_at = now + timedelta(seconds=int(result.expires_in))
    if not token:
        raise GmailReauthRequiredError(
            "gmail_reauth_required",
            "OAuth refresh response missing access_token",
        )
    return token, expires_at or (now + timedelta(minutes=55))


def _call_refresh_token(
    settings: Settings,
    refresh_token: str,
    http_client: httpx.Client | None,
) -> Any:
    try:
        params = inspect.signature(refresh_gmail_access_token).parameters
    except (TypeError, ValueError):
        params = {}
    if "settings" in params:
        return refresh_gmail_access_token(
            settings,
            refresh_token=refresh_token,
            http_client=http_client,
        )
    return refresh_gmail_access_token(  # type: ignore[call-arg]
        settings.google_client_id,
        settings.google_client_secret,
        refresh_token,
        http_client=http_client,
    )


def _get_valid_access_token(
    repo: MailRepository,
    mailbox_account_id: str,
    settings: Settings,
    *,
    http_client: httpx.Client | None = None,
    force_refresh: bool = False,
) -> tuple[str, dict[str, Any]]:
    tokens = repo.get_decrypted_mailbox_tokens(mailbox_account_id)
    now = _utcnow()
    access_token = str(tokens.get("access_token") or "")
    expires_at = _as_utc(tokens.get("access_token_expires_at"))
    refresh_token = str(tokens.get("refresh_token") or "")
    user_id = str(tokens.get("user_id") or "")

    needs_refresh = (
        force_refresh
        or not access_token
        or expires_at is None
        or expires_at <= now + timedelta(seconds=_TOKEN_REFRESH_LEEWAY_SECONDS)
    )
    if needs_refresh:
        if not refresh_token:
            raise GmailReauthRequiredError(
                "gmail_reauth_required",
                "Mailbox missing refresh_token",
            )
        refreshed = _call_refresh_token(settings, refresh_token, http_client)
        new_token, new_expires_at = _extract_refresh_result(refreshed, now)
        repo.store_refreshed_access_token(
            mailbox_account_id,
            user_id,
            new_token,
            new_expires_at,
        )
        tokens["access_token"] = new_token
        tokens["access_token_expires_at"] = new_expires_at
        return new_token, tokens

    return access_token, tokens


def _execute_with_token_retry(
    repo: MailRepository,
    mailbox_account_id: str,
    settings: Settings,
    fn: Any,
    *,
    http_client: httpx.Client | None = None,
) -> Any:
    access_token, tokens = _get_valid_access_token(
        repo,
        mailbox_account_id,
        settings,
        http_client=http_client,
        force_refresh=False,
    )
    try:
        return fn(access_token, tokens)
    except GmailUnauthorizedError:
        logger.info("Gmail returned 401 for mailbox %s; refreshing OAuth token", mailbox_account_id)
        access_token, tokens = _get_valid_access_token(
            repo,
            mailbox_account_id,
            settings,
            http_client=http_client,
            force_refresh=True,
        )
        return fn(access_token, tokens)


def _sync_gmail_message(
    repo: MailRepository,
    gmail_client: GmailApiClient,
    access_token: str,
    mailbox_account_id: str,
    user_id: str,
    gmail_message_id: str,
) -> str | None:
    msg_payload = gmail_client.get_message(access_token, gmail_message_id, format="raw")
    raw_bytes = decode_gmail_raw_message(str(msg_payload.get("raw") or ""))
    parsed = parse_raw_rfc822(raw_bytes)

    resolved_msg_id = str(msg_payload.get("id") or gmail_message_id)
    resolved_thread_id = str(msg_payload.get("threadId") or resolved_msg_id)
    label_ids = [str(label) for label in (msg_payload.get("labelIds") or ()) if label]
    history_id = str(msg_payload.get("historyId") or "") or None
    internal_date = _epoch_ms_to_utc(msg_payload.get("internalDate")) or parsed.date or _utcnow()

    cid_url_map: dict[str, str] = {}
    for att in parsed.attachments:
        cid = att.get("cid")
        part_id = att.get("part_id")
        if isinstance(cid, str) and cid and isinstance(part_id, str) and part_id:
            cid_url_map[cid] = (
                f"/api/v1/mail/attachments/{mailbox_account_id}/{resolved_msg_id}/{part_id}"
            )

    sanitized_html, has_remote_images = sanitize_email_html(
        parsed.html_body,
        cid_url_map=cid_url_map,
        allow_remote_images=False,
    )

    snippet = str(msg_payload.get("snippet") or parsed.snippet or "")
    participants: list[dict[str, str]] = []
    seen_emails: set[str] = set()
    for addr in [*parsed.from_addresses, *parsed.to, *parsed.cc]:
        email_val = str(addr.get("email") or "").lower()
        if email_val and email_val not in seen_emails:
            seen_emails.add(email_val)
            participants.append(addr)

    message_doc: dict[str, Any] = {
        "gmail_message_id": resolved_msg_id,
        "gmail_thread_id": resolved_thread_id,
        "label_ids": label_ids,
        "history_id": history_id,
        "internal_date": internal_date,
        "snippet": snippet,
        "subject": parsed.subject,
        "from": parsed.from_addr,
        "from_addresses": parsed.from_addresses,
        "to": parsed.to,
        "cc": parsed.cc,
        "bcc": parsed.bcc,
        "reply_to": parsed.reply_to,
        "rfc822_message_id": parsed.message_id,
        "in_reply_to": parsed.in_reply_to,
        "references": parsed.references,
        "text_body": parsed.text_body,
        "html_body_sanitized": sanitized_html,
        "has_remote_images": has_remote_images,
        "attachments": parsed.attachments,
        "is_unread": "UNREAD" in label_ids,
        "is_starred": "STARRED" in label_ids,
        "is_draft": "DRAFT" in label_ids,
        "is_trashed": "TRASH" in label_ids,
        "is_spam": "SPAM" in label_ids,
    }
    thread_doc: dict[str, Any] = {
        "gmail_thread_id": resolved_thread_id,
        "subject": parsed.subject,
        "snippet": snippet,
        "last_message_at": internal_date,
        "label_ids": label_ids,
        "participants": participants,
    }
    repo.upsert_message_and_thread(mailbox_account_id, user_id, thread_doc, message_doc)
    return history_id


def _max_history_str(current: str | None, candidate: str | None) -> str | None:
    if not candidate:
        return current
    if not current:
        return str(candidate)
    try:
        return str(max(int(current), int(candidate)))
    except ValueError:
        return str(candidate)


def _run_full_window_sync(
    repo: MailRepository,
    gmail_client: GmailApiClient,
    access_token: str,
    mailbox_account_id: str,
    user_id: str,
    settings: Settings,
    *,
    is_rebuild: bool = False,
) -> dict[str, Any]:
    now = _utcnow()
    repo.update_mailbox_sync_status(mailbox_account_id, "syncing")

    labels = gmail_client.list_labels(access_token)
    repo.upsert_labels(mailbox_account_id, user_id, labels)

    sync_state = repo.get_sync_state(mailbox_account_id) or {}
    latest_history_id: str | None = (
        None
        if is_rebuild
        else (str(sync_state["history_id"]) if sync_state.get("history_id") else None)
    )
    watch_expiration: datetime | None = None
    if is_rebuild and settings.google_pubsub_topic:
        watch_resp = gmail_client.watch_mailbox(
            access_token,
            settings.google_pubsub_topic,
            label_ids=settings.gmail_watch_label_ids,
        )
        latest_history_id = _max_history_str(
            latest_history_id,
            str(watch_resp.get("historyId") or "") or None,
        )
        watch_expiration = _epoch_ms_to_utc(watch_resp.get("expiration"))

    query = f"newer_than:{settings.initial_sync_window_days}d"
    page_token: str | None = None
    synced_count = 0

    while True:
        listing = gmail_client.list_messages(
            access_token,
            q=query,
            page_token=page_token,
            max_results=100,
        )
        for ref in listing.get("messages") or ():
            msg_id = ref.get("id") if isinstance(ref, dict) else None
            if not msg_id:
                continue
            try:
                msg_history = _sync_gmail_message(
                    repo,
                    gmail_client,
                    access_token,
                    mailbox_account_id,
                    user_id,
                    str(msg_id),
                )
                latest_history_id = _max_history_str(latest_history_id, msg_history)
                synced_count += 1
            except GmailNotFoundError:
                continue

        page_token = listing.get("nextPageToken")
        if not page_token:
            break

    completed_at = _utcnow()
    repo.update_sync_state(
        mailbox_account_id,
        user_id,
        history_id=latest_history_id,
        watch_expiration=watch_expiration,
        keep_older_history_id=False,
        last_full_rebuild_at=completed_at,
        last_reconcile_at=completed_at if is_rebuild else None,
    )
    repo.update_mailbox_sync_status(mailbox_account_id, "active", last_synced_at=completed_at)
    repo.emit_event(
        user_id,
        mailbox_account_id,
        "mailbox.synced",
        {
            "mode": "full_rebuild" if is_rebuild else "initial_sync",
            "synced_messages": synced_count,
            "window_days": settings.initial_sync_window_days,
            "synced_at": now.isoformat(),
        },
    )
    return {"synced_messages": synced_count, "history_id": latest_history_id}


def _run_history_sync(
    repo: MailRepository,
    gmail_client: GmailApiClient,
    access_token: str,
    mailbox_account_id: str,
    user_id: str,
    settings: Settings,
    *,
    payload: dict[str, Any] | None = None,
    mark_reconcile: bool = False,
) -> dict[str, Any]:
    sync_state = repo.get_sync_state(mailbox_account_id) or {}
    start_history_id = sync_state.get("history_id") or (payload or {}).get("history_id")
    if not start_history_id:
        return _run_full_window_sync(
            repo,
            gmail_client,
            access_token,
            mailbox_account_id,
            user_id,
            settings,
            is_rebuild=mark_reconcile,
        )

    latest_history_id = str(start_history_id)
    changed_ids: set[str] = set()
    deleted_ids: set[str] = set()
    page_token: str | None = None

    try:
        while True:
            history_resp = gmail_client.list_history(
                access_token,
                start_history_id=str(start_history_id),
                page_token=page_token,
                max_results=500,
            )
            if history_resp.get("historyId"):
                latest_history_id = (
                    _max_history_str(latest_history_id, str(history_resp["historyId"]))
                    or latest_history_id
                )

            for record in history_resp.get("history") or ():
                if not isinstance(record, dict):
                    continue
                for added in record.get("messagesAdded") or ():
                    msg = added.get("message") if isinstance(added, dict) else None
                    if isinstance(msg, dict) and msg.get("id"):
                        msg_id = str(msg["id"])
                        changed_ids.add(msg_id)
                        deleted_ids.discard(msg_id)
                for label_change_key in ("labelsAdded", "labelsRemoved"):
                    for item in record.get(label_change_key) or ():
                        msg = item.get("message") if isinstance(item, dict) else None
                        if isinstance(msg, dict) and msg.get("id"):
                            changed_ids.add(str(msg["id"]))
                for deleted in record.get("messagesDeleted") or ():
                    msg = deleted.get("message") if isinstance(deleted, dict) else None
                    if isinstance(msg, dict) and msg.get("id"):
                        msg_id = str(msg["id"])
                        deleted_ids.add(msg_id)
                        changed_ids.discard(msg_id)

            page_token = history_resp.get("nextPageToken")
            if not page_token:
                break
    except GmailHistoryExpiredError:
        logger.warning(
            "Gmail historyId=%s expired (404) for mailbox %s; rebuilding %sd window",
            start_history_id,
            mailbox_account_id,
            settings.initial_sync_window_days,
        )
        return _run_full_window_sync(
            repo,
            gmail_client,
            access_token,
            mailbox_account_id,
            user_id,
            settings,
            is_rebuild=True,
        )

    synced_count = 0
    for msg_id in changed_ids:
        try:
            msg_history = _sync_gmail_message(
                repo,
                gmail_client,
                access_token,
                mailbox_account_id,
                user_id,
                msg_id,
            )
            latest_history_id = (
                _max_history_str(latest_history_id, msg_history) or latest_history_id
            )
            synced_count += 1
        except GmailNotFoundError:
            deleted_ids.add(msg_id)

    for deleted_id in deleted_ids:
        if hasattr(repo, "delete_message"):
            repo.delete_message(mailbox_account_id, deleted_id)  # type: ignore[attr-defined]
        elif hasattr(repo, "mark_message_deleted"):
            repo.mark_message_deleted(mailbox_account_id, deleted_id)  # type: ignore[attr-defined]

    now = _utcnow()
    repo.update_sync_state(
        mailbox_account_id,
        user_id,
        history_id=latest_history_id,
        keep_older_history_id=False,
        last_reconcile_at=now if mark_reconcile else None,
    )
    repo.update_mailbox_sync_status(mailbox_account_id, "active", last_synced_at=now)
    if synced_count > 0 or deleted_ids:
        repo.emit_event(
            user_id,
            mailbox_account_id,
            "mail.updated",
            {
                "synced_messages": synced_count,
                "deleted_messages": len(deleted_ids),
                "history_id": latest_history_id,
            },
        )
    return {
        "synced_messages": synced_count,
        "deleted_messages": len(deleted_ids),
        "history_id": latest_history_id,
    }


def _run_watch_setup_or_renew(
    repo: MailRepository,
    gmail_client: GmailApiClient,
    access_token: str,
    mailbox_account_id: str,
    user_id: str,
    settings: Settings,
    *,
    enqueue_initial_sync: bool,
) -> dict[str, Any]:
    if not settings.google_pubsub_topic:
        logger.warning(
            "GOOGLE_PUBSUB_TOPIC not configured; skipping Gmail watch for mailbox %s",
            mailbox_account_id,
        )
        if enqueue_initial_sync:
            repo.enqueue_sync_job(mailbox_account_id, user_id, "initial_sync")
        return {"skipped_watch": True}

    watch_res = gmail_client.watch_mailbox(
        access_token,
        settings.google_pubsub_topic,
        label_ids=settings.gmail_watch_label_ids,
    )
    history_id = str(watch_res.get("historyId") or "") or None
    watch_expiration = _epoch_ms_to_utc(watch_res.get("expiration"))
    repo.update_sync_state(
        mailbox_account_id,
        user_id,
        history_id=history_id,
        watch_expiration=watch_expiration,
        keep_older_history_id=True,
    )
    if enqueue_initial_sync:
        repo.enqueue_sync_job(mailbox_account_id, user_id, "initial_sync")
    return {"history_id": history_id, "watch_expiration": watch_expiration}


def process_sync_job(
    repo: MailRepository,
    gmail_client: GmailApiClient,
    job: dict[str, Any],
    settings: Settings,
    *,
    claim_owner: str,
    http_client: httpx.Client | None = None,
) -> str:
    """Execute a single claimed `mailbox_sync_jobs` entry."""
    job_id = str(job.get("_id") or job.get("id"))
    mailbox_account_id = str(job["mailbox_account_id"])
    user_id = str(job["user_id"])
    job_type = str(job["job_type"])
    payload = job.get("payload") if isinstance(job.get("payload"), dict) else {}
    attempt_count = int(job.get("attempt_count") or job.get("attempts") or 1)

    def _run(access_token: str, _tokens: dict[str, Any]) -> Any:
        if job_type == "watch_setup":
            return _run_watch_setup_or_renew(
                repo,
                gmail_client,
                access_token,
                mailbox_account_id,
                user_id,
                settings,
                enqueue_initial_sync=True,
            )
        if job_type == "watch_renew":
            return _run_watch_setup_or_renew(
                repo,
                gmail_client,
                access_token,
                mailbox_account_id,
                user_id,
                settings,
                enqueue_initial_sync=False,
            )
        if job_type in {"initial_sync", "full_rebuild"}:
            return _run_full_window_sync(
                repo,
                gmail_client,
                access_token,
                mailbox_account_id,
                user_id,
                settings,
                is_rebuild=(job_type == "full_rebuild"),
            )
        if job_type == "history_sync":
            return _run_history_sync(
                repo,
                gmail_client,
                access_token,
                mailbox_account_id,
                user_id,
                settings,
                payload=payload,
                mark_reconcile=False,
            )
        if job_type == "reconcile":
            labels = gmail_client.list_labels(access_token)
            repo.upsert_labels(mailbox_account_id, user_id, labels)
            return _run_history_sync(
                repo,
                gmail_client,
                access_token,
                mailbox_account_id,
                user_id,
                settings,
                payload=payload,
                mark_reconcile=True,
            )
        raise GmailBadRequestError(f"Unknown sync job_type: {job_type}")

    try:
        _execute_with_token_retry(
            repo,
            mailbox_account_id,
            settings,
            _run,
            http_client=http_client,
        )
        repo.complete_sync_job(job_id, claim_owner)
        return "completed"
    except (GmailReauthRequiredError, GmailUnauthorizedError) as exc:
        logger.warning(
            "Mailbox %s requires reauth during %s: %s",
            mailbox_account_id,
            job_type,
            exc,
        )
        repo.mark_mailbox_needs_reauth(mailbox_account_id, "reauth_required", str(exc))
        repo.emit_event(
            user_id,
            mailbox_account_id,
            "mailbox.needs_reauth",
            {"code": "reauth_required", "message": str(exc)},
        )
        repo.fail_sync_job(job_id, claim_owner, str(exc), dead_letter=True)
        return "needs_reauth"
    except (GmailQuotaError, GmailTransientError, OAuthProviderError) as exc:
        dead_letter = attempt_count >= _DEFAULT_MAX_SYNC_ATTEMPTS
        backoff = min(3600, 30 * (2 ** max(0, min(attempt_count - 1, 7))))
        retry_at = None if dead_letter else (_utcnow() + timedelta(seconds=backoff))
        logger.warning(
            "Transient sync failure for job %s (%s): %s (dead_letter=%s)",
            job_id,
            job_type,
            exc,
            dead_letter,
        )
        repo.fail_sync_job(
            job_id, claim_owner, str(exc), retry_at=retry_at, dead_letter=dead_letter
        )
        return "dead_letter" if dead_letter else "retry"
    except (GmailBadRequestError, Exception) as exc:
        logger.exception("Permanent failure for sync job %s (%s)", job_id, job_type)
        repo.fail_sync_job(job_id, claim_owner, str(exc), dead_letter=True)
        return "failed"


def _update_send_status(
    repo: MailRepository,
    *,
    send_job_id: str,
    claim_owner: str,
    status: str,
    gmail_message_id: str | None = None,
    gmail_thread_id: str | None = None,
    error: str | None = None,
    retry_at: datetime | None = None,
) -> None:
    _call_with_accepted_kwargs(
        repo.update_send_job_status,
        send_job_id,
        status=status,
        claim_owner=claim_owner,
        gmail_message_id=gmail_message_id,
        gmail_thread_id=gmail_thread_id,
        error=error,
        retry_at=retry_at,
    )


def _mark_send_succeeded(
    repo: MailRepository,
    gmail_client: GmailApiClient,
    access_token: str,
    *,
    send_job_id: str,
    claim_owner: str,
    mailbox_account_id: str,
    user_id: str,
    draft_id: str | None,
    gmail_message_id: str,
    gmail_thread_id: str | None,
    reconciled: bool,
) -> str:
    _update_send_status(
        repo,
        send_job_id=send_job_id,
        claim_owner=claim_owner,
        status="sent",
        gmail_message_id=gmail_message_id,
        gmail_thread_id=gmail_thread_id,
    )
    try:
        _sync_gmail_message(
            repo,
            gmail_client,
            access_token,
            mailbox_account_id,
            user_id,
            gmail_message_id,
        )
    except Exception:
        logger.warning(
            "Best-effort post-send sync failed for message %s; history sync will catch up",
            gmail_message_id,
            exc_info=True,
        )

    repo.emit_event(
        user_id,
        mailbox_account_id,
        "mail.sent",
        {
            "send_job_id": send_job_id,
            "draft_id": draft_id,
            "gmail_message_id": gmail_message_id,
            "gmail_thread_id": gmail_thread_id,
            "reconciled": reconciled,
        },
    )
    return "reconciled" if reconciled else "sent"


def process_send_job(
    repo: MailRepository,
    gmail_client: GmailApiClient,
    send_job: dict[str, Any],
    settings: Settings,
    *,
    claim_owner: str,
    http_client: httpx.Client | None = None,
) -> str:
    """Deliver or reconcile a single claimed `mail_send_jobs` entry."""
    send_job_id = str(send_job.get("_id") or send_job.get("id"))
    mailbox_account_id = str(send_job["mailbox_account_id"])
    user_id = str(send_job["user_id"])
    draft_id = str(send_job["draft_id"]) if send_job.get("draft_id") else None
    attempt_count = int(send_job.get("attempt_count") or send_job.get("attempts") or 1)
    rfc822_message_id = str(
        send_job.get("rfc822_message_id") or make_deterministic_message_id(send_job_id)
    )
    gmail_thread_id = str(send_job["gmail_thread_id"]) if send_job.get("gmail_thread_id") else None

    def _run(access_token: str, tokens: dict[str, Any]) -> str:
        # Before retrying after an earlier timeout/5xx, reconcile against Gmail Sent.
        if attempt_count > 1 or bool(send_job.get("needs_reconcile")):
            existing = gmail_client.search_sent_by_rfc822_msgid(access_token, rfc822_message_id)
            if existing and existing.get("id"):
                return _mark_send_succeeded(
                    repo,
                    gmail_client,
                    access_token,
                    send_job_id=send_job_id,
                    claim_owner=claim_owner,
                    mailbox_account_id=mailbox_account_id,
                    user_id=user_id,
                    draft_id=draft_id,
                    gmail_message_id=str(existing["id"]),
                    gmail_thread_id=(
                        str(existing["threadId"]) if existing.get("threadId") else gmail_thread_id
                    ),
                    reconciled=True,
                )

        draft = repo.get_draft(draft_id, user_id) if draft_id else None
        source = draft or send_job
        draft_attachments = repo.list_draft_attachments(draft_id, user_id) if draft_id else []

        with contextlib.ExitStack() as stack:
            outgoing_attachments: list[dict[str, Any]] = []
            for att in draft_attachments or ():
                if not isinstance(att, dict):
                    continue
                file_id = att.get("gridfs_file_id") or att.get("file_id")
                if not file_id:
                    continue
                stream = stack.enter_context(repo.open_attachment_blob(file_id))
                outgoing_attachments.append(
                    {
                        "filename": att.get("filename") or "attachment",
                        "mime_type": att.get("mime_type") or "application/octet-stream",
                        "cid": att.get("cid"),
                        "is_inline": bool(att.get("is_inline", False)),
                        "stream": stream,
                    }
                )

            raw_bytes = build_raw_rfc822(
                from_email=source.get("from") or tokens.get("email") or "",
                to=source.get("to") or (),
                cc=source.get("cc") or (),
                bcc=source.get("bcc") or (),
                reply_to=source.get("reply_to"),
                subject=str(source.get("subject") or ""),
                text_body=source.get("text_body"),
                html_body=source.get("html_body"),
                message_id=rfc822_message_id,
                in_reply_to=source.get("in_reply_to"),
                references=source.get("references"),
                attachments=outgoing_attachments,
                message_id_seed=send_job_id,
            )

        target_thread_id = (
            str(source["gmail_thread_id"]) if source.get("gmail_thread_id") else gmail_thread_id
        )
        try:
            sent_res = gmail_client.send_raw_message(
                access_token,
                raw_bytes,
                thread_id=target_thread_id,
            )
        except GmailTransientError:
            # Reconcile immediately on timeout/5xx before scheduling any retry.
            reconciled_msg = gmail_client.search_sent_by_rfc822_msgid(
                access_token, rfc822_message_id
            )
            if reconciled_msg and reconciled_msg.get("id"):
                return _mark_send_succeeded(
                    repo,
                    gmail_client,
                    access_token,
                    send_job_id=send_job_id,
                    claim_owner=claim_owner,
                    mailbox_account_id=mailbox_account_id,
                    user_id=user_id,
                    draft_id=draft_id,
                    gmail_message_id=str(reconciled_msg["id"]),
                    gmail_thread_id=(
                        str(reconciled_msg["threadId"])
                        if reconciled_msg.get("threadId")
                        else target_thread_id
                    ),
                    reconciled=True,
                )
            raise

        return _mark_send_succeeded(
            repo,
            gmail_client,
            access_token,
            send_job_id=send_job_id,
            claim_owner=claim_owner,
            mailbox_account_id=mailbox_account_id,
            user_id=user_id,
            draft_id=draft_id,
            gmail_message_id=str(sent_res.get("id") or ""),
            gmail_thread_id=(
                str(sent_res["threadId"]) if sent_res.get("threadId") else target_thread_id
            ),
            reconciled=False,
        )

    try:
        return _execute_with_token_retry(
            repo,
            mailbox_account_id,
            settings,
            _run,
            http_client=http_client,
        )
    except (GmailReauthRequiredError, GmailUnauthorizedError) as exc:
        logger.warning(
            "Mailbox %s requires reauth during send %s: %s",
            mailbox_account_id,
            send_job_id,
            exc,
        )
        repo.mark_mailbox_needs_reauth(mailbox_account_id, "reauth_required", str(exc))
        _update_send_status(
            repo,
            send_job_id=send_job_id,
            claim_owner=claim_owner,
            status="failed",
            error=str(exc),
        )
        repo.emit_event(
            user_id,
            mailbox_account_id,
            "mail.send_failed",
            {"send_job_id": send_job_id, "draft_id": draft_id, "error": str(exc)},
        )
        return "needs_reauth"
    except (GmailQuotaError, GmailTransientError, OAuthProviderError) as exc:
        is_terminal = attempt_count >= _DEFAULT_MAX_SEND_ATTEMPTS
        backoff = min(1800, 15 * (2 ** max(0, min(attempt_count - 1, 6))))
        retry_at = None if is_terminal else (_utcnow() + timedelta(seconds=backoff))
        _update_send_status(
            repo,
            send_job_id=send_job_id,
            claim_owner=claim_owner,
            status="failed" if is_terminal else "queued",
            error=str(exc),
            retry_at=retry_at,
        )
        if is_terminal:
            repo.emit_event(
                user_id,
                mailbox_account_id,
                "mail.send_failed",
                {"send_job_id": send_job_id, "draft_id": draft_id, "error": str(exc)},
            )
            return "failed"
        return "retry"
    except (GmailBadRequestError, Exception) as exc:
        logger.exception("Permanent failure for send job %s", send_job_id)
        _update_send_status(
            repo,
            send_job_id=send_job_id,
            claim_owner=claim_owner,
            status="failed",
            error=str(exc),
        )
        repo.emit_event(
            user_id,
            mailbox_account_id,
            "mail.send_failed",
            {"send_job_id": send_job_id, "draft_id": draft_id, "error": str(exc)},
        )
        return "failed"


def run_periodic_maintenance(repo: MailRepository, settings: Settings) -> dict[str, int]:
    """Enqueue due watch renewals, periodic reconciles, and clean up expired GridFS blobs."""
    now = _utcnow()
    renew_before = now + timedelta(hours=settings.gmail_watch_renew_hours)
    reconcile_before = now - timedelta(minutes=settings.gmail_reconcile_minutes)

    watch_accounts = (
        _call_with_accepted_kwargs(
            repo.list_accounts_due_watch_renewal,
            renew_before=renew_before,
            before=renew_before,
            hours=settings.gmail_watch_renew_hours,
            now=now,
        )
        or ()
    )
    watch_enqueued = 0
    for acc in watch_accounts:
        if not isinstance(acc, dict):
            continue
        acc_id = str(acc.get("mailbox_account_id") or acc.get("_id") or acc.get("id") or "")
        user_id = str(acc.get("user_id") or "")
        if acc_id and user_id:
            repo.enqueue_sync_job(acc_id, user_id, "watch_renew")
            watch_enqueued += 1

    reconcile_accounts = (
        _call_with_accepted_kwargs(
            repo.list_accounts_due_reconcile,
            reconcile_before=reconcile_before,
            before=reconcile_before,
            minutes=settings.gmail_reconcile_minutes,
            now=now,
        )
        or ()
    )
    reconcile_enqueued = 0
    for acc in reconcile_accounts:
        if not isinstance(acc, dict):
            continue
        acc_id = str(acc.get("mailbox_account_id") or acc.get("_id") or acc.get("id") or "")
        user_id = str(acc.get("user_id") or "")
        if acc_id and user_id:
            repo.enqueue_sync_job(acc_id, user_id, "reconcile")
            reconcile_enqueued += 1

    blobs_deleted = int(repo.delete_expired_incoming_blobs() or 0)
    return {
        "watch_enqueued": watch_enqueued,
        "reconcile_enqueued": reconcile_enqueued,
        "blobs_deleted": blobs_deleted,
    }


def process_mail_worker_once(
    repo: MailRepository,
    gmail_client: GmailApiClient,
    settings: Settings,
    *,
    claim_owner: str | None = None,
    http_client: httpx.Client | None = None,
    max_jobs_per_tick: int = 10,
    run_maintenance: bool = True,
) -> dict[str, int]:
    """Process one polling cycle of sync jobs, send jobs, and optional maintenance."""
    owner = claim_owner or make_claim_owner()
    lease_seconds = settings.mail_worker_lease_seconds
    counts: dict[str, int] = {
        "sync_processed": 0,
        "send_processed": 0,
        "watch_enqueued": 0,
        "reconcile_enqueued": 0,
        "blobs_deleted": 0,
    }

    if run_maintenance:
        maint = run_periodic_maintenance(repo, settings)
        counts.update(maint)

    for _ in range(max_jobs_per_tick):
        sync_job = repo.claim_next_sync_job(owner, lease_seconds)
        if not sync_job:
            break
        process_sync_job(
            repo,
            gmail_client,
            sync_job,
            settings,
            claim_owner=owner,
            http_client=http_client,
        )
        counts["sync_processed"] += 1

    for _ in range(max_jobs_per_tick):
        send_job = repo.claim_due_send_job(owner, lease_seconds)
        if not send_job:
            break
        process_send_job(
            repo,
            gmail_client,
            send_job,
            settings,
            claim_owner=owner,
            http_client=http_client,
        )
        counts["send_processed"] += 1

    return counts


def run_worker_loop(
    repo: MailRepository,
    gmail_client: GmailApiClient,
    settings: Settings,
    *,
    stop_event: threading.Event | None = None,
    max_iterations: int | None = None,
    http_client: httpx.Client | None = None,
) -> None:
    """Run the mail sync/send worker loop until stop_event or max_iterations."""
    shutdown = stop_event or threading.Event()
    claim_owner = make_claim_owner()
    poll_seconds = max(1, int(settings.mail_worker_poll_seconds))
    last_maintenance_at = 0.0
    iterations = 0

    logger.info("Mail worker %s started (poll=%ss)", claim_owner, poll_seconds)
    while not shutdown.is_set():
        now_mono = time.monotonic()
        should_maintain = (now_mono - last_maintenance_at) >= _DEFAULT_MAINTENANCE_INTERVAL_SECONDS
        try:
            counts = process_mail_worker_once(
                repo,
                gmail_client,
                settings,
                claim_owner=claim_owner,
                http_client=http_client,
                run_maintenance=should_maintain,
            )
            if should_maintain:
                last_maintenance_at = now_mono
            if counts["sync_processed"] or counts["send_processed"]:
                logger.info("Mail worker cycle processed: %s", counts)
        except Exception:
            logger.exception("Unhandled error in mail worker iteration")

        iterations += 1
        if max_iterations is not None and iterations >= max_iterations:
            break
        shutdown.wait(poll_seconds)

    logger.info("Mail worker %s stopped cleanly", claim_owner)


def main() -> None:
    """CLI entrypoint for `python -m app.mail.worker`."""
    logging.basicConfig(
        level=os.getenv("LOG_LEVEL", "INFO").upper(),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    settings = load_settings()
    validate_runtime_settings(settings)

    stop_event = threading.Event()

    def _handle_signal(signum: int, _frame: Any) -> None:
        logger.info("Received signal %s; shutting down mail worker", signum)
        stop_event.set()

    signal.signal(signal.SIGTERM, _handle_signal)
    signal.signal(signal.SIGINT, _handle_signal)

    mongodb_url = str(getattr(settings, "mongodb_url", "") or "").strip()
    if not settings.gmail_sync_enabled or not mongodb_url:
        logger.info(
            "Mail worker entering idle standby (gmail_sync_enabled=%s, mongodb_configured=%s)",
            settings.gmail_sync_enabled,
            bool(mongodb_url),
        )
        stop_event.wait()
        logger.info("Mail worker idle standby exited cleanly")
        return

    from app.mail.repository import MailRepository

    mongo_client = create_mongo_client(mongodb_url)
    db_name = str(getattr(settings, "mongodb_db_name", "") or "mailox_mail")
    db = get_database(mongo_client, db_name)
    gridfs_bucket = create_gridfs_bucket(db)
    cipher = _build_token_cipher(settings)
    repo = MailRepository(db, gridfs_bucket, cipher)
    gmail_client = GmailApiClient()
    http_client = httpx.Client(timeout=15.0)

    try:
        run_worker_loop(
            repo,
            gmail_client,
            settings,
            stop_event=stop_event,
            http_client=http_client,
        )
    finally:
        http_client.close()
        gmail_client.close()
        close_mongo_client(mongo_client)


if __name__ == "__main__":
    main()
