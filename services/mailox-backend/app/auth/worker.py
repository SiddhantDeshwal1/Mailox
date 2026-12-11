"""Outbox email delivery worker with lease claiming and graceful shutdown."""

from __future__ import annotations

import logging
import os
import signal
import socket
import threading
import uuid
from typing import Any

from app.auth import repository
from app.auth.email import ResendClient, deliver_outbox_entry
from app.config import Settings, load_settings, validate_runtime_settings
from app.db import close_pool, create_pool

logger = logging.getLogger(__name__)


def make_claim_owner() -> str:
    """Return a unique worker identifier for email_outbox lease ownership."""
    return f"{socket.gethostname()}:{os.getpid()}:{uuid.uuid4().hex[:8]}"


def process_outbox_once(
    pool: Any,
    resend_client: ResendClient | None,
    settings: Settings,
    *,
    claim_owner: str | None = None,
) -> dict[str, int]:
    """Claim and process a single batch of due or lease-expired outbox rows."""
    owner = claim_owner or make_claim_owner()
    counts: dict[str, int] = {
        "claimed": 0,
        "sent": 0,
        "reconciled": 0,
        "retry": 0,
        "dead_letter": 0,
        "skipped": 0,
    }

    with pool.connection() as conn:
        entries = repository.claim_outbox_batch(
            conn,
            claim_owner=owner,
            batch_size=settings.outbox_worker_batch_size,
            lease_seconds=settings.outbox_lease_seconds,
            max_attempts=settings.outbox_max_attempts,
        )
        counts["claimed"] = len(entries)
        for entry in entries:
            outcome = deliver_outbox_entry(
                conn,
                entry,
                resend_client,
                settings,
                claim_owner=owner,
            )
            counts[outcome] = counts.get(outcome, 0) + 1

    return counts


def run_worker_loop(
    pool: Any,
    resend_client: ResendClient | None,
    settings: Settings,
    *,
    stop_event: threading.Event | None = None,
    max_iterations: int | None = None,
) -> None:
    """Run the polling outbox loop until stop_event is set or max_iterations is reached."""
    shutdown = stop_event or threading.Event()
    claim_owner = make_claim_owner()
    iterations = 0
    base_poll = max(1, settings.outbox_worker_poll_seconds)
    max_idle_poll = max(
        base_poll,
        getattr(settings, "outbox_worker_max_idle_poll_seconds", 360),
    )
    sleep_seconds = base_poll

    logger.info(
        "Outbox worker %s started (poll=%ss, max_idle_poll=%ss)",
        claim_owner,
        base_poll,
        max_idle_poll,
    )
    while not shutdown.is_set():
        current_wait = sleep_seconds
        try:
            counts = process_outbox_once(pool, resend_client, settings, claim_owner=claim_owner)
            if counts["claimed"] > 0:
                logger.info("Outbox batch processed: %s", counts)
                sleep_seconds = base_poll
                current_wait = sleep_seconds
            else:
                sleep_seconds = min(max_idle_poll, sleep_seconds * 2)
        except Exception:
            logger.exception("Unhandled error in outbox worker iteration")
            sleep_seconds = min(max_idle_poll, sleep_seconds * 2)

        iterations += 1
        if max_iterations is not None and iterations >= max_iterations:
            break
        shutdown.wait(current_wait)

    logger.info("Outbox worker %s stopped cleanly", claim_owner)


def main() -> None:
    """CLI entrypoint for `python -m app.auth.worker`."""
    logging.basicConfig(
        level=os.getenv("LOG_LEVEL", "INFO").upper(),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    settings = load_settings()
    validate_runtime_settings(settings)

    stop_event = threading.Event()

    def _handle_signal(signum: int, _frame: Any) -> None:
        logger.info("Received signal %s; shutting down outbox worker", signum)
        stop_event.set()

    signal.signal(signal.SIGTERM, _handle_signal)
    signal.signal(signal.SIGINT, _handle_signal)

    pool = create_pool(
        settings.database_url,
        min_size=0,
        max_size=max(2, settings.db_pool_max_size),
        max_idle=getattr(settings, "db_pool_max_idle_seconds", 60.0),
    )
    resend_client = (
        ResendClient(api_key=settings.resend_api_key, base_url=settings.resend_base_url)
        if settings.resend_enabled
        else None
    )
    try:
        run_worker_loop(pool, resend_client, settings, stop_event=stop_event)
    finally:
        if resend_client is not None:
            resend_client.close()
        close_pool(pool)


if __name__ == "__main__":
    main()
