"""Synchronous PyMongo client factory, GridFS bucket helpers, and health probes."""

from __future__ import annotations

import importlib
import logging
from typing import Any

from fastapi import HTTPException, Request, status
from gridfs import GridFSBucket
from pymongo import ASCENDING, DESCENDING, MongoClient
from pymongo.database import Database

logger = logging.getLogger(__name__)

MAIL_ATTACHMENT_BUCKET_NAME = "mail_attachment_blobs"


def create_mongo_client(
    mongodb_url: str,
    *,
    server_selection_timeout_ms: int = 3000,
    connect_timeout_ms: int = 3000,
    socket_timeout_ms: int = 10000,
) -> MongoClient[Any]:
    """Create a synchronous PyMongo client configured for UTC-aware datetimes."""
    if not mongodb_url or not mongodb_url.strip():
        raise RuntimeError("MONGODB_URL must be configured before creating MongoClient")
    return MongoClient(
        mongodb_url.strip(),
        tz_aware=True,
        serverSelectionTimeoutMS=server_selection_timeout_ms,
        connectTimeoutMS=connect_timeout_ms,
        socketTimeoutMS=socket_timeout_ms,
    )


def get_database(client: MongoClient[Any], db_name: str) -> Database[Any]:
    """Return the named PyMongo Database handle from an initialized MongoClient."""
    clean_name = db_name.strip() or "mailox_mail"
    return client[clean_name]


def close_mongo_client(client: MongoClient[Any] | None) -> None:
    """Safely close a PyMongo client if initialized."""
    if client is None:
        return
    try:
        client.close()
    except Exception:
        logger.exception("Error while closing MongoDB client")


def create_gridfs_bucket(
    db: Database[Any],
    *,
    bucket_name: str = MAIL_ATTACHMENT_BUCKET_NAME,
) -> GridFSBucket:
    """Create a GridFSBucket handle for cached/draft mail attachment blobs."""
    return GridFSBucket(db, bucket_name=bucket_name)


def check_mongo_health(db: Any | None) -> bool:
    """Execute a lightweight MongoDB ping command against the mail store database."""
    if db is None:
        return False
    try:
        result = db.command("ping")
        return bool(isinstance(result, dict) and float(result.get("ok", 0)) == 1.0)
    except Exception:
        logger.warning("MongoDB health check failed", exc_info=True)
        return False


