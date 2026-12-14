"""Strongly user-scoped MongoDB repository for mailboxes, threads, drafts, send jobs, and events."""

from __future__ import annotations

import base64
import binascii
import contextlib
import hashlib
import json
import re
import uuid
from collections.abc import Iterable
from datetime import UTC, datetime, timedelta
from typing import Any

from bson import ObjectId
from gridfs.errors import NoFile
from pymongo import ASCENDING, DESCENDING, ReturnDocument
from pymongo.errors import DuplicateKeyError

from app.mail.commands import SendAttachment, SendCommand
from app.mail.coordination import SyncLeaseLost
from app.mail.crypto import AesGcmTokenCipher

_CATEGORY_LABEL_MAP: dict[str, str] = {
    "CATEGORY_PERSONAL": "primary",
    "CATEGORY_PRIMARY": "primary",
    "CATEGORY_SOCIAL": "social",
    "CATEGORY_PROMOTIONS": "promotions",
    "CATEGORY_UPDATES": "updates",
    "CATEGORY_FORUMS": "forums",
}

_DRAFT_UPDATABLE_FIELDS = frozenset(
    {
        "mailbox_account_id",
        "account_id",
        "thread_id",
        "reply_to_message_id",
        "mode",
        "to_addrs",
        "cc_addrs",
        "bcc_addrs",
        "to",
        "cc",
        "bcc",
        "subject",
        "body_html",
        "body_text",
        "html_body",
        "text_body",
        "attachment_ids",
        "external_draft_id",
    }
)

_PREFERENCE_UPDATABLE_FIELDS = frozenset(
    {
        "undo_send_seconds",
        "reading_pane",
        "density",
        "keyboard_shortcuts_enabled",
        "ai_features_enabled",
        "ai_auto_summarize",
        "ai_consent_granted",
        "ai_consent_updated_at",
        "block_remote_images",
        "signature",
        "signature_html",
        "default_account_id",
    }
)

_DEFAULT_PREFERENCES: dict[str, Any] = {
    "undo_send_seconds": 10,
    "reading_pane": "right",
    "density": "comfortable",
    "keyboard_shortcuts_enabled": True,
    "ai_features_enabled": True,
    "ai_auto_summarize": False,
    "ai_consent_granted": False,
    "ai_consent_updated_at": None,
    "block_remote_images": True,
    "signature": "",
    "signature_html": "",
    "default_account_id": None,
}


