"""Server-Sent Events (SSE) streamer for real-time mailbox updates."""

from __future__ import annotations

import asyncio
import json
import logging
import queue
import threading
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from typing import Any

logger = logging.getLogger(__name__)

SSE_KEEPALIVE_FRAME = ": keepalive\n\n"
DEFAULT_SSE_POLL_SECONDS = 1.0
DEFAULT_SSE_KEEPALIVE_SECONDS = 20.0


def _sanitize_sse_field(value: Any, fallback: str) -> str:
    text = str(value if value is not None else fallback)
    cleaned = text.replace("\r", "").replace("\n", "").strip()
    return cleaned or fallback


def _parse_last_seq(last_event_id: int | str | None) -> int:
    if last_event_id is None:
        return 0
    if isinstance(last_event_id, int):
        return max(0, last_event_id)
    try:
        return max(0, int(str(last_event_id).strip()))
    except ValueError:
        return 0


def format_sse_frame(
    *,
    event_id: int | str,
    event_type: str,
    data: dict[str, Any],
) -> str:
    """Format a single SSE frame with `id`, `event`, and compact JSON `data`."""
    safe_id = _sanitize_sse_field(event_id, "0")
    safe_event = _sanitize_sse_field(event_type, "message")
    serialized = json.dumps(data, default=str, separators=(",", ":"))
    return f"id: {safe_id}\nevent: {safe_event}\ndata: {serialized}\n\n"


def _event_to_frame(event: dict[str, Any], current_seq: int) -> tuple[str, int]:
    raw_seq = event.get("seq", event.get("id"))
    try:
        seq = int(raw_seq) if raw_seq is not None else current_seq + 1
    except (TypeError, ValueError):
        seq = current_seq + 1

    event_type = str(event.get("event_type") or event.get("type") or "message")
    payload = event.get("payload")
    norm_payload = (
        payload if isinstance(payload, dict) else (payload if payload is not None else {})
    )
    data: dict[str, Any] = {
        "seq": seq,
        "mailbox_account_id": event.get("mailbox_account_id"),
        "payload": norm_payload,
    }
    if "created_at" in event and event["created_at"] is not None:
        data["created_at"] = event["created_at"]

    return format_sse_frame(event_id=seq, event_type=event_type, data=data), max(current_seq, seq)


def _normalize_account_filter(account_id: str | None) -> str | None:
    if account_id is None:
        return None
    cleaned = account_id.strip()
    if not cleaned or cleaned.lower() == "all":
        return None
    return cleaned


def _advance_seq(event: dict[str, Any], current_seq: int) -> int:
    raw_seq = event.get("seq", event.get("id"))
    try:
        return max(current_seq, int(raw_seq)) if raw_seq is not None else current_seq + 1
    except (TypeError, ValueError):
        return current_seq


def _should_deliver_event(event: dict[str, Any], target_account_id: str | None) -> bool:
    if target_account_id is None:
        return True
    ev_account = event.get("mailbox_account_id")
    return ev_account is None or str(ev_account) == target_account_id


def stream_mail_events(
    repo: Any,
    user_id: str,
    *,
    account_id: str | None = None,
    last_event_id: int | str | None = None,
    poll_interval_seconds: float = DEFAULT_SSE_POLL_SECONDS,
    keepalive_seconds: float = DEFAULT_SSE_KEEPALIVE_SECONDS,
    stop_event: threading.Event | None = None,
    is_disconnected: Callable[[], bool] | None = None,
    max_polls: int | None = None,
) -> Iterator[str]:
    """Yield SSE frames by polling `repo.poll_events_since(user_id, last_seq)`."""
    last_seq = _parse_last_seq(last_event_id)
    target_account_id = _normalize_account_filter(account_id)
    poll_interval = max(0.1, float(poll_interval_seconds))
    keepalive_interval = max(1.0, float(keepalive_seconds))
    last_emit_at = time.monotonic()
    polls = 0

    try:
        while True:
            if stop_event is not None and stop_event.is_set():
                break
            if is_disconnected is not None and is_disconnected():
                break

            events = repo.poll_events_since(user_id, last_seq) or []
            emitted_any = False
            for event in events:
                if not isinstance(event, dict):
                    continue
                if not _should_deliver_event(event, target_account_id):
                    last_seq = _advance_seq(event, last_seq)
                    continue
                frame, last_seq = _event_to_frame(event, last_seq)
                yield frame
                last_emit_at = time.monotonic()
                emitted_any = True
            if not emitted_any:
                now = time.monotonic()
                if now - last_emit_at >= keepalive_interval:
                    yield SSE_KEEPALIVE_FRAME
                    last_emit_at = now

            polls += 1
            if max_polls is not None and polls >= max_polls:
                break

            if stop_event is not None:
                if stop_event.wait(poll_interval):
                    break
            else:
                time.sleep(poll_interval)
    except GeneratorExit:
        logger.debug("SSE mail stream closed by client for user_id=%s", user_id)
        return