def ensure_default_mail_indexes(db: Any) -> None:
    """Create required MongoDB indexes for mailbox sync, threads, messages, and events."""
    db["mail_send_jobs"].create_index(
        [("attachments_expire_at", ASCENDING)], name="mail_send_jobs_attachment_expiry_idx"
    )
    db["mail_send_jobs"].create_index(
        [("command.attachments.gridfs_file_id", ASCENDING)],
        name="mail_send_jobs_snapshot_blob_idx",
    )
    db["mail_attachment_blobs.files"].create_index(
        [("metadata.send_snapshot", ASCENDING), ("uploadDate", ASCENDING)],
        name="mail_attachment_blobs_snapshot_age_idx",
    )
    db["mailbox_accounts"].create_index(
        [("user_id", ASCENDING), ("email_lower", ASCENDING)],
        unique=True,
        name="mailbox_accounts_user_email_uidx",
    )
    db["mailbox_accounts"].create_index(
        [("user_id", ASCENDING)],
        unique=True,
        partialFilterExpression={"is_default_sender": True},
        name="mailbox_accounts_default_sender_uidx",
    )
    db["mailbox_accounts"].create_index(
        [("provider", ASCENDING), ("email_lower", ASCENDING)],
        name="mailbox_accounts_provider_email_idx",
    )

    db["mailbox_credentials"].create_index(
        [("user_id", ASCENDING)],
        name="mailbox_credentials_user_id_idx",
    )

    db["mailbox_sync_state"].create_index(
        [("user_id", ASCENDING)],
        name="mailbox_sync_state_user_id_idx",
    )
    db["mailbox_sync_state"].create_index(
        [("watch_expiration", ASCENDING)],
        name="mailbox_sync_state_watch_expiration_idx",
    )

    db["mail_sync_jobs"].create_index(
        [("mailbox_account_id", ASCENDING), ("job_type", ASCENDING)],
        unique=True,
        partialFilterExpression={"status": {"$in": ["pending", "running"]}},
        name="mail_sync_jobs_active_job_uidx",
    )
    db["mail_sync_jobs"].create_index(
        [("status", ASCENDING), ("priority", DESCENDING), ("run_after", ASCENDING)],
        name="idx_mail_sync_jobs_claim",
    )
    db["mail_sync_jobs"].create_index(
        [("user_id", ASCENDING), ("mailbox_account_id", ASCENDING)],
        name="idx_mail_sync_jobs_user_mailbox",
    )

    db["mail_labels"].create_index(
        [("mailbox_account_id", ASCENDING), ("external_label_id", ASCENDING)],
        unique=True,
        name="mail_labels_account_external_id_uidx",
    )
    db["mail_labels"].create_index(
        [("user_id", ASCENDING)],
        name="mail_labels_user_id_idx",
    )

    db["mail_threads"].create_index(
        [("mailbox_account_id", ASCENDING), ("external_thread_id", ASCENDING)],
        unique=True,
        name="mail_threads_account_external_id_uidx",
    )
    db["mail_threads"].create_index(
        [("user_id", ASCENDING), ("last_message_at", DESCENDING), ("id", DESCENDING)],
        name="idx_mail_threads_user_sort",
    )
    db["mail_threads"].create_index(
        [
            ("user_id", ASCENDING),
            ("mailbox_account_id", ASCENDING),
            ("last_message_at", DESCENDING),
        ],
        name="idx_mail_threads_user_mailbox_sort",
    )
    db["mail_threads"].create_index(
        [("user_id", ASCENDING), ("folders", ASCENDING), ("last_message_at", DESCENDING)],
        name="idx_mail_threads_user_folders_sort",
    )

    db["mail_messages"].create_index(
        [("mailbox_account_id", ASCENDING), ("external_message_id", ASCENDING)],
        unique=True,
        name="mail_messages_account_external_id_uidx",
    )
    db["mail_messages"].create_index(
        [("user_id", ASCENDING), ("thread_id", ASCENDING), ("internal_date", ASCENDING)],
        name="mail_messages_user_thread_date_idx",
    )

    db["mail_incoming_attachments"].create_index(
        [
            ("mailbox_account_id", ASCENDING),
            ("message_id", ASCENDING),
            ("attachment_id", ASCENDING),
        ],
        unique=True,
        name="uniq_incoming_attachment_cache",
    )
    db["mail_incoming_attachments"].create_index(
        [("expires_at", ASCENDING)],
        name="idx_incoming_attachment_expires",
    )

    db["mail_drafts"].create_index(
        [("user_id", ASCENDING), ("is_discarded", ASCENDING), ("updated_at", DESCENDING)],
        name="mail_drafts_user_discarded_updated_idx",
    )
    db["mail_draft_attachments"].create_index(
        [("draft_id", ASCENDING), ("user_id", ASCENDING)],
        name="mail_draft_attachments_draft_user_idx",
    )

    db["mail_send_jobs"].create_index(
        [("user_id", ASCENDING), ("idempotency_key", ASCENDING)],
        unique=True,
        name="uniq_mail_send_job_idempotency",
    )
    db["mail_send_jobs"].create_index(
        [("status", ASCENDING), ("send_at", ASCENDING)],
        name="idx_mail_send_jobs_due",
    )

    db["mail_preferences"].create_index(
        [("user_id", ASCENDING)], unique=True, name="uniq_mail_preferences_user"
    )

    db["mail_event_stream"].create_index(
        [("seq_id", ASCENDING)], unique=True, name="uniq_mail_event_seq"
    )
    db["mail_event_stream"].create_index(
        [("user_id", ASCENDING), ("seq_id", ASCENDING)],
        name="mail_event_stream_user_seq_idx",
    )


def ensure_mongo_indexes(db: Any) -> Any:
    """Ensure MongoDB indexes, delegating to `app.mail.indexes` when present."""
    try:
        indexes_mod = importlib.import_module("app.mail.indexes")
    except ModuleNotFoundError as exc:
        if exc.name != "app.mail.indexes":
            raise
        ensure_default_mail_indexes(db)
        return None

    delegate = getattr(indexes_mod, "ensure_mongo_indexes", None) or getattr(
        indexes_mod, "ensure_indexes", None
    )
    if callable(delegate):
        return delegate(db)
    ensure_default_mail_indexes(db)
    return None


def get_mail_db(request: Request) -> Database[Any]:
    """FastAPI dependency returning the initialized MongoDB mail database handle."""
    db: Database[Any] | None = getattr(request.app.state, "mongo_db", None)
    if db is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": "MAIL_STORE_UNAVAILABLE", "message": "Mail store is not initialized"},
        )
    return db


def get_gridfs_bucket(request: Request) -> GridFSBucket:
    """FastAPI dependency returning the initialized GridFS bucket for mail attachments."""
    bucket: GridFSBucket | None = getattr(request.app.state, "mail_gridfs_bucket", None)
    if bucket is not None:
        return bucket
    db = getattr(request.app.state, "mongo_db", None)
    if isinstance(db, Database):
        bucket = create_gridfs_bucket(db)
        request.app.state.mail_gridfs_bucket = bucket
        return bucket
    raise HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail={
            "code": "MAIL_STORE_UNAVAILABLE",
            "message": "Mail attachment store is not initialized",
        },
    )
