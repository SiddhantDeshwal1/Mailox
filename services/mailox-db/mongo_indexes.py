"""External MongoDB mail collection index bootstrap for Mailox."""

from __future__ import annotations

import logging
import os
import time
from collections.abc import Callable, Mapping
from contextlib import suppress
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlparse

ASCENDING = 1
DESCENDING = -1
TEXT = "text"

DEFAULT_MONGODB_DB = "mailox"
DEFAULT_MONGO_RETRIES = 10
DEFAULT_MONGO_RETRY_DELAY_SECONDS = 2.0
EVENT_STREAM_TTL_SECONDS = 3600

logger = logging.getLogger("mailox-db")


@dataclass(frozen=True)
class MongoIndexSpec:
    """Declarative specification for a single MongoDB collection index."""

    name: str
    keys: tuple[tuple[str, int | str], ...]
    options: dict[str, Any] = field(default_factory=dict)


# Collections that rely solely on MongoDB's built-in unique `_id` primary key.
PRIMARY_KEY_ONLY_COLLECTIONS: tuple[str, ...] = ("mail_counters",)

MONGO_INDEX_SPECS: dict[str, tuple[MongoIndexSpec, ...]] = {
    "mailbox_accounts": (
        MongoIndexSpec(
            name="mailbox_accounts_user_email_uidx",
            keys=(("user_id", ASCENDING), ("email_lower", ASCENDING)),
            options={"unique": True},
        ),
        MongoIndexSpec(
            name="mailbox_accounts_default_sender_uidx",
            keys=(("user_id", ASCENDING),),
            options={
                "unique": True,
                "partialFilterExpression": {"is_default_sender": True},
            },
        ),
        MongoIndexSpec(
            name="mailbox_accounts_provider_email_idx",
            keys=(("provider", ASCENDING), ("email_lower", ASCENDING)),
        ),
    ),
    "mailbox_credentials": (
        # `_id` stores `mailbox_account_id` and is backed by MongoDB's built-in unique index.
        MongoIndexSpec(
            name="mailbox_credentials_user_id_idx",
            keys=(("user_id", ASCENDING),),
        ),
    ),
    "mailbox_sync_state": (
        MongoIndexSpec(
            name="mailbox_sync_state_user_id_idx",
            keys=(("user_id", ASCENDING),),
        ),
        MongoIndexSpec(
            name="mailbox_sync_state_watch_expiration_idx",
            keys=(("watch_expiration", ASCENDING),),
        ),
    ),
    "mail_sync_jobs": (
        MongoIndexSpec(
            name="mail_sync_jobs_active_job_uidx",
            keys=(("mailbox_account_id", ASCENDING), ("job_type", ASCENDING)),
            options={
                "unique": True,
                "partialFilterExpression": {"status": {"$in": ["pending", "running"]}},
            },
        ),
        MongoIndexSpec(
            name="idx_mail_sync_jobs_claim",
            keys=(("status", ASCENDING), ("priority", DESCENDING), ("run_after", ASCENDING)),
        ),
        MongoIndexSpec(
            name="idx_mail_sync_jobs_user_mailbox",
            keys=(("user_id", ASCENDING), ("mailbox_account_id", ASCENDING)),
        ),
        MongoIndexSpec(
            name="mail_sync_jobs_claim_lease_idx",
            keys=(("claim_owner", ASCENDING), ("lease_expires_at", ASCENDING)),
        ),
    ),
    "mail_labels": (
        MongoIndexSpec(
            name="mail_labels_account_external_id_uidx",
            keys=(("mailbox_account_id", ASCENDING), ("external_label_id", ASCENDING)),
            options={"unique": True},
        ),
        MongoIndexSpec(
            name="mail_labels_user_id_idx",
            keys=(("user_id", ASCENDING),),
        ),
    ),
    "mail_threads": (
        MongoIndexSpec(
            name="mail_threads_account_external_id_uidx",
            keys=(("mailbox_account_id", ASCENDING), ("external_thread_id", ASCENDING)),
            options={"unique": True},
        ),
        MongoIndexSpec(
            name="idx_mail_threads_user_sort",
            keys=(("user_id", ASCENDING), ("last_message_at", DESCENDING), ("id", DESCENDING)),
        ),
        MongoIndexSpec(
            name="idx_mail_threads_user_mailbox_sort",
            keys=(
                ("user_id", ASCENDING),
                ("mailbox_account_id", ASCENDING),
                ("last_message_at", DESCENDING),
            ),
        ),
        MongoIndexSpec(
            name="idx_mail_threads_user_folders_sort",
            keys=(("user_id", ASCENDING), ("folders", ASCENDING), ("last_message_at", DESCENDING)),
        ),
        MongoIndexSpec(
            name="mail_threads_user_ai_category_idx",
            keys=(
                ("user_id", ASCENDING),
                ("ai_category", ASCENDING),
                ("last_message_at", DESCENDING),
            ),
        ),
        MongoIndexSpec(
            name="mail_threads_user_snoozed_until_idx",
            keys=(("user_id", ASCENDING), ("snoozed_until", ASCENDING)),
        ),
    ),
    "mail_messages": (
        MongoIndexSpec(
            name="mail_messages_account_external_id_uidx",
            keys=(("mailbox_account_id", ASCENDING), ("external_message_id", ASCENDING)),
            options={"unique": True},
        ),
        MongoIndexSpec(
            name="mail_messages_user_thread_date_idx",
            keys=(("user_id", ASCENDING), ("thread_id", ASCENDING), ("internal_date", ASCENDING)),
        ),
        MongoIndexSpec(
            name="mail_messages_user_internet_msg_id_idx",
            keys=(("user_id", ASCENDING), ("internet_message_id", ASCENDING)),
        ),
        MongoIndexSpec(
            name="text_search_idx",
            keys=(
                ("subject", TEXT),
                ("snippet", TEXT),
                ("body_text", TEXT),
                ("from.name", TEXT),
                ("from.email", TEXT),
            ),
            options={
                "weights": {
                    "subject": 10,
                    "from.name": 5,
                    "from.email": 5,
                    "snippet": 3,
                    "body_text": 1,
                },
            },
        ),
    ),
    "mail_attachment_blobs.files": (
        MongoIndexSpec(
            name="mail_attachment_blobs_snapshot_age_idx",
            keys=(("metadata.send_snapshot", ASCENDING), ("uploadDate", ASCENDING)),
        ),
        MongoIndexSpec(
            name="mail_attachment_blobs_user_account_idx",
            keys=(
                ("metadata.user_id", ASCENDING),
                ("metadata.mailbox_account_id", ASCENDING),
            ),
        ),
        MongoIndexSpec(
            name="mail_attachment_blobs_expires_at_idx",
            keys=(("metadata.expires_at", ASCENDING),),
        ),
    ),
    "mail_incoming_attachments": (
        MongoIndexSpec(
            name="uniq_incoming_attachment_cache",
            keys=(
                ("mailbox_account_id", ASCENDING),
                ("message_id", ASCENDING),
                ("attachment_id", ASCENDING),
            ),
            options={"unique": True},
        ),
        MongoIndexSpec(
            name="idx_incoming_attachment_expires",
            keys=(("expires_at", ASCENDING),),
        ),
    ),
    "mail_attachments": (
        MongoIndexSpec(
            name="mail_attachments_user_created_idx",
            keys=(("user_id", ASCENDING), ("created_at", ASCENDING)),
        ),
    ),
    "mail_drafts": (
        MongoIndexSpec(
            name="mail_drafts_user_discarded_updated_idx",
            keys=(("user_id", ASCENDING), ("is_discarded", ASCENDING), ("updated_at", DESCENDING)),
        ),
        MongoIndexSpec(
            name="mail_drafts_account_external_id_idx",
            keys=(("mailbox_account_id", ASCENDING), ("external_draft_id", ASCENDING)),
        ),
    ),
    "mail_draft_attachments": (
        MongoIndexSpec(
            name="mail_draft_attachments_draft_user_idx",
            keys=(("draft_id", ASCENDING), ("user_id", ASCENDING)),
        ),
        MongoIndexSpec(
            name="mail_draft_attachments_user_created_idx",
            keys=(("user_id", ASCENDING), ("created_at", ASCENDING)),
        ),
    ),
    "mail_send_jobs": (
        MongoIndexSpec(
            name="mail_send_jobs_attachment_expiry_idx",
            keys=(("attachments_expire_at", ASCENDING),),
        ),
        MongoIndexSpec(
            name="mail_send_jobs_snapshot_blob_idx",
            keys=(("command.attachments.gridfs_file_id", ASCENDING),),
        ),
        MongoIndexSpec(
            name="uniq_mail_send_job_idempotency",
            keys=(("user_id", ASCENDING), ("idempotency_key", ASCENDING)),
            options={"unique": True},
        ),
        MongoIndexSpec(
            name="idx_mail_send_jobs_due",
            keys=(("status", ASCENDING), ("send_at", ASCENDING)),
        ),
        MongoIndexSpec(
            name="mail_send_jobs_user_status_scheduled_idx",
            keys=(("user_id", ASCENDING), ("status", ASCENDING), ("scheduled_for", ASCENDING)),
        ),
        MongoIndexSpec(
            name="mail_send_jobs_status_undo_expires_idx",
            keys=(("status", ASCENDING), ("undo_expires_at", ASCENDING)),
        ),
    ),
    "mail_preferences": (
        MongoIndexSpec(
            name="uniq_mail_preferences_user",
            keys=(("user_id", ASCENDING),),
            options={"unique": True},
        ),
    ),
    "mail_webhook_events": (
        MongoIndexSpec(
            name="mail_webhook_events_received_ttl_idx",
            keys=(("received_at", ASCENDING),),
            options={"expireAfterSeconds": EVENT_STREAM_TTL_SECONDS},
        ),
    ),
    "mail_event_stream": (
        MongoIndexSpec(
            name="uniq_mail_event_seq",
            keys=(("seq_id", ASCENDING),),
            options={"unique": True},
        ),
        MongoIndexSpec(
            name="mail_event_stream_user_seq_idx",
            keys=(("user_id", ASCENDING), ("seq_id", ASCENDING)),
        ),
        MongoIndexSpec(
            name="mail_event_stream_created_at_ttl_idx",
            keys=(("created_at", ASCENDING),),
            options={"expireAfterSeconds": EVENT_STREAM_TTL_SECONDS},
        ),
    ),
}