iter_mail_sse_events = stream_mail_events


async def astream_mail_events(
    repo: Any,
    user_id: str,
    *,
    account_id: str | None = None,
    last_event_id: int | str | None = None,
    poll_interval_seconds: float = DEFAULT_SSE_POLL_SECONDS,
    keepalive_seconds: float = DEFAULT_SSE_KEEPALIVE_SECONDS,
    is_disconnected: Callable[[], Awaitable[bool] | bool] | None = None,
    max_polls: int | None = None,
) -> AsyncIterator[str]:
    """Async generator yielding SSE frames with 20s keepalives and disconnect-safe exit."""
    last_seq = _parse_last_seq(last_event_id)
    target_account_id = _normalize_account_filter(account_id)
    poll_interval = max(0.1, float(poll_interval_seconds))
    keepalive_interval = max(1.0, float(keepalive_seconds))
    last_emit_at = time.monotonic()
    polls = 0

    try:
        while True:
            if is_disconnected is not None:
                disconnected = is_disconnected()
                if isinstance(disconnected, Awaitable):
                    disconnected = await disconnected
                if disconnected:
                    break

            events = await asyncio.to_thread(repo.poll_events_since, user_id, last_seq)
            events = events or []
            emitted_any = False
            for event in events:
                if not isinstance(event, dict):
                    continue
                if not _should_deliver_event(event, target_account_id):
                    last_seq = _advance_seq(event, last_seq)
                    continue
                frame, last_seq = _event_to_frame(event, last_seq)
                yield frame
                last_emit_at = time.monotonic()
                emitted_any = True
            if not emitted_any:
                now = time.monotonic()
                if now - last_emit_at >= keepalive_interval:
                    yield SSE_KEEPALIVE_FRAME
                    last_emit_at = now

            polls += 1
            if max_polls is not None and polls >= max_polls:
                break

            await asyncio.sleep(poll_interval)
    except asyncio.CancelledError:
        logger.debug("Async SSE mail stream cancelled for user_id=%s", user_id)
        return


_SUBSCRIBER_LOCK = threading.Lock()
_USER_SUBSCRIBERS: dict[str, list[queue.Queue[str]]] = {}
_EVENT_SEQ_COUNTER = 0


def publish_event(user_id: str, event_type: str, data: dict[str, Any]) -> None:
    """Publish an in-process SSE event to all active subscribers for `user_id`."""
    global _EVENT_SEQ_COUNTER
    with _SUBSCRIBER_LOCK:
        _EVENT_SEQ_COUNTER += 1
        seq = _EVENT_SEQ_COUNTER
        subscribers = list(_USER_SUBSCRIBERS.get(user_id, ()))

    if not subscribers:
        return

    frame = format_sse_frame(event_id=seq, event_type=event_type, data=data)
    for sub_queue in subscribers:
        try:
            sub_queue.put_nowait(frame)
        except queue.Full:
            # Drop oldest queued frame so slow consumers do not stall producers.
            try:
                sub_queue.get_nowait()
                sub_queue.put_nowait(frame)
            except queue.Empty:
                pass


def subscribe_events(
    user_id: str,
    *,
    keepalive_seconds: float = DEFAULT_SSE_KEEPALIVE_SECONDS,
    stop_event: threading.Event | None = None,
) -> Iterator[str]:
    """Subscribe to in-process SSE events for `user_id` with 20s keepalives."""
    sub_queue: queue.Queue[str] = queue.Queue(maxsize=256)
    with _SUBSCRIBER_LOCK:
        _USER_SUBSCRIBERS.setdefault(user_id, []).append(sub_queue)

    keepalive_interval = max(1.0, float(keepalive_seconds))
    try:
        yield format_sse_frame(
            event_id=0,
            event_type="connected",
            data={"user_id": user_id},
        )
        while True:
            if stop_event is not None and stop_event.is_set():
                break
            try:
                frame = sub_queue.get(timeout=keepalive_interval)
                yield frame
            except queue.Empty:
                yield SSE_KEEPALIVE_FRAME
    except GeneratorExit:
        logger.debug("SSE subscriber disconnected for user_id=%s", user_id)
        return
    finally:
        with _SUBSCRIBER_LOCK:
            subs = _USER_SUBSCRIBERS.get(user_id)
            if subs and sub_queue in subs:
                subs.remove(sub_queue)
                if not subs:
                    _USER_SUBSCRIBERS.pop(user_id, None)