class MailRepositoryError(Exception):
    """Base domain error raised by MongoDB mail repository operations."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class MailboxNotFoundError(MailRepositoryError):
    """Raised when a requested mailbox does not exist or is not owned by the user."""


class DraftNotFoundError(MailRepositoryError):
    """Raised when a requested draft does not exist or is not owned by the user."""


class DraftRevisionConflictError(MailRepositoryError):
    """Raised on optimistic CAS revision mismatch when updating a draft."""

    def __init__(
        self,
        latest_draft: dict[str, Any],
        message: str = "Draft was modified concurrently; reload latest revision",
    ) -> None:
        super().__init__("REVISION_CONFLICT", message)
        self.latest_draft = latest_draft


class SendJobNotFoundError(MailRepositoryError):
    """Raised when a requested send job does not exist or is not owned by the user."""


class SendJobNotCancellableError(MailRepositoryError):
    """Raised when attempting to cancel a send job past its undo/scheduled window."""


def _utcnow() -> datetime:
    return datetime.now(UTC)


def _ensure_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _strip_id(doc: dict[str, Any] | None) -> dict[str, Any] | None:
    if doc is None:
        return None
    cleaned = {k: v for k, v in doc.items() if k != "_id"}
    if "id" not in cleaned and "_id" in doc:
        cleaned["id"] = str(doc["_id"])
    return cleaned


def _strip_ids(docs: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    return [_strip_id(doc) or {} for doc in docs]


def _to_object_id_or_raw(file_id: Any) -> Any:
    if isinstance(file_id, ObjectId):
        return file_id
    if isinstance(file_id, str):
        try:
            return ObjectId(file_id)
        except Exception:
            return file_id
    return file_id


def _pick_older_history_id(existing: str | None, candidate: str | None) -> str | None:
    if candidate is None:
        return existing
    if existing is None:
        return str(candidate)
    try:
        return str(min(int(existing), int(candidate)))
    except ValueError:
        return str(candidate)


def _derive_folders_and_category(
    label_ids: list[str],
    *,
    has_draft: bool = False,
) -> tuple[list[str], str | None]:
    label_set = {str(lbl) for lbl in label_ids}
    folders: list[str] = []

    is_trash = "TRASH" in label_set
    is_spam = "SPAM" in label_set

    if "INBOX" in label_set and not is_trash and not is_spam:
        folders.append("inbox")
    if "SENT" in label_set and not is_trash and not is_spam:
        folders.append("sent")
    if ("DRAFT" in label_set or has_draft) and not is_trash and not is_spam:
        folders.append("drafts")
    if "STARRED" in label_set and not is_trash and not is_spam:
        folders.append("starred")
    if "IMPORTANT" in label_set and not is_trash and not is_spam:
        folders.append("important")
    if is_trash:
        folders.append("trash")
    if is_spam:
        folders.append("spam")

    if not is_trash and not is_spam:
        folders.append("all")
        if "INBOX" not in label_set and "DRAFT" not in label_set and not has_draft:
            folders.append("archive")

    category: str | None = None
    for lbl in label_ids:
        mapped = _CATEGORY_LABEL_MAP.get(lbl)
        if mapped is not None:
            category = mapped
            break
    if category is None and "INBOX" in label_set and not is_trash and not is_spam:
        category = "primary"

    return folders, category


def _encode_thread_cursor(last_message_at: datetime, thread_id: str) -> str:
    payload = {
        "ts": _ensure_utc(last_message_at).isoformat(),
        "id": thread_id,
    }
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _decode_thread_cursor(cursor: str | None) -> tuple[datetime, str] | None:
    if not cursor or not cursor.strip():
        return None
    try:
        padded = cursor.strip() + "=" * (-len(cursor.strip()) % 4)
        decoded = base64.urlsafe_b64decode(padded.encode("ascii"))
        payload = json.loads(decoded.decode("utf-8"))
        if not isinstance(payload, dict):
            return None
        ts_raw = payload.get("ts")
        thread_id = payload.get("id")
        if not isinstance(ts_raw, str) or not isinstance(thread_id, str) or not thread_id:
            return None
        parsed_dt = datetime.fromisoformat(ts_raw)
        return _ensure_utc(parsed_dt), thread_id
    except (ValueError, binascii.Error):
        return None


def _normalize_addr(entry: Any) -> dict[str, str] | None:
    if isinstance(entry, str):
        email = entry.strip().lower()
        return {"name": "", "email": email} if email else None
    if not isinstance(entry, dict):
        return None
    email = str(entry.get("email") or "").strip().lower()
    name = str(entry.get("name") or "").strip()
    if not email:
        return None
    return {"name": name, "email": email}


def _normalize_addr_list(entries: Any) -> list[dict[str, str]]:
    if not isinstance(entries, list):
        return []
    result: list[dict[str, str]] = []
    for item in entries:
        normalized = _normalize_addr(item)
        if normalized is not None:
            result.append(normalized)
    return result


def _account_id_match(account_id: str) -> dict[str, Any]:
    return {"$or": [{"id": account_id}, {"_id": account_id}, {"account_id": account_id}]}


def _cred_account_match(account_id: str) -> dict[str, Any]:
    return {
        "$or": [
            {"mailbox_account_id": account_id},
            {"account_id": account_id},
            {"_id": account_id},
        ]
    }


def _decrypt_stored_token(
    cipher: AesGcmTokenCipher,
    stored: Any,
    *,
    user_id: str,
    mailbox_account_id: str,
    provider: str,
    key_version: int,
    token_kind: str,
) -> str:
    if isinstance(stored, dict):
        ver = int(stored.get("v") or key_version or 1)
        ct_raw = stored.get("ct")
        blob = (
            bytes(ct_raw)
            if isinstance(ct_raw, (bytes, bytearray))
            else base64.b64decode(str(ct_raw).encode("ascii"))
        )
        aad = f"user:{user_id}|account:{mailbox_account_id}|kind:{token_kind}".encode()
        return cipher.decrypt_with_aad(blob, aad=aad, key_version=ver)

    return cipher.decrypt(
        stored,
        user_id=user_id,
        mailbox_account_id=mailbox_account_id,
        provider=provider,
        key_version=key_version,
    )


class MailRepository:
    """MongoDB persistence repository enforcing strict `user_id` tenant scoping."""

    def __init__(
        self,
        db: Any,
        gridfs_bucket: Any | None = None,
        cipher: AesGcmTokenCipher | None = None,
    ) -> None:
        self._db = db
        self._gridfs_bucket = gridfs_bucket
        self._cipher = cipher
        self._sync_lease: dict[str, Any] | None = None

    def _require_cipher(self) -> AesGcmTokenCipher:
        if self._cipher is None:
            raise RuntimeError("MailRepository cipher is not configured")
        return self._cipher

    def _require_bucket(self) -> Any:
        if self._gridfs_bucket is None:
            raise RuntimeError("MailRepository GridFS bucket is not configured")
        return self._gridfs_bucket

    def _resolve_mailbox_and_user(self, first: str, second: str) -> tuple[str, str]:
        """Disambiguate `(user_id, mailbox_account_id)` vs `(mailbox_account_id, user_id)`."""
        if (
            self._db["mailbox_accounts"].find_one({"user_id": first, **_account_id_match(second)})
            is not None
        ):
            return first, second
        if (
            self._db["mailbox_accounts"].find_one({"user_id": second, **_account_id_match(first)})
            is not None
        ):
            return second, first
        # Default fallback assumes `(mailbox_account_id, user_id)` if `first` matches sync state.
        if (
            self._db["mailbox_sync_state"].find_one(
                {"user_id": second, "mailbox_account_id": first}
            )
            is not None
        ):
            return second, first
        return first, second

    # ------------------------------------------------------------------
    # Accounts & Encrypted Credentials
    # ------------------------------------------------------------------

    def upsert_connected_mailbox(
        self,
        *,
        user_id: str,
        provider_account_id: str,
        email: str,
        display_name: str,
        access_token: str,
        refresh_token: str | None,
        expires_at: datetime,
        granted_scopes: list[str] | tuple[str, ...],
        org_id: str | None = None,
        workspace_id: str | None = None,
        provider: str = "google",
        token_type: str = "Bearer",
        mailbox_account_id: str | None = None,
    ) -> dict[str, Any]:
        """Create or reconnect a user's mailbox account and encrypt its OAuth tokens."""
        cipher = self._require_cipher()
        now = _utcnow()
        email_lower = email.strip().lower()
        clean_display = display_name.strip() or email_lower.split("@")[0]
        scopes_list = [str(s).strip() for s in granted_scopes if str(s).strip()]

        existing: dict[str, Any] | None = None
        if mailbox_account_id:
            existing = self._db["mailbox_accounts"].find_one(
                {"user_id": user_id, **_account_id_match(mailbox_account_id)}
            )
        if existing is None:
            existing = self._db["mailbox_accounts"].find_one(
                {
                    "user_id": user_id,
                    "provider": provider,
                    "$or": [{"email_lower": email_lower}, {"email": email_lower}],
                }
            )

        account_id = (
            str(existing.get("id") or existing.get("_id"))
            if existing is not None
            else (mailbox_account_id or str(uuid.uuid4()))
        )

        if existing is not None:
            is_default_sender = bool(
                existing.get("is_default_sender", existing.get("is_primary", False))
            )
        else:
            has_default = (
                self._db["mailbox_accounts"].find_one(
                    {
                        "user_id": user_id,
                        "$or": [{"is_default_sender": True}, {"is_primary": True}],
                    }
                )
                is not None
            )
            is_default_sender = not has_default

        existing_cred = self._db["mailbox_credentials"].find_one(
            {"user_id": user_id, **_cred_account_match(account_id)}
        )

        key_version = cipher.active_key_version
        enc_access = cipher.encrypt(
            access_token,
            user_id=user_id,
            mailbox_account_id=account_id,
            provider=provider,
            key_version=key_version,
        )

        enc_refresh: Any = None
        if refresh_token:
            enc_refresh = cipher.encrypt(
                refresh_token,
                user_id=user_id,
                mailbox_account_id=account_id,
                provider=provider,
                key_version=key_version,
            )
        elif existing_cred is not None and existing_cred.get("encrypted_refresh_token") is not None:
            old_ver = int(existing_cred.get("key_version", 1))
            old_blob = existing_cred["encrypted_refresh_token"]
            if isinstance(old_blob, dict) or old_ver != key_version:
                plain_refresh = _decrypt_stored_token(
                    cipher,
                    old_blob,
                    user_id=user_id,
                    mailbox_account_id=account_id,
                    provider=provider,
                    key_version=old_ver,
                    token_kind="refresh_token",
                )
                enc_refresh = cipher.encrypt(
                    plain_refresh,
                    user_id=user_id,
                    mailbox_account_id=account_id,
                    provider=provider,
                    key_version=key_version,
                )
            else:
                enc_refresh = old_blob

        self._db["mailbox_accounts"].find_one_and_update(
            {"user_id": user_id, "id": account_id},
            {
                "$set": {
                    "account_id": account_id,
                    "org_id": org_id,
                    "workspace_id": workspace_id,
                    "provider": provider,
                    "provider_account_id": provider_account_id,
                    "provider_user_id": provider_account_id,
                    "email": email_lower,
                    "email_lower": email_lower,
                    "display_name": clean_display,
                    "status": "connected",
                    "sync_enabled": True,
                    "needs_reauth": False,
                    "is_default_sender": is_default_sender,
                    "is_primary": is_default_sender,
                    "granted_scopes": scopes_list,
                    "needs_reauth_reason": None,
                    "last_sync_error": None,
                    "updated_at": now,
                },
                "$setOnInsert": {
                    "_id": account_id,
                    "id": account_id,
                    "user_id": user_id,
                    "sync_status": "idle",
                    "last_sync_at": None,
                    "created_at": now,
                },
            },
            upsert=True,
            return_document=ReturnDocument.AFTER,
        )

        utc_expires = _ensure_utc(expires_at)
        self._db["mailbox_credentials"].find_one_and_update(
            {"user_id": user_id, "mailbox_account_id": account_id},
            {
                "$set": {
                    "account_id": account_id,
                    "provider": provider,
                    "key_version": key_version,
                    "encrypted_access_token": enc_access,
                    "encrypted_refresh_token": enc_refresh,
                    "access_token_expires_at": utc_expires,
                    "token_expires_at": utc_expires,
                    "token_type": token_type,
                    "granted_scopes": scopes_list,
                    "updated_at": now,
                },
                "$setOnInsert": {
                    "_id": account_id,
                    "id": account_id,
                    "user_id": user_id,
                    "mailbox_account_id": account_id,
                    "created_at": now,
                },
            },
            upsert=True,
            return_document=ReturnDocument.AFTER,
        )

        self._db["mailbox_sync_state"].find_one_and_update(
            {"user_id": user_id, "mailbox_account_id": account_id},
            {
                "$setOnInsert": {
                    "_id": account_id,
                    "user_id": user_id,
                    "mailbox_account_id": account_id,
                    "history_id": None,
                    "watch_expiration": None,
                    "watch_topic": None,
                    "initial_sync_completed": False,
                    "initial_sync_cursor": None,
                    "last_history_sync_at": None,
                    "last_reconcile_at": None,
                    "last_error": None,
                    "updated_at": now,
                }
            },
            upsert=True,
        )

        account = self._db["mailbox_accounts"].find_one({"user_id": user_id, "id": account_id})
        return _strip_id(account) or {}

    def list_user_mailboxes(self, user_id: str) -> list[dict[str, Any]]:
        """List all connected or reauth-pending mailboxes owned by `user_id`."""
        cursor = (
            self._db["mailbox_accounts"]
            .find({"user_id": user_id})
            .sort([("is_default_sender", DESCENDING), ("created_at", ASCENDING)])
        )
        return _strip_ids(cursor)

    def get_user_mailbox(self, user_id: str, mailbox_account_id: str) -> dict[str, Any] | None:
        """Return a single mailbox owned by `user_id`, or None."""
        doc = self._db["mailbox_accounts"].find_one(
            {"user_id": user_id, **_account_id_match(mailbox_account_id)}
        )
        return _strip_id(doc)

    def set_default_sender(self, user_id: str, mailbox_account_id: str) -> dict[str, Any]:
        """Set one of the user's mailboxes as the default sender account."""
        existing = self.get_user_mailbox(user_id, mailbox_account_id)
        if existing is None:
            raise MailboxNotFoundError("MAILBOX_NOT_FOUND", "Mailbox account not found")
        now = _utcnow()
        self._db["mailbox_accounts"].update_many(
            {"user_id": user_id, "id": {"$ne": mailbox_account_id}},
            {"$set": {"is_default_sender": False, "is_primary": False, "updated_at": now}},
        )
        updated = self._db["mailbox_accounts"].find_one_and_update(
            {"user_id": user_id, **_account_id_match(mailbox_account_id)},
            {"$set": {"is_default_sender": True, "is_primary": True, "updated_at": now}},
            return_document=ReturnDocument.AFTER,
        )
        return _strip_id(updated) or existing

    def mark_mailbox_needs_reauth(
        self,
        first: str,
        second: str,
        third: str | None = None,
        *,
        reason: str | None = None,
    ) -> dict[str, Any] | None:
        """Transition a mailbox to `needs_reauth` and pause syncing."""
        now = _utcnow()
        if third is not None:
            mailbox_account_id = first
            resolved_reason = third
            query: dict[str, Any] = _account_id_match(mailbox_account_id)
        else:
            user_id = first
            mailbox_account_id = second
            resolved_reason = reason or "reauth_required"
            query = {"user_id": user_id, **_account_id_match(mailbox_account_id)}

        updated = self._db["mailbox_accounts"].find_one_and_update(
            query,
            {
                "$set": {
                    "status": "needs_reauth",
                    "needs_reauth": True,
                    "sync_status": "paused",
                    "needs_reauth_reason": resolved_reason,
                    "last_sync_error": resolved_reason,
                    "updated_at": now,
                }
            },
            return_document=ReturnDocument.AFTER,
        )
        return _strip_id(updated)

    def update_mailbox_sync_status(
        self,
        first: str,
        second: str,
        *,
        sync_status: str | None = None,
        last_sync_at: datetime | None = None,
        last_synced_at: datetime | None = None,
        last_error: str | None = None,
        clear_error: bool = False,
    ) -> dict[str, Any] | None:
        """Update operational sync status fields on a mailbox."""
        now = _utcnow()
        if sync_status is None:
            query: dict[str, Any] = _account_id_match(first)
            effective_status = second
        else:
            query = {"user_id": first, **_account_id_match(second)}
            effective_status = sync_status

        effective_sync_at = last_sync_at or last_synced_at
        updates: dict[str, Any] = {
            "sync_status": effective_status,
            "updated_at": now,
        }
        if effective_sync_at is not None:
            updates["last_sync_at"] = _ensure_utc(effective_sync_at)
        if clear_error:
            updates["last_sync_error"] = None
        elif last_error is not None:
            updates["last_sync_error"] = last_error

        updated = self._db["mailbox_accounts"].find_one_and_update(
            query,
            {"$set": updates},
            return_document=ReturnDocument.AFTER,
        )
        return _strip_id(updated)

    def get_decrypted_mailbox_tokens(
        self,
        first: str,
        second: str | None = None,
    ) -> dict[str, Any] | None:
        """Decrypt and return OAuth tokens for a mailbox."""
        cipher = self._require_cipher()
        if second is None:
            mailbox_account_id = first
            query: dict[str, Any] = _cred_account_match(mailbox_account_id)
        else:
            user_id = first
            mailbox_account_id = second
            query = {"user_id": user_id, **_cred_account_match(mailbox_account_id)}

        cred = self._db["mailbox_credentials"].find_one(query)
        if cred is None:
            return None

        resolved_user_id = str(cred["user_id"])
        resolved_mailbox_id = str(
            cred.get("mailbox_account_id") or cred.get("account_id") or cred.get("_id")
        )
        provider = str(cred.get("provider") or "google")
        key_version = int(cred.get("key_version") or 1)

        access_token = _decrypt_stored_token(
            cipher,
            cred["encrypted_access_token"],
            user_id=resolved_user_id,
            mailbox_account_id=resolved_mailbox_id,
            provider=provider,
            key_version=key_version,
            token_kind="access_token",
        )
        refresh_blob = cred.get("encrypted_refresh_token")
        refresh_token = (
            _decrypt_stored_token(
                cipher,
                refresh_blob,
                user_id=resolved_user_id,
                mailbox_account_id=resolved_mailbox_id,
                provider=provider,
                key_version=key_version,
                token_kind="refresh_token",
            )
            if refresh_blob is not None
            else None
        )
        expires_at = cred.get("access_token_expires_at") or cred.get("token_expires_at")
        account = self._db["mailbox_accounts"].find_one(
            {"user_id": resolved_user_id, **_account_id_match(resolved_mailbox_id)}
        )
        return {
            "user_id": resolved_user_id,
            "mailbox_account_id": resolved_mailbox_id,
            "account_id": resolved_mailbox_id,
            "email": account.get("email") if account else None,
            "provider": provider,
            "key_version": key_version,
            "access_token": access_token,
            "refresh_token": refresh_token,
            "expires_at": expires_at,
            "access_token_expires_at": expires_at,
            "token_type": cred.get("token_type", "Bearer"),
            "granted_scopes": list(cred.get("granted_scopes") or []),
        }

    def store_refreshed_access_token(
        self,
        first: str,
        second: str,
        access_token: str | None = None,
        expires_at: datetime | None = None,
        *,
        refresh_token: str | None = None,
        granted_scopes: list[str] | tuple[str, ...] | None = None,
    ) -> None:
        """Encrypt and persist a refreshed OAuth access token."""
        cipher = self._require_cipher()
        if access_token is None or expires_at is None:
            raise ValueError("access_token and expires_at are required")

        user_id, mailbox_account_id = self._resolve_mailbox_and_user(first, second)
        cred = self._db["mailbox_credentials"].find_one(
            {"user_id": user_id, **_cred_account_match(mailbox_account_id)}
        )
        if cred is None:
            raise MailboxNotFoundError("MAILBOX_NOT_FOUND", "Mailbox credentials not found")

        resolved_mailbox_id = str(
            cred.get("mailbox_account_id") or cred.get("account_id") or mailbox_account_id
        )
        provider = str(cred.get("provider") or "google")
        old_ver = int(cred.get("key_version") or 1)
        new_ver = cipher.active_key_version
        now = _utcnow()
        utc_expires = _ensure_utc(expires_at)

        enc_access = cipher.encrypt(
            access_token,
            user_id=user_id,
            mailbox_account_id=resolved_mailbox_id,
            provider=provider,
            key_version=new_ver,
        )
        updates: dict[str, Any] = {
            "key_version": new_ver,
            "encrypted_access_token": enc_access,
            "access_token_expires_at": utc_expires,
            "token_expires_at": utc_expires,
            "updated_at": now,
        }
        if granted_scopes is not None:
            updates["granted_scopes"] = [str(s).strip() for s in granted_scopes if str(s).strip()]

        if refresh_token:
            updates["encrypted_refresh_token"] = cipher.encrypt(
                refresh_token,
                user_id=user_id,
                mailbox_account_id=resolved_mailbox_id,
                provider=provider,
                key_version=new_ver,
            )
        elif cred.get("encrypted_refresh_token") is not None and (
            isinstance(cred["encrypted_refresh_token"], dict) or old_ver != new_ver
        ):
            plain_refresh = _decrypt_stored_token(
                cipher,
                cred["encrypted_refresh_token"],
                user_id=user_id,
                mailbox_account_id=resolved_mailbox_id,
                provider=provider,
                key_version=old_ver,
                token_kind="refresh_token",
            )
            updates["encrypted_refresh_token"] = cipher.encrypt(
                plain_refresh,
                user_id=user_id,
                mailbox_account_id=resolved_mailbox_id,
                provider=provider,
                key_version=new_ver,
            )

        self._db["mailbox_credentials"].update_one(
            {"user_id": user_id, **_cred_account_match(resolved_mailbox_id)},
            {"$set": updates},
        )

    def update_mailbox_tokens(
        self,
        user_id: str,
        mailbox_account_id: str,
        *,
        access_token: str,
        expires_at: datetime,
        refresh_token: str | None = None,
        granted_scopes: list[str] | tuple[str, ...] | None = None,
    ) -> None:
        """Encrypt and persist refreshed OAuth tokens for an owned mailbox."""
        self.store_refreshed_access_token(
            user_id,
            mailbox_account_id,
            access_token,
            expires_at,
            refresh_token=refresh_token,
            granted_scopes=granted_scopes,
        )

    def disconnect_and_purge_mailbox(self, user_id: str, mailbox_account_id: str) -> bool:
        """Delete a mailbox and purge all cached threads, messages, drafts, jobs, and blobs."""
        account = self._db["mailbox_accounts"].find_one(
            {"user_id": user_id, **_account_id_match(mailbox_account_id)}
        )
        if account is None:
            return False

        was_default = bool(account.get("is_default_sender", account.get("is_primary", False)))

        if self._gridfs_bucket is not None:
            for job in self._db["mail_send_jobs"].find(
                {"user_id": user_id, "mailbox_account_id": mailbox_account_id}
            ):
                for attachment in (job.get("command") or {}).get("attachments", []):
                    self.delete_attachment_blob(attachment["gridfs_file_id"])
            for coll_name in (
                "mail_incoming_attachments",
                "mail_draft_attachments",
                "mail_attachments",
            ):
                for meta in self._db[coll_name].find(
                    {
                        "user_id": user_id,
                        "$or": [
                            {"mailbox_account_id": mailbox_account_id},
                            {"account_id": mailbox_account_id},
                        ],
                    }
                ):
                    file_id = meta.get("gridfs_file_id") or meta.get("gridfs_id")
                    if file_id is not None:
                        with contextlib.suppress(NoFile):
                            self._gridfs_bucket.delete(_to_object_id_or_raw(file_id))

        scope_filter = {
            "user_id": user_id,
            "$or": [
                {"mailbox_account_id": mailbox_account_id},
                {"account_id": mailbox_account_id},
            ],
        }
        for coll_name in (
            "mail_incoming_attachments",
            "mail_draft_attachments",
            "mail_attachments",
            "mail_drafts",
            "mail_send_jobs",
            "mail_messages",
            "mail_threads",
            "mail_labels",
            "mail_sync_jobs",
            "mailbox_sync_state",
            "mailbox_credentials",
        ):
            self._db[coll_name].delete_many(scope_filter)

        self._db["mailbox_accounts"].delete_many(
            {"user_id": user_id, **_account_id_match(mailbox_account_id)}
        )

        if was_default:
            remaining = self._db["mailbox_accounts"].find_one(
                {"user_id": user_id},
                sort=[("created_at", ASCENDING)],
            )
            if remaining is not None:
                rem_id = remaining.get("id") or remaining.get("_id")
                self._db["mailbox_accounts"].update_one(
                    {"user_id": user_id, **_account_id_match(str(rem_id))},
                    {
                        "$set": {
                            "is_default_sender": True,
                            "is_primary": True,
                            "updated_at": _utcnow(),
                        }
                    },
                )

        return True

    def list_accounts_due_watch_renewal(
        self,
        *,
        renew_before: datetime | None = None,
        before: datetime | None = None,
        hours: int = 24,
        now: datetime | None = None,
    ) -> list[dict[str, Any]]:
        """Return connected mailboxes whose Gmail watch expires before the cutoff."""
        current_time = _ensure_utc(now) if now is not None else _utcnow()
        cutoff = _ensure_utc(renew_before or before or (current_time + timedelta(hours=hours)))
        due_states = list(
            self._db["mailbox_sync_state"].find(
                {
                    "$or": [
                        {"watch_expiration": None},
                        {"watch_expiration": {"$lte": cutoff}},
                    ]
                }
            )
        )
        results: list[dict[str, Any]] = []
        for state in due_states:
            acc_id = str(state.get("mailbox_account_id") or "")
            user_id = str(state.get("user_id") or "")
            if not acc_id or not user_id:
                continue
            acc = self._db["mailbox_accounts"].find_one(
                {
                    "user_id": user_id,
                    **_account_id_match(acc_id),
                    "status": {"$in": ["connected", "active"]},
                    "needs_reauth": {"$ne": True},
                }
            )
            if acc is not None:
                results.append({"mailbox_account_id": acc_id, "user_id": user_id})
        return results

    def list_accounts_due_reconcile(
        self,
        *,
        reconcile_before: datetime | None = None,
        before: datetime | None = None,
        minutes: int = 30,
        now: datetime | None = None,
    ) -> list[dict[str, Any]]:
        """Return connected mailboxes due for periodic reconciliation."""
        current_time = _ensure_utc(now) if now is not None else _utcnow()
        cutoff = _ensure_utc(
            reconcile_before or before or (current_time - timedelta(minutes=minutes))
        )
        due_states = list(
            self._db["mailbox_sync_state"].find(
                {
                    "$or": [
                        {"last_reconcile_at": None},
                        {"last_reconcile_at": {"$lte": cutoff}},
                    ]
                }
            )
        )
        results: list[dict[str, Any]] = []
        for state in due_states:
            acc_id = str(state.get("mailbox_account_id") or "")
            user_id = str(state.get("user_id") or "")
            if not acc_id or not user_id:
                continue
            acc = self._db["mailbox_accounts"].find_one(
                {
                    "user_id": user_id,
                    **_account_id_match(acc_id),
                    "status": {"$in": ["connected", "active"]},
                    "needs_reauth": {"$ne": True},
                }
            )
            if acc is not None:
                results.append({"mailbox_account_id": acc_id, "user_id": user_id})
        return results

    # ------------------------------------------------------------------
    # Sync State & Sync Jobs
    # ------------------------------------------------------------------

    def acquire_sync_lease(
        self,
        account_id: str,
        user_id: str,
        owner: str,
        seconds: int,
        *,
        now: datetime | None = None,
    ) -> dict[str, Any] | None:
        now = now or _utcnow()
        self._db["mailbox_sync_state"].update_one(
            {"_id": account_id},
            {
                "$setOnInsert": {
                    "mailbox_account_id": account_id,
                    "user_id": user_id,
                    "sync_generation": 0,
                }
            },
            upsert=True,
        )
        lease = self._db["mailbox_sync_state"].find_one_and_update(
            {
                "_id": account_id,
                "user_id": user_id,
                "$or": [{"sync_owner": None}, {"sync_expires_at": {"$lte": now}}],
            },
            {
                "$set": {"sync_owner": owner, "sync_expires_at": now + timedelta(seconds=seconds)},
                "$inc": {"sync_generation": 1},
            },
            return_document=ReturnDocument.AFTER,
        )
        return lease

    def with_sync_lease(self, lease: dict[str, Any]) -> MailRepository:
        scoped = MailRepository(self._db, self._gridfs_bucket, self._cipher)
        scoped._sync_lease = lease
        return scoped

    def _lease_filter(self, *, now: datetime | None = None) -> dict[str, Any]:
        lease = self._sync_lease
        if lease is None:
            return {}
        return {
            "_id": lease["_id"],
            "sync_owner": lease["sync_owner"],
            "sync_generation": lease["sync_generation"],
            "sync_expires_at": {"$gt": now or _utcnow()},
        }

    def assert_sync_lease(self) -> None:
        if (
            self._sync_lease
            and self._db["mailbox_sync_state"].find_one(self._lease_filter()) is None
        ):
            raise SyncLeaseLost("Mailbox ownership expired")

    def _document_generation_filter(self) -> dict[str, Any]:
        self.assert_sync_lease()
        if not self._sync_lease:
            return {}
        return {
            "$or": [
                {"sync_generation": {"$exists": False}},
                {"sync_generation": {"$lte": self._sync_lease["sync_generation"]}},
            ]
        }

    def _document_generation(self) -> dict[str, int]:
        return {"sync_generation": self._sync_lease["sync_generation"]} if self._sync_lease else {}

    def renew_sync_lease(self, job_id: str, seconds: int) -> bool:
        now = _utcnow()
        until = now + timedelta(seconds=seconds)
        lease = self._sync_lease
        assert lease is not None
        renewed = self._db["mailbox_sync_state"].find_one_and_update(
            self._lease_filter(now=now),
            {"$set": {"sync_expires_at": until}},
            return_document=ReturnDocument.AFTER,
        )
        if renewed is None:
            return False
        job = self._db["mail_sync_jobs"].find_one_and_update(
            {
                "id": job_id,
                "lease_owner": lease["sync_owner"],
                "status": "running",
                "lease_expires_at": {"$gt": now},
            },
            {"$set": {"lease_expires_at": until}},
            return_document=ReturnDocument.AFTER,
        )
        return job is not None

    def release_sync_lease(self) -> None:
        if self._sync_lease:
            self._db["mailbox_sync_state"].update_one(
                self._lease_filter(), {"$set": {"sync_owner": None, "sync_expires_at": _utcnow()}}
            )

    def get_sync_state(
        self,
        first: str,
        second: str | None = None,
    ) -> dict[str, Any] | None:
        """Return sync state for a mailbox (`(mailbox_id)` or `(user_id, mailbox_id)`)."""
        if second is None:
            query: dict[str, Any] = {"mailbox_account_id": first}
        else:
            query = {"user_id": first, "mailbox_account_id": second}
        doc = self._db["mailbox_sync_state"].find_one(query)
        return _strip_id(doc)

    def update_sync_state(
        self,
        first: str,
        second: str,
        *,
        history_id: str | None = None,
        keep_older_history_id: bool = False,
        watch_expiration: datetime | None = None,
        watch_topic: str | None = None,
        initial_sync_completed: bool | None = None,
        initial_sync_cursor: str | None = None,
        clear_initial_sync_cursor: bool = False,
        last_history_sync_at: datetime | None = None,
        last_reconcile_at: datetime | None = None,
        last_full_rebuild_at: datetime | None = None,
        last_error: str | None = None,
        clear_error: bool = False,
    ) -> dict[str, Any]:
        """Update mailbox sync state, preserving older numeric `history_id` when requested."""
        self.assert_sync_lease()
        user_id, mailbox_account_id = self._resolve_mailbox_and_user(first, second)
        now = _utcnow()
        existing = self._db["mailbox_sync_state"].find_one(
            {"user_id": user_id, "mailbox_account_id": mailbox_account_id}
        )

        updates: dict[str, Any] = {"updated_at": now}
        if history_id is not None:
            existing_hid = existing.get("history_id") if existing is not None else None
            if keep_older_history_id and existing_hid is not None:
                updates["history_id"] = _pick_older_history_id(str(existing_hid), str(history_id))
            else:
                updates["history_id"] = str(history_id)

        if watch_expiration is not None:
            updates["watch_expiration"] = _ensure_utc(watch_expiration)
        if watch_topic is not None:
            updates["watch_topic"] = watch_topic
        if initial_sync_completed is not None:
            updates["initial_sync_completed"] = bool(initial_sync_completed)
        if clear_initial_sync_cursor:
            updates["initial_sync_cursor"] = None
        elif initial_sync_cursor is not None:
            updates["initial_sync_cursor"] = initial_sync_cursor
        if last_history_sync_at is not None:
            updates["last_history_sync_at"] = _ensure_utc(last_history_sync_at)
        if last_reconcile_at is not None:
            updates["last_reconcile_at"] = _ensure_utc(last_reconcile_at)
        if last_full_rebuild_at is not None:
            updates["last_full_rebuild_at"] = _ensure_utc(last_full_rebuild_at)
        if clear_error:
            updates["last_error"] = None
        elif last_error is not None:
            updates["last_error"] = last_error

        doc = self._db["mailbox_sync_state"].find_one_and_update(
            {"user_id": user_id, "mailbox_account_id": mailbox_account_id, **self._lease_filter()},
            {
                "$set": updates,
                "$setOnInsert": {
                    "_id": mailbox_account_id,
                    "user_id": user_id,
                    "mailbox_account_id": mailbox_account_id,
                    "created_at": now,
                },
            },
            upsert=self._sync_lease is None,
            return_document=ReturnDocument.AFTER,
        )
        if doc is None and self._sync_lease:
            raise SyncLeaseLost("Checkpoint rejected")
        return _strip_id(doc) or {}

    def enqueue_sync_job(
        self,
        first: str | None = None,
        second: str | None = None,
        third: str | None = None,
        *,
        user_id: str | None = None,
        mailbox_account_id: str | None = None,
        job_type: str | None = None,
        payload: dict[str, Any] | None = None,
        run_after: datetime | None = None,
        priority: int = 10,
        max_attempts: int = 5,
    ) -> dict[str, Any]:
        """Idempotently enqueue or merge a pending sync job via active partial unique index."""
        if user_id is not None and mailbox_account_id is not None and job_type is not None:
            resolved_user_id = user_id
            resolved_mailbox_id = mailbox_account_id
            resolved_job_type = job_type
        elif first is not None and second is not None and third is not None:
            resolved_user_id, resolved_mailbox_id = self._resolve_mailbox_and_user(first, second)
            resolved_job_type = third
        else:
            raise ValueError("user_id, mailbox_account_id, and job_type are required")

        now = _utcnow()
        effective_run_after = _ensure_utc(run_after) if run_after is not None else now
        job_payload = dict(payload or {})
        job_id = str(uuid.uuid4())
        new_doc: dict[str, Any] = {
            "_id": job_id,
            "id": job_id,
            "job_id": job_id,
            "user_id": resolved_user_id,
            "mailbox_account_id": resolved_mailbox_id,
            "account_id": resolved_mailbox_id,
            "job_type": resolved_job_type,
            "status": "pending",
            "priority": priority,
            "payload": job_payload,
            "attempts": 0,
            "requested_generation": 1,
            "max_attempts": max_attempts,
            "run_after": effective_run_after,
            "next_attempt_at": effective_run_after,
            "lease_owner": None,
            "lease_expires_at": None,
            "last_error": None,
            "created_at": now,
            "updated_at": now,
            "completed_at": None,
        }

        try:
            self._db["mail_sync_jobs"].insert_one(new_doc)
            return _strip_id(new_doc) or {}
        except DuplicateKeyError:
            # Atomically mark additional work, even when the current job is running.
            existing = self._db["mail_sync_jobs"].find_one_and_update(
                {
                    "mailbox_account_id": resolved_mailbox_id,
                    "job_type": resolved_job_type,
                    "status": {"$in": ["pending", "running"]},
                },
                {"$inc": {"requested_generation": 1}, "$set": {"updated_at": now}},
                return_document=ReturnDocument.AFTER,
            )
            if existing is not None:
                return _strip_id(existing) or {}
            # Completion raced with insertion. A new job is now permitted by the unique index.
            return self.enqueue_sync_job(
                user_id=resolved_user_id,
                mailbox_account_id=resolved_mailbox_id,
                job_type=resolved_job_type,
                payload=job_payload,
                run_after=run_after,
                priority=priority,
                max_attempts=max_attempts,
            )

    def claim_next_sync_job(
        self,
        worker_id: str,
        lease_seconds: int = 120,
        *,
        now: datetime | None = None,
    ) -> dict[str, Any] | None:
        """Atomically lease the highest-priority due or expired-lease sync job."""
        worker_id = f"{worker_id}:{uuid.uuid4().hex}"
        current_time = _ensure_utc(now) if now is not None else _utcnow()
        lease_until = current_time + timedelta(seconds=lease_seconds)
        job = self._db["mail_sync_jobs"].find_one_and_update(
            {
                "$or": [
                    {"status": "pending", "run_after": {"$lte": current_time}},
                    {"status": "pending", "next_attempt_at": {"$lte": current_time}},
                    {"status": "running", "lease_expires_at": {"$lte": current_time}},
                ]
            },
            {
                "$set": {
                    "status": "running",
                    "lease_owner": worker_id,
                    "claim_owner": worker_id,
                    "lease_expires_at": lease_until,
                    "updated_at": current_time,
                },
                "$inc": {"attempts": 1, "requested_generation": 0},
            },
            sort=[("priority", DESCENDING), ("run_after", ASCENDING), ("created_at", ASCENDING)],
            return_document=ReturnDocument.AFTER,
        )
        if job is None:
            return None
        normalized = _strip_id(job) or {}
        if "id" not in normalized:
            normalized["id"] = str(job["_id"])
        if "mailbox_account_id" not in normalized and "account_id" in normalized:
            normalized["mailbox_account_id"] = normalized["account_id"]
        if "payload" not in normalized or normalized["payload"] is None:
            normalized["payload"] = (
                {"history_id": normalized["target_history_id"]}
                if normalized.get("target_history_id")
                else {}
            )
        return normalized

    def defer_busy_sync_job(self, job_id: str, owner: str) -> None:
        """Mailbox contention does not consume the provider retry budget."""
        now = _utcnow()
        retry_at = now + timedelta(seconds=5)
        self._db["mail_sync_jobs"].update_one(
            {
                "id": job_id,
                "lease_owner": owner,
                "status": "running",
                "lease_expires_at": {"$gt": now},
            },
            {
                "$set": {
                    "status": "pending",
                    "run_after": retry_at,
                    "next_attempt_at": retry_at,
                    "lease_owner": None,
                    "claim_owner": None,
                    "lease_expires_at": None,
                },
                "$inc": {"attempts": -1},
            },
        )

    def complete_sync_job(self, job_id: str, worker_id: str, generation: int = 1) -> bool:
        """Complete only the captured generation; newer notifications remain pending."""
        self.assert_sync_lease()
        now = _utcnow()
        query = {
            "id": job_id,
            "lease_owner": worker_id,
            "status": "running",
            "lease_expires_at": {"$gt": now},
        }
        result = self._db["mail_sync_jobs"].find_one_and_update(
            {**query, "requested_generation": generation},
            {
                "$set": {
                    "status": "completed",
                    "completed_at": now,
                    "lease_owner": None,
                    "claim_owner": None,
                    "lease_expires_at": None,
                }
            },
            return_document=ReturnDocument.AFTER,
        )
        if result is not None:
            return True
        result = self._db["mail_sync_jobs"].find_one_and_update(
            query,
            {
                "$set": {
                    "status": "pending",
                    "lease_owner": None,
                    "claim_owner": None,
                    "lease_expires_at": None,
                    "run_after": now,
                    "next_attempt_at": now,
                    "attempts": 0,
                }
            },
            return_document=ReturnDocument.AFTER,
        )
        return result is not None

    def fail_sync_job(
        self,
        job_id: str,
        worker_id: str | None = None,
        error: str = "",
        *,
        retry_after_seconds: int | None = None,
        retry_at: datetime | None = None,
        dead_letter: bool = False,
    ) -> dict[str, Any] | None:
        """Reschedule a failed sync job with backoff or mark permanently failed."""
        now = _utcnow()
        query: dict[str, Any] = {"$or": [{"id": job_id}, {"_id": job_id}]}
        if worker_id is not None:
            query.update(
                {"lease_owner": worker_id, "status": "running", "lease_expires_at": {"$gt": now}}
            )
        existing = self._db["mail_sync_jobs"].find_one(query)
        if existing is None:
            return None

        attempts = int(existing.get("attempts", 0))
        max_attempts = int(existing.get("max_attempts", 5))

        if not dead_letter and retry_at is not None:
            next_status = "pending"
            next_run_after = _ensure_utc(retry_at)
        elif not dead_letter and retry_after_seconds is not None and attempts < max_attempts:
            next_status = "pending"
            next_run_after = now + timedelta(seconds=max(1, int(retry_after_seconds)))
        else:
            next_status = "failed"
            next_run_after = existing.get("run_after") or existing.get("next_attempt_at") or now

        updated = self._db["mail_sync_jobs"].find_one_and_update(
            query,
            {
                "$set": {
                    "status": next_status,
                    "run_after": next_run_after,
                    "next_attempt_at": next_run_after,
                    "lease_owner": None,
                    "claim_owner": None,
                    "lease_expires_at": None,
                    "last_error": error,
                    "updated_at": now,
                }
            },
            return_document=ReturnDocument.AFTER,
        )
        return _strip_id(updated)

    # ------------------------------------------------------------------
    # Labels, Threads, and Messages
    # ------------------------------------------------------------------

    def upsert_labels(
        self,
        first: str,
        second: str,
        labels: list[dict[str, Any]],
    ) -> int:
        """Upsert Gmail labels for a user's mailbox."""
        user_id, mailbox_account_id = self._resolve_mailbox_and_user(first, second)
        now = _utcnow()
        count = 0
        for label in labels:
            ext_id = str(label.get("external_label_id") or label.get("id") or "").strip()
            if not ext_id:
                continue
            label_doc_id = f"{mailbox_account_id}:{ext_id}"
            self._db["mail_labels"].find_one_and_update(
                {
                    "user_id": user_id,
                    "mailbox_account_id": mailbox_account_id,
                    "external_label_id": ext_id,
                },
                {
                    "$set": {
                        "name": str(label.get("name") or ext_id),
                        "type": str(label.get("type") or "user").lower(),
                        "message_list_visibility": label.get(
                            "message_list_visibility", label.get("messageListVisibility")
                        ),
                        "label_list_visibility": label.get(
                            "label_list_visibility", label.get("labelListVisibility")
                        ),
                        "color": label.get("color"),
                        "messages_total": int(
                            label.get("messages_total") or label.get("messagesTotal") or 0
                        ),
                        "messages_unread": int(
                            label.get("messages_unread") or label.get("messagesUnread") or 0
                        ),
                        "threads_total": int(
                            label.get("threads_total") or label.get("threadsTotal") or 0
                        ),
                        "threads_unread": int(
                            label.get("threads_unread") or label.get("threadsUnread") or 0
                        ),
                        "updated_at": now,
                    },
                    "$setOnInsert": {
                        "_id": label_doc_id,
                        "id": label_doc_id,
                        "user_id": user_id,
                        "mailbox_account_id": mailbox_account_id,
                        "external_label_id": ext_id,
                        "created_at": now,
                    },
                },
                upsert=True,
            )
            count += 1
        return count

    def list_labels(
        self,
        user_id: str,
        *,
        mailbox_account_id: str | None = None,
    ) -> list[dict[str, Any]]:
        """List synced labels strictly scoped to `user_id`."""
        query: dict[str, Any] = {"user_id": user_id}
        if mailbox_account_id:
            query["mailbox_account_id"] = mailbox_account_id
        cursor = (
            self._db["mail_labels"].find(query).sort([("type", ASCENDING), ("name", ASCENDING)])
        )
        return _strip_ids(cursor)

    def _recompute_thread_summary(
        self,
        user_id: str,
        mailbox_account_id: str,
        thread_id: str,
    ) -> dict[str, Any] | None:
        self.assert_sync_lease()
        msgs = list(
            self._db["mail_messages"]
            .find(
                {
                    "user_id": user_id,
                    "mailbox_account_id": mailbox_account_id,
                    "thread_id": thread_id,
                    "is_deleted": {"$ne": True},
                }
            )
            .sort([("internal_date", ASCENDING), ("id", ASCENDING)])
        )
        if not msgs:
            self._db["mail_threads"].delete_one(
                {
                    "user_id": user_id,
                    "mailbox_account_id": mailbox_account_id,
                    "id": thread_id,
                    **self._document_generation_filter(),
                }
            )
            return None

        label_union: list[str] = []
        seen_labels: set[str] = set()
        participants: list[dict[str, str]] = []
        participant_emails: list[str] = []
        seen_emails: set[str] = set()

        subject = ""
        has_draft = False
        is_unread = False
        is_starred = False
        is_important = False
        has_attachments = False

        for msg in msgs:
            if not subject and msg.get("subject"):
                subject = str(msg["subject"])
            if msg.get("is_draft"):
                has_draft = True
            if msg.get("is_unread"):
                is_unread = True
            msg_labels = [str(lbl) for lbl in (msg.get("label_ids") or [])]
            if msg.get("is_starred") or "STARRED" in msg_labels:
                is_starred = True
            if "IMPORTANT" in msg_labels:
                is_important = True
            if msg.get("has_attachments") or bool(msg.get("attachments")):
                has_attachments = True

            for lbl in msg_labels:
                if lbl not in seen_labels:
                    seen_labels.add(lbl)
                    label_union.append(lbl)

            addr_candidates: list[dict[str, str]] = []
            from_entry = msg.get("from_addr") or msg.get("from")
            if isinstance(from_entry, dict):
                addr_candidates.append(from_entry)
            for field in ("to_addrs", "to", "cc_addrs", "cc"):
                if isinstance(msg.get(field), list):
                    addr_candidates.extend(a for a in msg[field] if isinstance(a, dict))
            for addr in addr_candidates:
                email_val = str(addr.get("email") or "").strip().lower()
                if email_val and email_val not in seen_emails:
                    seen_emails.add(email_val)
                    participant_emails.append(email_val)
                    participants.append(
                        {"name": str(addr.get("name") or "").strip(), "email": email_val}
                    )

        latest = msgs[-1]
        if not subject:
            subject = str(latest.get("subject") or "")
        folders, category = _derive_folders_and_category(label_union, has_draft=has_draft)
        now = _utcnow()
        last_message_at = _ensure_utc(latest.get("internal_date") or now)

        updated = self._db["mail_threads"].find_one_and_update(
            {
                "user_id": user_id,
                "mailbox_account_id": mailbox_account_id,
                "id": thread_id,
                **self._document_generation_filter(),
            },
            {
                "$set": {
                    **self._document_generation(),
                    "subject": subject,
                    "snippet": str(latest.get("snippet") or ""),
                    "participants": participants,
                    "participant_emails": participant_emails,
                    "label_ids": label_union,
                    "folders": folders,
                    "category": category,
                    "is_unread": is_unread,
                    "is_starred": is_starred,
                    "is_important": is_important,
                    "has_attachments": has_attachments,
                    "message_count": len(msgs),
                    "last_message_at": last_message_at,
                    "last_message_id": str(latest.get("id") or latest.get("_id")),
                    "updated_at": now,
                }
            },
            return_document=ReturnDocument.AFTER,
        )
        return _strip_id(updated)

    def upsert_message_and_thread(
        self,
        first: str | None = None,
        second: str | None = None,
        third: dict[str, Any] | None = None,
        fourth: dict[str, Any] | None = None,
        *,
        user_id: str | None = None,
        mailbox_account_id: str | None = None,
        message_data: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Idempotently upsert a message on `(mailbox_account_id, external_message_id)`."""
        if fourth is not None and first is not None and second is not None:
            resolved_user_id, resolved_mailbox_id = self._resolve_mailbox_and_user(first, second)
            msg_in = dict(fourth)
            if third and "gmail_thread_id" in third and "gmail_thread_id" not in msg_in:
                msg_in["gmail_thread_id"] = third["gmail_thread_id"]
        elif user_id is not None and mailbox_account_id is not None and message_data is not None:
            resolved_user_id = user_id
            resolved_mailbox_id = mailbox_account_id
            msg_in = dict(message_data)
        else:
            raise ValueError("Invalid arguments to upsert_message_and_thread")

        self.assert_sync_lease()
        now = _utcnow()
        ext_message_id = str(
            msg_in.get("external_message_id") or msg_in.get("gmail_message_id") or ""
        ).strip()
        ext_thread_id = str(
            msg_in.get("external_thread_id") or msg_in.get("gmail_thread_id") or ext_message_id
        ).strip()
        if not ext_message_id:
            raise ValueError("external_message_id / gmail_message_id is required")

        previous = self._db["mail_messages"].find_one(
            {"mailbox_account_id": resolved_mailbox_id, "external_message_id": ext_message_id}
        )
        if previous and previous.get("is_deleted"):
            return {"message": _strip_id(previous), "thread": None}
        new_thread_uuid = str(uuid.uuid4())
        thread_doc = self._db["mail_threads"].find_one_and_update(
            {"mailbox_account_id": resolved_mailbox_id, "external_thread_id": ext_thread_id},
            {
                "$set": {"updated_at": now},
                "$setOnInsert": {
                    "_id": new_thread_uuid,
                    "id": new_thread_uuid,
                    "thread_id": new_thread_uuid,
                    "user_id": resolved_user_id,
                    "mailbox_account_id": resolved_mailbox_id,
                    "account_id": resolved_mailbox_id,
                    "external_thread_id": ext_thread_id,
                    "created_at": now,
                },
            },
            upsert=True,
            return_document=ReturnDocument.AFTER,
        )
        thread_id = str(thread_doc.get("id") or thread_doc.get("_id"))

        label_ids = [str(lbl) for lbl in (msg_in.get("label_ids") or [])]
        internal_date_raw = msg_in.get("internal_date") or now
        internal_date = _ensure_utc(internal_date_raw)
        sent_at_raw = msg_in.get("sent_at")
        sent_at = _ensure_utc(sent_at_raw) if isinstance(sent_at_raw, datetime) else internal_date
        attachments = list(msg_in.get("attachments") or [])

        from_addr = _normalize_addr(msg_in.get("from_addr") or msg_in.get("from"))
        to_addrs = _normalize_addr_list(msg_in.get("to_addrs") or msg_in.get("to"))
        cc_addrs = _normalize_addr_list(msg_in.get("cc_addrs") or msg_in.get("cc"))
        bcc_addrs = _normalize_addr_list(msg_in.get("bcc_addrs") or msg_in.get("bcc"))
        reply_to_addrs = _normalize_addr_list(
            msg_in.get("reply_to_addrs") or msg_in.get("reply_to")
        )
        body_text = str(msg_in.get("body_text") or msg_in.get("text_body") or "")
        body_html_sanitized = str(
            msg_in.get("body_html_sanitized") or msg_in.get("html_body_sanitized") or ""
        )
        internet_msg_id = msg_in.get("internet_message_id") or msg_in.get("rfc822_message_id")

        msg_fields: dict[str, Any] = {
            **self._document_generation(),
            "is_deleted": False,
            "user_id": resolved_user_id,
            "mailbox_account_id": resolved_mailbox_id,
            "account_id": resolved_mailbox_id,
            "thread_id": thread_id,
            "external_message_id": ext_message_id,
            "external_thread_id": ext_thread_id,
            "internet_message_id": internet_msg_id,
            "in_reply_to": msg_in.get("in_reply_to"),
            "references": list(msg_in.get("references") or []),
            "history_id": str(msg_in["history_id"])
            if msg_in.get("history_id") is not None
            else None,
            "internal_date": internal_date,
            "sent_at": sent_at,
            "subject": str(msg_in.get("subject") or ""),
            "snippet": str(msg_in.get("snippet") or ""),
            "from_addr": from_addr,
            "from": from_addr,
            "to_addrs": to_addrs,
            "cc_addrs": cc_addrs,
            "bcc_addrs": bcc_addrs,
            "reply_to_addrs": reply_to_addrs,
            "label_ids": label_ids,
            "is_unread": bool(msg_in.get("is_unread", "UNREAD" in label_ids)),
            "is_starred": bool(msg_in.get("is_starred", "STARRED" in label_ids)),
            "is_draft": bool(msg_in.get("is_draft", "DRAFT" in label_ids)),
            "has_attachments": bool(msg_in.get("has_attachments", bool(attachments))),
            "body_text": body_text,
            "body_html_sanitized": body_html_sanitized,
            "html_body_sanitized": body_html_sanitized,
            "attachments": attachments,
            "size_estimate": int(msg_in.get("size_estimate") or 0),
            "updated_at": now,
        }

        new_msg_uuid = str(uuid.uuid4())
        upserted_msg = self._db["mail_messages"].find_one_and_update(
            {
                "mailbox_account_id": resolved_mailbox_id,
                "external_message_id": ext_message_id,
                "is_deleted": {"$ne": True},
                **self._document_generation_filter(),
            },
            {
                "$set": msg_fields,
                "$setOnInsert": {
                    "_id": new_msg_uuid,
                    "id": new_msg_uuid,
                    "created_at": now,
                },
            },
            upsert=True,
            return_document=ReturnDocument.AFTER,
        )

        updated_thread = self._recompute_thread_summary(
            resolved_user_id, resolved_mailbox_id, thread_id
        )
        return {
            "thread": updated_thread or _strip_id(thread_doc),
            "message": _strip_id(upserted_msg),
        }

    def delete_message(self, mailbox_account_id: str, external_message_id: str) -> bool:
        self.assert_sync_lease()
        existing = self._db["mail_messages"].find_one(
            {"mailbox_account_id": mailbox_account_id, "external_message_id": external_message_id}
        )
        user_id = (existing or {}).get("user_id") or (self._sync_lease or {}).get("user_id")
        if not user_id:
            return False
        return self.delete_message_and_recompute_thread(
            user_id, mailbox_account_id, external_message_id
        )

    def delete_message_and_recompute_thread(
        self, user_id: str, mailbox_account_id: str, external_message_id: str
    ) -> bool:
        self.assert_sync_lease()
        query = {
            "user_id": user_id,
            "mailbox_account_id": mailbox_account_id,
            "external_message_id": external_message_id,
            **self._document_generation_filter(),
        }
        existing = self._db["mail_messages"].find_one(query)
        try:
            self._db["mail_messages"].update_one(
                query,
                {
                    "$set": {
                        "is_deleted": True,
                        "updated_at": _utcnow(),
                        **self._document_generation(),
                    },
                    "$setOnInsert": {"_id": str(uuid.uuid4())},
                },
                upsert=True,
            )
        except DuplicateKeyError:
            raise SyncLeaseLost("Newer message state already exists") from None
        if existing and existing.get("thread_id"):
            self._recompute_thread_summary(user_id, mailbox_account_id, existing["thread_id"])
        return True

    def _compute_unread_counts(
        self,
        user_id: str,
        *,
        mailbox_account_id: str | None = None,
    ) -> dict[str, int]:
        base_filter: dict[str, Any] = {"user_id": user_id, "is_unread": True}
        if mailbox_account_id:
            base_filter["mailbox_account_id"] = mailbox_account_id

        counts: dict[str, int] = {
            "inbox": 0,
            "starred": 0,
            "sent": 0,
            "drafts": 0,
            "archive": 0,
            "spam": 0,
            "trash": 0,
            "all": 0,
        }
        for doc in self._db["mail_threads"].find(base_filter, {"folders": 1}):
            for folder_name in doc.get("folders") or []:
                if folder_name in counts:
                    counts[folder_name] += 1
        return counts

    def _paginate_threads(
        self,
        query: dict[str, Any],
        *,
        sort: str,
        cursor: str | None,
        limit: int,
    ) -> tuple[list[dict[str, Any]], str | None]:
        clamped_limit = max(1, min(limit, 100))
        sort_dir = ASCENDING if sort == "oldest" else DESCENDING
        decoded_cursor = _decode_thread_cursor(cursor)

        paged_query = dict(query)
        if decoded_cursor is not None:
            cursor_ts, cursor_id = decoded_cursor
            op = "$gt" if sort_dir == ASCENDING else "$lt"
            cursor_clause = {
                "$or": [
                    {"last_message_at": {op: cursor_ts}},
                    {"last_message_at": cursor_ts, "id": {op: cursor_id}},
                ]
            }
            if "$and" in paged_query:
                paged_query["$and"] = [*paged_query["$and"], cursor_clause]
            else:
                paged_query = {"$and": [paged_query, cursor_clause]}

        rows = _strip_ids(
            self._db["mail_threads"]
            .find(paged_query)
            .sort([("last_message_at", sort_dir), ("id", sort_dir)])
            .limit(clamped_limit + 1)
        )
        next_cursor: str | None = None
        if len(rows) > clamped_limit:
            rows = rows[:clamped_limit]
            last_item = rows[-1]
            if isinstance(last_item.get("last_message_at"), datetime):
                next_cursor = _encode_thread_cursor(
                    last_item["last_message_at"], str(last_item["id"])
                )
        return rows, next_cursor

    def list_threads(
        self,
        user_id: str,
        *,
        mailbox_account_id: str | None = None,
        folder: str | None = None,
        category: str | None = None,
        label_id: str | None = None,
        unread_only: bool = False,
        starred_only: bool = False,
        starred: bool | None = None,
        has_attachments: bool = False,
        sort: str = "newest",
        cursor: str | None = None,
        limit: int = 25,
    ) -> dict[str, Any]:
        """List cached threads for `user_id` with keyset pagination, filters, and unread counts."""
        query: dict[str, Any] = {"user_id": user_id}
        if mailbox_account_id:
            query["mailbox_account_id"] = mailbox_account_id

        if folder:
            norm_folder = folder.strip().lower()
            if norm_folder in {"trash", "spam"}:
                query["folders"] = norm_folder
            else:
                query["folders"] = {"$all": [norm_folder], "$nin": ["trash", "spam"]}

        if category:
            query["category"] = category.strip().lower()
        if label_id:
            query["label_ids"] = label_id.strip()
        if unread_only:
            query["is_unread"] = True
        if starred_only or starred:
            query["is_starred"] = True
        if has_attachments:
            query["has_attachments"] = True

        items, next_cursor = self._paginate_threads(
            query,
            sort=sort,
            cursor=cursor,
            limit=limit,
        )
        unread_counts = self._compute_unread_counts(user_id, mailbox_account_id=mailbox_account_id)
        return {
            "items": items,
            "next_cursor": next_cursor,
            "unread_counts": unread_counts,
        }

    def get_thread_with_messages(
        self,
        user_id: str,
        thread_id: str,
    ) -> dict[str, Any] | None:
        """Return a thread and its ordered messages strictly scoped to `user_id`."""
        thread = self._db["mail_threads"].find_one(
            {"user_id": user_id, "$or": [{"id": thread_id}, {"_id": thread_id}]}
        )
        if thread is None:
            return None
        messages = _strip_ids(
            self._db["mail_messages"]
            .find({"user_id": user_id, "thread_id": thread_id, "is_deleted": {"$ne": True}})
            .sort([("internal_date", ASCENDING), ("id", ASCENDING)])
        )
        return {
            "thread": _strip_id(thread),
            "messages": messages,
        }

    def search_cached_threads(
        self,
        user_id: str,
        query_text: str,
        *,
        mailbox_account_id: str | None = None,
        folder: str | None = None,
        has_attachment: bool | None = None,
        from_email: str | None = None,
        sort: str = "newest",
        cursor: str | None = None,
        limit: int = 25,
    ) -> dict[str, Any]:
        """Search cached user threads supporting basic operators and escaped regex terms."""
        clauses: list[dict[str, Any]] = [{"user_id": user_id}]
        if mailbox_account_id:
            clauses.append({"mailbox_account_id": mailbox_account_id})
        if folder:
            norm_folder = folder.strip().lower()
            if norm_folder in {"trash", "spam"}:
                clauses.append({"folders": norm_folder})
            else:
                clauses.append({"folders": {"$all": [norm_folder], "$nin": ["trash", "spam"]}})
        if has_attachment:
            clauses.append({"has_attachments": True})
        if from_email and from_email.strip():
            from_pattern = re.escape(from_email.strip())
            clauses.append(
                {
                    "$or": [
                        {"participant_emails": {"$regex": from_pattern, "$options": "i"}},
                        {"participants.name": {"$regex": from_pattern, "$options": "i"}},
                    ]
                }
            )

        tokens = [tok for tok in query_text.strip().split() if tok]
        free_terms: list[str] = []
        for token in tokens:
            lowered = token.lower()
            if lowered == "has:attachment":
                clauses.append({"has_attachments": True})
            elif lowered == "is:unread":
                clauses.append({"is_unread": True})
            elif lowered == "is:starred":
                clauses.append({"is_starred": True})
            elif lowered.startswith("from:") and len(token) > 5:
                pattern = re.escape(token[5:])
                clauses.append(
                    {
                        "$or": [
                            {"participant_emails": {"$regex": pattern, "$options": "i"}},
                            {"participants.name": {"$regex": pattern, "$options": "i"}},
                        ]
                    }
                )
            elif lowered.startswith("to:") and len(token) > 3:
                pattern = re.escape(token[3:])
                clauses.append(
                    {
                        "$or": [
                            {"participant_emails": {"$regex": pattern, "$options": "i"}},
                            {"participants.name": {"$regex": pattern, "$options": "i"}},
                        ]
                    }
                )
            elif lowered.startswith("subject:") and len(token) > 8:
                pattern = re.escape(token[8:])
                clauses.append({"subject": {"$regex": pattern, "$options": "i"}})
            else:
                free_terms.append(token)

        if free_terms:
            escaped = re.escape(" ".join(free_terms))
            clauses.append(
                {
                    "$or": [
                        {"subject": {"$regex": escaped, "$options": "i"}},
                        {"snippet": {"$regex": escaped, "$options": "i"}},
                        {"participant_emails": {"$regex": escaped, "$options": "i"}},
                        {"participants.name": {"$regex": escaped, "$options": "i"}},
                    ]
                }
            )

        query: dict[str, Any] = clauses[0] if len(clauses) == 1 else {"$and": clauses}
        items, next_cursor = self._paginate_threads(
            query,
            sort=sort,
            cursor=cursor,
            limit=limit,
        )
        return {
            "items": items,
            "next_cursor": next_cursor,
        }

    def apply_thread_batch_action(
        self,
        user_id: str,
        thread_ids: list[str],
        *,
        action: str,
        label_id: str | None = None,
    ) -> dict[str, Any]:
        """Apply a batch folder/label/read/star/delete action across user-owned threads."""
        clean_ids = [tid for tid in dict.fromkeys(thread_ids) if tid]
        if not clean_ids:
            return {"updated_count": 0, "thread_ids": [], "affected_mailboxes": []}

        threads = list(
            self._db["mail_threads"].find(
                {
                    "user_id": user_id,
                    "$or": [{"id": {"$in": clean_ids}}, {"_id": {"$in": clean_ids}}],
                }
            )
        )
        if not threads:
            return {"updated_count": 0, "thread_ids": [], "affected_mailboxes": []}

        matched_ids = [str(t.get("id") or t.get("_id")) for t in threads]
        affected_mailboxes = sorted({str(t["mailbox_account_id"]) for t in threads})
        now = _utcnow()
        norm_action = action.strip().lower()

        if norm_action == "delete_forever":
            self._db["mail_messages"].delete_many(
                {"user_id": user_id, "thread_id": {"$in": matched_ids}}
            )
            res = self._db["mail_threads"].delete_many(
                {"user_id": user_id, "id": {"$in": matched_ids}}
            )
            return {
                "updated_count": int(res.deleted_count),
                "thread_ids": matched_ids,
                "affected_mailboxes": affected_mailboxes,
            }

        msg_filter = {"user_id": user_id, "thread_id": {"$in": matched_ids}}
        if norm_action == "mark_read":
            self._db["mail_messages"].update_many(
                msg_filter,
                {
                    "$pull": {"label_ids": "UNREAD"},
                    "$set": {"is_unread": False, "updated_at": now},
                },
            )
        elif norm_action == "mark_unread":
            for thread in threads:
                tid = str(thread.get("id") or thread.get("_id"))
                latest = self._db["mail_messages"].find_one(
                    {"user_id": user_id, "thread_id": tid},
                    sort=[("internal_date", DESCENDING)],
                )
                if latest is not None:
                    self._db["mail_messages"].update_one(
                        {"user_id": user_id, "id": latest.get("id") or latest.get("_id")},
                        {
                            "$addToSet": {"label_ids": "UNREAD"},
                            "$set": {"is_unread": True, "updated_at": now},
                        },
                    )
        elif norm_action == "star":
            self._db["mail_messages"].update_many(
                msg_filter,
                {
                    "$addToSet": {"label_ids": "STARRED"},
                    "$set": {"is_starred": True, "updated_at": now},
                },
            )
        elif norm_action == "unstar":
            self._db["mail_messages"].update_many(
                msg_filter,
                {
                    "$pull": {"label_ids": "STARRED"},
                    "$set": {"is_starred": False, "updated_at": now},
                },
            )
        elif norm_action == "archive":
            self._db["mail_messages"].update_many(
                msg_filter,
                {"$pull": {"label_ids": "INBOX"}, "$set": {"updated_at": now}},
            )
        elif norm_action == "unarchive":
            self._db["mail_messages"].update_many(
                msg_filter,
                {
                    "$addToSet": {"label_ids": "INBOX"},
                    "$pull": {"label_ids": "TRASH"},
                    "$set": {"updated_at": now},
                },
            )
        elif norm_action == "trash":
            self._db["mail_messages"].update_many(
                msg_filter,
                {
                    "$addToSet": {"label_ids": "TRASH"},
                    "$pull": {"label_ids": "INBOX"},
                    "$set": {"updated_at": now},
                },
            )
        elif norm_action == "untrash":
            self._db["mail_messages"].update_many(
                msg_filter,
                {"$pull": {"label_ids": "TRASH"}, "$set": {"updated_at": now}},
            )
        elif norm_action == "add_label" and label_id:
            self._db["mail_messages"].update_many(
                msg_filter,
                {"$addToSet": {"label_ids": label_id}, "$set": {"updated_at": now}},
            )
        elif norm_action == "remove_label" and label_id:
            self._db["mail_messages"].update_many(
                msg_filter,
                {"$pull": {"label_ids": label_id}, "$set": {"updated_at": now}},
            )
        else:
            raise MailRepositoryError("INVALID_BATCH_ACTION", f"Unsupported batch action: {action}")

        updated_count = 0
        for thread in threads:
            recomputed = self._recompute_thread_summary(
                user_id,
                str(thread["mailbox_account_id"]),
                str(thread.get("id") or thread.get("_id")),
            )
            if recomputed is not None:
                updated_count += 1

        return {
            "updated_count": updated_count,
            "thread_ids": matched_ids,
            "affected_mailboxes": affected_mailboxes,
        }

    # ------------------------------------------------------------------
    # GridFS Attachments
    # ------------------------------------------------------------------

    def store_attachment_blob(
        self,
        *,
        filename: str,
        content: bytes,
        content_type: str = "application/octet-stream",
        metadata: dict[str, Any] | None = None,
    ) -> str:
        """Upload binary attachment content into GridFS and return its string file ID."""
        bucket = self._require_bucket()
        blob_meta = dict(metadata or {})
        blob_meta["content_type"] = content_type
        file_id = bucket.upload_from_stream(filename, content, metadata=blob_meta)
        return str(file_id)

    def open_attachment_blob(self, gridfs_file_id: str | Any) -> Any:
        """Open a GridFS download stream (context-manager compatible)."""
        bucket = self._require_bucket()
        return bucket.open_download_stream(_to_object_id_or_raw(gridfs_file_id))

    def open_attachment_blob_with_metadata(
        self, gridfs_file_id: str | Any
    ) -> tuple[Any, dict[str, Any]]:
        """Open a GridFS download stream and return `(stream, file_metadata)`."""
        stream = self.open_attachment_blob(gridfs_file_id)
        meta = {
            "filename": getattr(stream, "filename", "attachment"),
            "length": int(getattr(stream, "length", 0) or 0),
            "metadata": dict(getattr(stream, "metadata", None) or {}),
        }
        return stream, meta

    def delete_attachment_blob(self, gridfs_file_id: str | Any) -> bool:
        """Delete a GridFS blob by file ID; returns False if already missing."""
        bucket = self._require_bucket()
        try:
            bucket.delete(_to_object_id_or_raw(gridfs_file_id))
            return True
        except NoFile:
            return False

    def register_incoming_attachment_cache(
        self,
        *,
        user_id: str,
        mailbox_account_id: str,
        message_id: str,
        attachment_id: str,
        gridfs_file_id: str,
        filename: str,
        mime_type: str,
        size_bytes: int,
        sha256: str | None = None,
        ttl_hours: int = 24,
    ) -> dict[str, Any]:
        """Record a cached incoming attachment GridFS reference with TTL expiration."""
        now = _utcnow()
        expires_at = now + timedelta(hours=max(1, ttl_hours))
        doc = self._db["mail_incoming_attachments"].find_one_and_update(
            {
                "user_id": user_id,
                "mailbox_account_id": mailbox_account_id,
                "message_id": message_id,
                "attachment_id": attachment_id,
            },
            {
                "$set": {
                    "gridfs_file_id": gridfs_file_id,
                    "filename": filename,
                    "mime_type": mime_type,
                    "size_bytes": int(size_bytes),
                    "sha256": sha256,
                    "expires_at": expires_at,
                    "updated_at": now,
                },
                "$setOnInsert": {
                    "id": str(uuid.uuid4()),
                    "user_id": user_id,
                    "mailbox_account_id": mailbox_account_id,
                    "message_id": message_id,
                    "attachment_id": attachment_id,
                    "created_at": now,
                },
            },
            upsert=True,
            return_document=ReturnDocument.AFTER,
        )
        return _strip_id(doc) or {}

    def get_incoming_attachment_cache(
        self,
        user_id: str,
        mailbox_account_id: str,
        message_id: str,
        attachment_id: str,
    ) -> dict[str, Any] | None:
        """Retrieve a cached incoming attachment entry strictly scoped to `user_id`."""
        doc = self._db["mail_incoming_attachments"].find_one(
            {
                "user_id": user_id,
                "mailbox_account_id": mailbox_account_id,
                "message_id": message_id,
                "attachment_id": attachment_id,
            }
        )
        return _strip_id(doc)

    def delete_expired_incoming_blobs(self, *, now: datetime | None = None) -> int:
        """Purge expired incoming attachment metadata records and their GridFS blobs."""
        current_time = _ensure_utc(now) if now is not None else _utcnow()
        expired = list(
            self._db["mail_incoming_attachments"].find({"expires_at": {"$lte": current_time}})
        )
        if not expired:
            return 0
        deleted = 0
        for item in expired:
            file_id = item.get("gridfs_file_id")
            if file_id is not None and self._gridfs_bucket is not None:
                with contextlib.suppress(NoFile):
                    self._gridfs_bucket.delete(_to_object_id_or_raw(file_id))
            res = self._db["mail_incoming_attachments"].delete_one({"id": item["id"]})
            deleted += int(res.deleted_count)
        return deleted

    # ------------------------------------------------------------------
    # Drafts & Send Jobs
    # ------------------------------------------------------------------

    def create_draft(
        self,
        *,
        user_id: str,
        mailbox_account_id: str,
        thread_id: str | None = None,
        reply_to_message_id: str | None = None,
        mode: str = "new",
        to_addrs: list[dict[str, Any]] | None = None,
        cc_addrs: list[dict[str, Any]] | None = None,
        bcc_addrs: list[dict[str, Any]] | None = None,
        subject: str = "",
        body_html: str = "",
        body_text: str = "",
        attachment_ids: list[str] | None = None,
    ) -> dict[str, Any]:
        """Create a new active compose draft starting at `revision=1`."""
        now = _utcnow()
        draft_id = str(uuid.uuid4())
        doc: dict[str, Any] = {
            "_id": draft_id,
            "id": draft_id,
            "draft_id": draft_id,
            "user_id": user_id,
            "mailbox_account_id": mailbox_account_id,
            "account_id": mailbox_account_id,
            "thread_id": thread_id,
            "reply_to_message_id": reply_to_message_id,
            "mode": mode,
            "to_addrs": _normalize_addr_list(to_addrs or []),
            "cc_addrs": _normalize_addr_list(cc_addrs or []),
            "bcc_addrs": _normalize_addr_list(bcc_addrs or []),
            "subject": subject,
            "body_html": body_html,
            "body_text": body_text,
            "html_body": body_html,
            "text_body": body_text,
            "attachment_ids": list(attachment_ids or []),
            "revision": 1,
            "external_draft_id": None,
            "is_discarded": False,
            "status": "active",
            "created_at": now,
            "updated_at": now,
        }
        self._db["mail_drafts"].insert_one(doc)
        return _strip_id(doc) or {}

    def update_draft_cas(
        self,
        user_id: str,
        draft_id: str,
        *,
        expected_revision: int,
        updates: dict[str, Any],
    ) -> dict[str, Any]:
        """Atomically update a draft checking `expected_revision`; raises on conflict."""
        clean_updates: dict[str, Any] = {}
        for key, value in updates.items():
            if key not in _DRAFT_UPDATABLE_FIELDS:
                continue
            if key in {"to_addrs", "cc_addrs", "bcc_addrs"}:
                clean_updates[key] = _normalize_addr_list(value)
            elif key == "attachment_ids":
                clean_updates[key] = [str(item) for item in (value or [])]
            elif key in {"body_html", "html_body"}:
                clean_updates["body_html"] = value
                clean_updates["html_body"] = value
            elif key in {"body_text", "text_body"}:
                clean_updates["body_text"] = value
                clean_updates["text_body"] = value
            else:
                clean_updates[key] = value

        clean_updates["updated_at"] = _utcnow()
        updated = self._db["mail_drafts"].find_one_and_update(
            {
                "user_id": user_id,
                "$or": [{"id": draft_id}, {"_id": draft_id}],
                "revision": expected_revision,
                "status": {"$in": ["active", None]},
                "is_discarded": {"$ne": True},
            },
            {
                "$set": clean_updates,
                "$inc": {"revision": 1},
            },
            return_document=ReturnDocument.AFTER,
        )
        if updated is not None:
            return _strip_id(updated) or {}

        latest = self.get_draft(user_id, draft_id)
        if latest is None:
            raise DraftNotFoundError("DRAFT_NOT_FOUND", "Draft not found")
        raise DraftRevisionConflictError(latest)

    def get_draft(self, first: str, second: str) -> dict[str, Any] | None:
        """Return a draft strictly scoped to the owning user."""
        doc = self._db["mail_drafts"].find_one(
            {"user_id": first, "$or": [{"id": second}, {"_id": second}]}
        )
        if doc is None:
            doc = self._db["mail_drafts"].find_one(
                {"user_id": second, "$or": [{"id": first}, {"_id": first}]}
            )
        return _strip_id(doc)

    def list_drafts(
        self,
        user_id: str,
        *,
        mailbox_account_id: str | None = None,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        """List active drafts owned by `user_id`."""
        query: dict[str, Any] = {
            "user_id": user_id,
            "is_discarded": {"$ne": True},
        }
        if mailbox_account_id:
            query["$or"] = [
                {"mailbox_account_id": mailbox_account_id},
                {"account_id": mailbox_account_id},
            ]
        cursor = (
            self._db["mail_drafts"]
            .find(query)
            .sort([("updated_at", DESCENDING)])
            .limit(max(1, min(limit, 100)))
        )
        return _strip_ids(cursor)

    def discard_draft(self, user_id: str, draft_id: str) -> bool:
        """Discard a draft and purge its draft attachment metadata and GridFS blobs."""
        existing = self._db["mail_drafts"].find_one(
            {"user_id": user_id, "$or": [{"id": draft_id}, {"_id": draft_id}]}
        )
        if existing is None:
            return False

        if self._gridfs_bucket is not None:
            for att in self._db["mail_draft_attachments"].find(
                {"user_id": user_id, "draft_id": draft_id}
            ):
                file_id = att.get("gridfs_file_id") or att.get("gridfs_id")
                if file_id is not None:
                    with contextlib.suppress(NoFile):
                        self._gridfs_bucket.delete(_to_object_id_or_raw(file_id))

        self._db["mail_draft_attachments"].delete_many({"user_id": user_id, "draft_id": draft_id})
        res = self._db["mail_drafts"].delete_one(
            {"user_id": user_id, "$or": [{"id": draft_id}, {"_id": draft_id}]}
        )
        return bool(res.deleted_count > 0)

    def create_draft_attachment(
        self,
        *,
        user_id: str,
        draft_id: str,
        mailbox_account_id: str,
        gridfs_file_id: str,
        filename: str,
        mime_type: str,
        size_bytes: int,
        sha256: str | None = None,
    ) -> dict[str, Any]:
        """Register an uploaded GridFS attachment against a user-owned draft."""
        draft = self.get_draft(user_id, draft_id)
        if draft is None:
            raise DraftNotFoundError("DRAFT_NOT_FOUND", "Draft not found")

        now = _utcnow()
        att_id = str(uuid.uuid4())
        doc: dict[str, Any] = {
            "_id": att_id,
            "id": att_id,
            "user_id": user_id,
            "draft_id": draft_id,
            "mailbox_account_id": mailbox_account_id,
            "gridfs_file_id": gridfs_file_id,
            "gridfs_id": gridfs_file_id,
            "filename": filename,
            "mime_type": mime_type,
            "size_bytes": int(size_bytes),
            "sha256": sha256,
            "created_at": now,
        }
        self._db["mail_draft_attachments"].insert_one(doc)
        self._db["mail_drafts"].update_one(
            {"user_id": user_id, "$or": [{"id": draft_id}, {"_id": draft_id}]},
            {"$addToSet": {"attachment_ids": att_id}, "$set": {"updated_at": now}},
        )
        return _strip_id(doc) or {}

    def list_draft_attachments(self, first: str, second: str) -> list[dict[str, Any]]:
        """List attachments belonging to a user's draft."""
        draft = self.get_draft(first, second)
        if draft is not None:
            resolved_user_id = str(draft["user_id"])
            resolved_draft_id = str(draft.get("id") or draft.get("draft_id"))
        else:
            resolved_user_id = first
            resolved_draft_id = second

        items = _strip_ids(
            self._db["mail_draft_attachments"]
            .find({"user_id": resolved_user_id, "draft_id": resolved_draft_id})
            .sort([("created_at", ASCENDING)])
        )
        if not items and draft is not None and draft.get("attachment_ids"):
            att_ids = [str(aid) for aid in draft["attachment_ids"]]
            items = _strip_ids(
                self._db["mail_attachments"].find(
                    {
                        "user_id": resolved_user_id,
                        "$or": [{"id": {"$in": att_ids}}, {"_id": {"$in": att_ids}}],
                    }
                )
            )
            for item in items:
                if "gridfs_file_id" not in item and "gridfs_id" in item:
                    item["gridfs_file_id"] = item["gridfs_id"]
        return items

    def accept_send_command(
        self,
        *,
        command: SendCommand,
        attachments: list[dict[str, Any]],
        payload_hash: str,
        **job_fields: Any,
    ) -> dict[str, Any]:
        """Copy attachments before acceptance; accepted jobs own their bytes."""
        copies: list[SendAttachment] = []
        accepted = False
        acceptance_known = False
        try:
            for attachment in attachments:
                source_id = attachment.get("gridfs_file_id") or attachment.get("gridfs_id")
                with self.open_attachment_blob(source_id) as source:
                    content = source.read()
                digest = hashlib.sha256(content).hexdigest()
                if attachment.get("sha256") and attachment["sha256"] != digest:
                    raise MailRepositoryError("ATTACHMENT_CHANGED", "Attachment content changed")
                file_id = self.store_attachment_blob(
                    filename=attachment["filename"],
                    content=content,
                    content_type=attachment.get("mime_type", "application/octet-stream"),
                    metadata={
                        "user_id": job_fields["user_id"],
                        "mailbox_account_id": job_fields["mailbox_account_id"],
                        "send_snapshot": True,
                    },
                )
                copies.append(
                    SendAttachment(
                        gridfs_file_id=file_id,
                        filename=attachment["filename"],
                        mime_type=attachment.get("mime_type", "application/octet-stream"),
                        sha256=digest,
                        cid=attachment.get("cid"),
                        is_inline=bool(attachment.get("is_inline")),
                    )
                )
            command = command.model_copy(update={"attachments": tuple(copies)})
            payload = {
                **command.model_dump(mode="json", by_alias=True),
                "payload_hash": payload_hash,
            }
            job = self.create_send_job(payload=payload, command=command, **job_fields)
            acceptance_known = True
            accepted = job.get("command", {}).get("rfc822_message_id") == command.rfc822_message_id
            return job
        finally:
            if acceptance_known and not accepted:
                for attachment in copies:
                    self.delete_attachment_blob(attachment.gridfs_file_id)

    def cleanup_send_attachments(self, *, now: datetime | None = None) -> int:
        """Only terminal jobs get a retention deadline; uncertain deliveries remain intact."""
        now = now or _utcnow()
        deleted = 0
        for job in self._db["mail_send_jobs"].find({"attachments_expire_at": {"$lte": now}}):
            if job.get("attachments_cleaned"):
                continue
            for attachment in (job.get("command") or {}).get("attachments", []):
                deleted += int(self.delete_attachment_blob(attachment["gridfs_file_id"]))
            self._db["mail_send_jobs"].update_one(
                {"_id": job["_id"]}, {"$set": {"attachments_cleaned": True}}
            )
        # A process can die between copying a blob and accepting its job. Only remove
        # old snapshots that are unreferenced; an uncertain insert may have committed.
        if self._gridfs_bucket is not None:
            files = self._db["mail_attachment_blobs.files"].find(
                {"metadata.send_snapshot": True, "uploadDate": {"$lte": now - timedelta(days=1)}}
            )
            for blob in files:
                if (
                    self._db["mail_send_jobs"].find_one(
                        {"command.attachments.gridfs_file_id": str(blob["_id"])}
                    )
                    is None
                ):
                    deleted += int(self.delete_attachment_blob(blob["_id"]))
        return deleted

    def create_send_job(
        self,
        *,
        user_id: str,
        mailbox_account_id: str,
        idempotency_key: str,
        payload: dict[str, Any],
        command: SendCommand | None = None,
        draft_id: str | None = None,
        status: str = "undo_pending",
        send_at: datetime | None = None,
        undo_expires_at: datetime | None = None,
        max_attempts: int = 5,
    ) -> dict[str, Any]:
        """Create an outbound send job deduplicated by `(user_id, idempotency_key)`."""
        now = _utcnow()
        effective_send_at = _ensure_utc(send_at) if send_at is not None else now
        effective_undo_until = _ensure_utc(undo_expires_at) if undo_expires_at is not None else None
        job_id = str(uuid.uuid4())
        doc: dict[str, Any] = {
            "_id": job_id,
            "id": job_id,
            "job_id": job_id,
            "user_id": user_id,
            "mailbox_account_id": mailbox_account_id,
            "account_id": mailbox_account_id,
            "draft_id": draft_id,
            "idempotency_key": idempotency_key,
            "status": status,
            "send_at": effective_send_at,
            "send_after": effective_send_at,
            "undo_expires_at": effective_undo_until,
            "payload": dict(payload),
            "command": command.model_dump(mode="json", by_alias=True) if command else None,
            "attempts": 0,
            "max_attempts": max_attempts,
            "lease_owner": None,
            "lease_expires_at": None,
            "external_message_id": None,
            "external_thread_id": None,
            "last_error": None,
            "sent_at": None,
            "cancelled_at": None,
            "created_at": now,
            "updated_at": now,
        }
        try:
            self._db["mail_send_jobs"].insert_one(doc)
            return _strip_id(doc) or {}
        except DuplicateKeyError:
            existing = self._db["mail_send_jobs"].find_one(
                {"user_id": user_id, "idempotency_key": idempotency_key}
            )
            if existing is None:
                raise
            if (existing.get("payload") or {}).get("payload_hash") != payload.get("payload_hash"):
                raise MailRepositoryError(
                    "IDEMPOTENCY_CONFLICT", "Key already used with different content"
                ) from None
            return _strip_id(existing) or {}

    def cancel_send_job(self, user_id: str, send_job_id: str) -> dict[str, Any]:
        """Atomically cancel a send job if still in `undo_pending` or `scheduled` state."""
        now = _utcnow()
        updated = self._db["mail_send_jobs"].find_one_and_update(
            {
                "user_id": user_id,
                "$or": [{"id": send_job_id}, {"_id": send_job_id}],
                "status": {"$in": ["undo_pending", "scheduled"]},
            },
            {
                "$set": {
                    "status": "cancelled",
                    "cancelled_at": now,
                    "attachments_expire_at": now + timedelta(days=7),
                    "updated_at": now,
                }
            },
            return_document=ReturnDocument.AFTER,
        )
        if updated is not None:
            return _strip_id(updated) or {}

        existing = self._db["mail_send_jobs"].find_one(
            {"user_id": user_id, "$or": [{"id": send_job_id}, {"_id": send_job_id}]}
        )
        if existing is None:
            raise SendJobNotFoundError("SEND_JOB_NOT_FOUND", "Send job not found")
        raise SendJobNotCancellableError(
            "SEND_JOB_NOT_CANCELLABLE",
            f"Send job cannot be cancelled in status {existing.get('status')!r}",
        )

    def list_user_send_jobs(
        self,
        user_id: str,
        *,
        statuses: list[str] | None = None,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        """List send jobs strictly scoped to `user_id`."""
        query: dict[str, Any] = {"user_id": user_id}
        if statuses:
            query["status"] = {"$in": list(statuses)}
        cursor = (
            self._db["mail_send_jobs"]
            .find(query)
            .sort([("created_at", DESCENDING)])
            .limit(max(1, min(limit, 100)))
        )
        return _strip_ids(cursor)

    def claim_due_send_job(
        self,
        worker_id: str,
        lease_seconds: int = 120,
        *,
        now: datetime | None = None,
    ) -> dict[str, Any] | None:
        """Atomically lease the earliest due send job or expired-lease sending job."""
        worker_id = f"{worker_id}:{uuid.uuid4().hex}"
        current_time = _ensure_utc(now) if now is not None else _utcnow()
        lease_until = current_time + timedelta(seconds=lease_seconds)
        due_statuses = ["undo_pending", "scheduled", "queued", "reconciling"]
        job = self._db["mail_send_jobs"].find_one_and_update(
            {
                "$or": [
                    {"status": {"$in": due_statuses}, "send_at": {"$lte": current_time}},
                    {"status": {"$in": due_statuses}, "send_after": {"$lte": current_time}},
                    {"status": "sending", "lease_expires_at": {"$lte": current_time}},
                ]
            },
            {
                "$set": {
                    "status": "sending",
                    "lease_owner": worker_id,
                    "claim_owner": worker_id,
                    "lease_expires_at": lease_until,
                    "updated_at": current_time,
                },
                "$inc": {"attempts": 1},
            },
            sort=[("send_at", ASCENDING), ("send_after", ASCENDING), ("created_at", ASCENDING)],
            return_document=ReturnDocument.BEFORE,
        )
        if job is None:
            return None
        normalized = _strip_id(job) or {}
        # Preserve uncertainty from expired in-flight claims, including legacy jobs
        # written before the dispatch marker existed.
        normalized.update(
            {
                "status": "sending",
                "lease_owner": worker_id,
                "claim_owner": worker_id,
                "lease_expires_at": lease_until,
                "attempts": int(job.get("attempts") or 0) + 1,
                "needs_reconcile": bool(
                    job.get("needs_reconcile")
                    or job.get("dispatch_started")
                    or job.get("status") in {"sending", "reconciling"}
                    or (not job.get("command") and job.get("attempts"))
                ),
            }
        )
        if "id" not in normalized:
            normalized["id"] = str(job["_id"])
        if "mailbox_account_id" not in normalized and "account_id" in normalized:
            normalized["mailbox_account_id"] = normalized["account_id"]
        if "html_body" not in normalized and "body_html" in normalized:
            normalized["html_body"] = normalized["body_html"]
        if "text_body" not in normalized and "body_text" in normalized:
            normalized["text_body"] = normalized["body_text"]
        return normalized

    def persist_send_command(self, job_id: str, owner: str, command: SendCommand) -> bool:
        result = self._db["mail_send_jobs"].update_one(
            {
                "id": job_id,
                "lease_owner": owner,
                "status": "sending",
                "lease_expires_at": {"$gt": _utcnow()},
            },
            {"$set": {"command": command.model_dump(mode="json", by_alias=True)}},
        )
        return bool(result.modified_count)

    def begin_send_dispatch(self, job_id: str, owner: str) -> bool:
        """Persist uncertainty BEFORE the only provider dispatch for this command."""
        result = self._db["mail_send_jobs"].update_one(
            {
                "id": job_id,
                "status": "sending",
                "lease_owner": owner,
                "lease_expires_at": {"$gt": _utcnow()},
                "dispatch_started": {"$ne": True},
            },
            {"$set": {"dispatch_started": True, "needs_reconcile": True}},
        )
        return bool(result.modified_count)

    def update_send_job_status(
        self,
        send_job_id: str,
        *,
        status: str,
        external_message_id: str | None = None,
        gmail_message_id: str | None = None,
        external_thread_id: str | None = None,
        gmail_thread_id: str | None = None,
        last_error: str | None = None,
        error: str | None = None,
        next_send_at: datetime | None = None,
        retry_at: datetime | None = None,
        worker_id: str | None = None,
        claim_owner: str | None = None,
    ) -> dict[str, Any] | None:
        """Update outbound send job completion, retry, or failure state."""
        now = _utcnow()
        query: dict[str, Any] = {"$or": [{"id": send_job_id}, {"_id": send_job_id}]}
        owner = worker_id or claim_owner
        if owner is not None:
            query.update(
                {"lease_owner": owner, "status": "sending", "lease_expires_at": {"$gt": now}}
            )

        resolved_msg_id = external_message_id or gmail_message_id
        resolved_thread_id = external_thread_id or gmail_thread_id
        resolved_error = last_error if last_error is not None else error
        resolved_retry_at = next_send_at or retry_at

        updates: dict[str, Any] = {
            "status": status,
            "lease_owner": None,
            "claim_owner": None,
            "lease_expires_at": None,
            "updated_at": now,
        }
        if status in {"sent", "failed", "cancelled"}:
            updates["attachments_expire_at"] = now + timedelta(days=7)
        if status in {"reconciling", "delivery_unknown"}:
            updates["needs_reconcile"] = True
        if status == "sent":
            updates["sent_at"] = now
            updates["last_error"] = None
        if resolved_msg_id is not None:
            updates["external_message_id"] = resolved_msg_id
            updates["gmail_message_id"] = resolved_msg_id
        if resolved_thread_id is not None:
            updates["external_thread_id"] = resolved_thread_id
            updates["gmail_thread_id"] = resolved_thread_id
        if resolved_error is not None:
            updates["last_error"] = resolved_error
        if resolved_retry_at is not None:
            utc_retry = _ensure_utc(resolved_retry_at)
            updates["send_at"] = utc_retry
            updates["send_after"] = utc_retry

        updated = self._db["mail_send_jobs"].find_one_and_update(
            query,
            {"$set": updates},
            return_document=ReturnDocument.AFTER,
        )
        return _strip_id(updated)

    # ------------------------------------------------------------------
    # Preferences, Event Stream, and Operational Metrics
    # ------------------------------------------------------------------

    def get_or_create_preferences(self, user_id: str) -> dict[str, Any]:
        """Return mail preferences for `user_id`, initializing defaults if absent."""
        now = _utcnow()
        doc = self._db["mail_preferences"].find_one_and_update(
            {"user_id": user_id},
            {
                "$setOnInsert": {
                    "_id": user_id,
                    **_DEFAULT_PREFERENCES,
                    "user_id": user_id,
                    "created_at": now,
                    "updated_at": now,
                }
            },
            upsert=True,
            return_document=ReturnDocument.AFTER,
        )
        return _strip_id(doc) or {**_DEFAULT_PREFERENCES, "user_id": user_id}

    def update_preferences(self, user_id: str, updates: dict[str, Any]) -> dict[str, Any]:
        """Update whitelisted mail preference fields for `user_id`."""
        now = _utcnow()
        clean_updates: dict[str, Any] = {
            key: value for key, value in updates.items() if key in _PREFERENCE_UPDATABLE_FIELDS
        }
        clean_updates["updated_at"] = now
        defaults_on_insert = {
            k: v for k, v in _DEFAULT_PREFERENCES.items() if k not in clean_updates
        }
        doc = self._db["mail_preferences"].find_one_and_update(
            {"user_id": user_id},
            {
                "$set": clean_updates,
                "$setOnInsert": {
                    "_id": user_id,
                    **defaults_on_insert,
                    "user_id": user_id,
                    "created_at": now,
                },
            },
            upsert=True,
            return_document=ReturnDocument.AFTER,
        )
        return _strip_id(doc) or {}

    def emit_event(
        self,
        user_id: str,
        second: str,
        third: str | dict[str, Any] | None = None,
        fourth: dict[str, Any] | None = None,
        *,
        mailbox_account_id: str | None = None,
        payload: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Append an ordered user-scoped realtime event with atomic counter `seq_id`."""
        if isinstance(third, str):
            resolved_mailbox_id = second
            resolved_event_type = third
            resolved_payload = dict(fourth or payload or {})
        else:
            resolved_event_type = second
            resolved_mailbox_id = mailbox_account_id
            resolved_payload = dict(payload or (third if isinstance(third, dict) else {}) or {})

        now = _utcnow()
        counter_doc = self._db["mail_counters"].find_one_and_update(
            {"_id": "event_stream_seq"},
            {"$inc": {"seq": 1}},
            upsert=True,
            return_document=ReturnDocument.AFTER,
        )
        seq_id = int(counter_doc["seq"])
        event_doc: dict[str, Any] = {
            "seq_id": seq_id,
            "seq": seq_id,
            "user_id": user_id,
            "event_type": resolved_event_type,
            "mailbox_account_id": resolved_mailbox_id,
            "payload": resolved_payload,
            "created_at": now,
        }
        self._db["mail_event_stream"].insert_one(event_doc)
        return _strip_id(event_doc) or {}

    def poll_events_since(
        self,
        user_id: str,
        since_seq: int,
        *,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        """Poll ordered realtime mail events for `user_id` strictly after `since_seq`."""
        cursor = (
            self._db["mail_event_stream"]
            .find({"user_id": user_id, "seq_id": {"$gt": int(since_seq)}})
            .sort([("seq_id", ASCENDING)])
            .limit(max(1, min(limit, 500)))
        )
        events = _strip_ids(cursor)
        for ev in events:
            if "seq" not in ev and "seq_id" in ev:
                ev["seq"] = ev["seq_id"]
        return events

    def get_operational_metrics(self) -> dict[str, Any]:
        """Return aggregate operational counts and queue lag without any PII or credentials."""
        now = _utcnow()
        accounts_total = int(self._db["mailbox_accounts"].count_documents({}))
        accounts_connected = int(
            self._db["mailbox_accounts"].count_documents(
                {"status": {"$in": ["connected", "active"]}}
            )
        )
        accounts_needs_reauth = int(
            self._db["mailbox_accounts"].count_documents(
                {"$or": [{"status": "needs_reauth"}, {"needs_reauth": True}]}
            )
        )

        sync_jobs_pending = int(self._db["mail_sync_jobs"].count_documents({"status": "pending"}))
        sync_jobs_running = int(self._db["mail_sync_jobs"].count_documents({"status": "running"}))
        sync_jobs_failed = int(self._db["mail_sync_jobs"].count_documents({"status": "failed"}))

        send_jobs_pending = int(
            self._db["mail_send_jobs"].count_documents(
                {"status": {"$in": ["undo_pending", "scheduled", "queued"]}}
            )
        )
        send_jobs_sending = int(self._db["mail_send_jobs"].count_documents({"status": "sending"}))
        send_jobs_failed = int(self._db["mail_send_jobs"].count_documents({"status": "failed"}))

        oldest_sync_job = self._db["mail_sync_jobs"].find_one(
            {"status": "pending"},
            sort=[("run_after", ASCENDING), ("next_attempt_at", ASCENDING)],
        )
        oldest_sync_lag = 0.0
        if oldest_sync_job:
            sync_due = oldest_sync_job.get("run_after") or oldest_sync_job.get("next_attempt_at")
            if isinstance(sync_due, datetime):
                oldest_sync_lag = max(0.0, (now - _ensure_utc(sync_due)).total_seconds())

        oldest_send_job = self._db["mail_send_jobs"].find_one(
            {
                "status": {"$in": ["undo_pending", "scheduled", "queued"]},
                "$or": [{"send_at": {"$lte": now}}, {"send_after": {"$lte": now}}],
            },
            sort=[("send_at", ASCENDING), ("send_after", ASCENDING)],
        )
        oldest_send_lag = 0.0
        if oldest_send_job:
            send_due = oldest_send_job.get("send_at") or oldest_send_job.get("send_after")
            if isinstance(send_due, datetime):
                oldest_send_lag = max(0.0, (now - _ensure_utc(send_due)).total_seconds())

        return {
            "accounts_total": accounts_total,
            "accounts_connected": accounts_connected,
            "accounts_needs_reauth": accounts_needs_reauth,
            "sync_jobs_pending": sync_jobs_pending,
            "sync_jobs_running": sync_jobs_running,
            "sync_jobs_failed": sync_jobs_failed,
            "send_jobs_pending": send_jobs_pending,
            "send_jobs_sending": send_jobs_sending,
            "send_jobs_failed": send_jobs_failed,
            "send_jobs_reconciling": self._db["mail_send_jobs"].count_documents(
                {"status": "reconciling"}
            ),
            "send_jobs_delivery_unknown": self._db["mail_send_jobs"].count_documents(
                {"status": "delivery_unknown"}
            ),
            "oldest_pending_sync_job_lag_seconds": round(oldest_sync_lag, 3),
            "oldest_due_send_job_lag_seconds": round(oldest_send_lag, 3),
        }