def get_mongodb_config(env: Mapping[str, str] | None = None) -> tuple[str, str]:
    """Resolve MongoDB URI and database name from environment variables."""
    source = os.environ if env is None else env
    mongodb_url = (source.get("MONGODB_URL") or "").strip()
    if not mongodb_url:
        raise ValueError("MONGODB_URL environment variable is required")

    explicit_db = (source.get("MONGODB_DB") or "").strip()
    if explicit_db:
        return mongodb_url, explicit_db

    parsed = urlparse(mongodb_url)
    path_db = parsed.path.lstrip("/").split("/")[0].strip() if parsed.path else ""
    return mongodb_url, (path_db or DEFAULT_MONGODB_DB)


def _default_mongo_connect(uri: str) -> Any:
    from pymongo import MongoClient

    client: Any = MongoClient(uri, serverSelectionTimeoutMS=5000)
    try:
        client.admin.command("ping")
    except Exception:
        with suppress(Exception):
            client.close()
        raise
    return client


def connect_mongo_with_retries(
    uri: str,
    retries: int = DEFAULT_MONGO_RETRIES,
    delay_seconds: float = DEFAULT_MONGO_RETRY_DELAY_SECONDS,
    client_fn: Callable[[str], Any] | None = None,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> Any:
    """Connect to MongoDB with bounded retries without logging credentialed URIs."""
    if retries < 0:
        raise ValueError("retries must be >= 0")
    if delay_seconds < 0:
        raise ValueError("delay_seconds must be >= 0")

    connector = _default_mongo_connect if client_fn is None else client_fn
    max_attempts = retries + 1
    last_error: Exception | None = None

    for attempt in range(1, max_attempts + 1):
        try:
            return connector(uri)
        except Exception as exc:
            last_error = exc
            if attempt >= max_attempts:
                break
            logger.warning(
                "MongoDB connection attempt %d/%d failed (%s); retrying in %.1fs",
                attempt,
                max_attempts,
                type(exc).__name__,
                delay_seconds,
            )
            if delay_seconds > 0:
                sleep_fn(delay_seconds)

    assert last_error is not None
    raise last_error


def _ensure_collection_exists(db: Any, collection_name: str) -> None:
    """Idempotently ensure a collection exists (used for `_id`-only collections)."""
    list_fn = getattr(db, "list_collection_names", None)
    create_fn = getattr(db, "create_collection", None)
    if callable(list_fn) and callable(create_fn):
        existing = set(list_fn())
        if collection_name not in existing:
            try:
                create_fn(collection_name)
            except Exception as exc:
                # Ignore concurrent creation races ("NamespaceExists" / CollectionInvalid).
                exc_name = type(exc).__name__
                if exc_name != "CollectionInvalid" and "already exists" not in str(exc).lower():
                    raise


def ensure_mongo_indexes(db: Any) -> dict[str, list[str]]:
    """Idempotently create all Mailox mail indexes on an external MongoDB database."""
    ensured: dict[str, list[str]] = {}

    for collection_name, specs in MONGO_INDEX_SPECS.items():
        collection = db[collection_name]
        created_names: list[str] = []
        for spec in specs:
            index_name = collection.create_index(
                list(spec.keys),
                name=spec.name,
                **spec.options,
            )
            created_names.append(str(index_name or spec.name))
        ensured[collection_name] = created_names

    for collection_name in PRIMARY_KEY_ONLY_COLLECTIONS:
        _ensure_collection_exists(db, collection_name)
        ensured[collection_name] = ["_id_"]

    logger.info(
        "Ensured MongoDB indexes across %d collections (%d total indexes)",
        len(ensured),
        sum(len(names) for names in ensured.values()),
    )
    return ensured
