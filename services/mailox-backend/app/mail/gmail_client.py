"""Synchronous Gmail REST API client with exponential backoff and typed errors."""

from __future__ import annotations

import base64
import logging
import random
import time
from collections.abc import Callable, Sequence
from typing import Any
from urllib.parse import quote

import httpx

logger = logging.getLogger(__name__)

GMAIL_API_BASE_URL = "https://gmail.googleapis.com/gmail/v1/users/me"
_MAX_BATCH_MODIFY_IDS = 1000
_QUOTA_ERROR_REASONS = frozenset(
    {
        "rateLimitExceeded",
        "userRateLimitExceeded",
        "quotaExceeded",
        "dailyLimitExceeded",
    }
)


class GmailApiError(Exception):
    """Base error raised by the Gmail REST API client."""

    def __init__(
        self,
        message: str,
        *,
        status_code: int | None = None,
        code: str = "gmail_api_error",
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


class GmailUnauthorizedError(GmailApiError):
    """Raised when Gmail rejects credentials (HTTP 401 or invalid_grant)."""


class GmailHistoryExpiredError(GmailApiError):
    """Raised when Gmail returns HTTP 404 for history.list (startHistoryId too old)."""


class GmailNotFoundError(GmailApiError):
    """Raised when a requested Gmail message, thread, label, or attachment is not found."""


class GmailQuotaError(GmailApiError):
    """Raised when Gmail rate/quota limits reject a request after retries."""


class GmailTransientError(GmailApiError):
    """Raised on retryable upstream 5xx or network/transport failures."""


class GmailBadRequestError(GmailApiError):
    """Raised on non-retryable 4xx client/payload errors."""


def urlsafe_b64decode_padded(raw_value: str) -> bytes:
    """Decode Gmail URL-safe base64 strings even when trailing '=' padding is omitted."""
    cleaned = raw_value.strip().encode("ascii")
    padding = (-len(cleaned)) % 4
    if padding:
        cleaned += b"=" * padding
    return base64.urlsafe_b64decode(cleaned)


def decode_gmail_raw_message(raw_b64: str) -> bytes:
    """Decode a Gmail API `messages.get(format='raw')` payload into RFC 5322 bytes."""
    if not isinstance(raw_b64, str) or not raw_b64.strip():
        raise GmailApiError("Gmail raw message payload is empty", code="gmail_invalid_payload")
    return urlsafe_b64decode_padded(raw_b64)


def _extract_error_details(response: httpx.Response) -> tuple[str, set[str]]:
    try:
        payload = response.json()
    except ValueError:
        text = response.text.strip()
        return text[:300] if text else f"HTTP {response.status_code}", set()

    if not isinstance(payload, dict):
        return f"HTTP {response.status_code}", set()

    err = payload.get("error")
    if isinstance(err, dict):
        message = str(err.get("message") or f"HTTP {response.status_code}")
        reasons: set[str] = set()
        for item in err.get("errors") or ():
            if isinstance(item, dict) and isinstance(item.get("reason"), str):
                reasons.add(item["reason"])
        if isinstance(err.get("status"), str):
            reasons.add(err["status"])
        return message, reasons

    if isinstance(err, str):
        desc = str(payload.get("error_description") or err)
        return desc, {err}

    return f"HTTP {response.status_code}", set()


def _parse_retry_after(header_value: str | None) -> float | None:
    if not header_value:
        return None
    try:
        seconds = float(header_value.strip())
    except ValueError:
        return None
    if seconds < 0:
        return None
    return min(seconds, 60.0)


class GmailApiClient:
    """Synchronous HTTP client for Gmail REST v1 endpoints."""

    def __init__(
        self,
        http_client: httpx.Client | None = None,
        *,
        base_url: str = GMAIL_API_BASE_URL,
        timeout_seconds: float = 20.0,
        max_retries: int = 3,
        backoff_base_seconds: float = 0.5,
        backoff_max_seconds: float = 8.0,
        sleep_fn: Callable[[float], None] = time.sleep,
    ) -> None:
        self._base_url = base_url.rstrip("/")
        self._owns_client = http_client is None
        self._client = http_client or httpx.Client(timeout=timeout_seconds)
        self._max_retries = max(0, max_retries)
        self._backoff_base_seconds = max(0.05, backoff_base_seconds)
        self._backoff_max_seconds = max(self._backoff_base_seconds, backoff_max_seconds)
        self._sleep = sleep_fn

    def close(self) -> None:
        """Close the underlying httpx.Client if owned by this instance."""
        if self._owns_client:
            self._client.close()

    def _compute_backoff(self, attempt: int, retry_after: float | None = None) -> float:
        if retry_after is not None:
            return min(self._backoff_max_seconds, retry_after)
        raw = min(self._backoff_max_seconds, self._backoff_base_seconds * (2**attempt))
        return raw * random.uniform(0.6, 1.0)

    def _request(
        self,
        method: str,
        path: str,
        *,
        access_token: str,
        params: dict[str, Any] | list[tuple[str, Any]] | None = None,
        json_body: dict[str, Any] | None = None,
        is_history_list: bool = False,
        retry_on_5xx_or_network: bool = True,
    ) -> dict[str, Any]:
        url = f"{self._base_url}/{path.lstrip('/')}"
        headers = {
            "Authorization": f"Bearer {access_token}",
            "Accept": "application/json",
        }
        if json_body is not None:
            headers["Content-Type"] = "application/json"

        last_exc: Exception | None = None
        for attempt in range(self._max_retries + 1):
            try:
                response = self._client.request(
                    method,
                    url,
                    headers=headers,
                    params=params,
                    json=json_body,
                )
            except httpx.HTTPError as exc:
                last_exc = exc
                if retry_on_5xx_or_network and attempt < self._max_retries:
                    delay = self._compute_backoff(attempt)
                    logger.warning(
                        "Gmail API network error (%s) on %s %s; retrying in %.2fs",
                        exc.__class__.__name__,
                        method,
                        path,
                        delay,
                    )
                    self._sleep(delay)
                    continue
                raise GmailTransientError(
                    f"Gmail network failure: {exc.__class__.__name__}",
                    code="gmail_network_error",
                ) from exc

            status = response.status_code
            if 200 <= status < 300:
                if status == 204 or not response.content:
                    return {}
                try:
                    data = response.json()
                except ValueError as exc:
                    raise GmailTransientError(
                        "Gmail returned malformed JSON response",
                        status_code=status,
                        code="gmail_malformed_json",
                    ) from exc
                return data if isinstance(data, dict) else {"data": data}

            message, reasons = _extract_error_details(response)
            if status == 401 or "invalid_grant" in reasons or "UNAUTHENTICATED" in reasons:
                raise GmailUnauthorizedError(
                    message,
                    status_code=status,
                    code="gmail_unauthorized",
                )

            if status == 404:
                if is_history_list:
                    raise GmailHistoryExpiredError(
                        message,
                        status_code=status,
                        code="gmail_history_expired",
                    )
                raise GmailNotFoundError(
                    message,
                    status_code=status,
                    code="gmail_not_found",
                )

            is_quota = status == 429 or (status == 403 and bool(reasons & _QUOTA_ERROR_REASONS))
            if is_quota:
                if retry_on_5xx_or_network and attempt < self._max_retries:
                    retry_after = _parse_retry_after(response.headers.get("Retry-After"))
                    delay = self._compute_backoff(attempt, retry_after=retry_after)
                    logger.warning(
                        "Gmail API rate limit (%s) on %s %s; retrying in %.2fs",
                        status,
                        method,
                        path,
                        delay,
                    )
                    self._sleep(delay)
                    continue
                raise GmailQuotaError(
                    message,
                    status_code=status,
                    code="gmail_quota_exceeded",
                )

            if status >= 500:
                if retry_on_5xx_or_network and attempt < self._max_retries:
                    delay = self._compute_backoff(attempt)
                    logger.warning(
                        "Gmail API upstream %s on %s %s; retrying in %.2fs",
                        status,
                        method,
                        path,
                        delay,
                    )
                    self._sleep(delay)
                    continue
                raise GmailTransientError(
                    message,
                    status_code=status,
                    code="gmail_upstream_error",
                )

            raise GmailBadRequestError(
                message,
                status_code=status,
                code="gmail_bad_request",
            )

        raise GmailTransientError(
            f"Gmail request failed after retries: {last_exc}",
            code="gmail_retry_exhausted",
        )

    def get_profile(self, access_token: str) -> dict[str, Any]:
        return self._request("GET", "profile", access_token=access_token)

    def watch_mailbox(
        self,
        access_token: str,
        topic_name: str,
        label_ids: Sequence[str] = ("INBOX",),
        label_filter_behavior: str = "INCLUDE",
    ) -> dict[str, Any]:
        """Register or renew a Gmail Pub/Sub watch on the mailbox."""
        body: dict[str, Any] = {
            "topicName": topic_name,
            "labelFilterBehavior": label_filter_behavior,
        }
        cleaned_labels = [label for label in label_ids if label]
        if cleaned_labels:
            body["labelIds"] = cleaned_labels
        return self._request("POST", "watch", access_token=access_token, json_body=body)

    def stop_watch(self, access_token: str) -> None:
        """Stop Gmail Pub/Sub push notifications for the mailbox."""
        self._request("POST", "stop", access_token=access_token, json_body={})

    def list_labels(self, access_token: str) -> list[dict[str, Any]]:
        """List all system and user Gmail labels for the mailbox."""
        data = self._request("GET", "labels", access_token=access_token)
        labels = data.get("labels")
        return list(labels) if isinstance(labels, list) else []

    def list_messages(
        self,
        access_token: str,
        q: str | None = None,
        page_token: str | None = None,
        max_results: int = 100,
        *,
        label_ids: Sequence[str] | None = None,
        include_spam_trash: bool = False,
    ) -> dict[str, Any]:
        """List Gmail message IDs matching an optional search query and pagination token."""
        params: list[tuple[str, Any]] = [("maxResults", max(1, min(int(max_results), 500)))]
        if q:
            params.append(("q", q))
        if page_token:
            params.append(("pageToken", page_token))
        if include_spam_trash:
            params.append(("includeSpamTrash", "true"))
        if label_ids:
            for label_id in label_ids:
                if label_id:
                    params.append(("labelIds", label_id))
        return self._request("GET", "messages", access_token=access_token, params=params)

    def get_message(
        self,
        access_token: str,
        message_id: str,
        format: str = "raw",
    ) -> dict[str, Any]:
        """Fetch a single Gmail message by ID in the requested format."""
        safe_id = quote(message_id, safe="")
        return self._request(
            "GET",
            f"messages/{safe_id}",
            access_token=access_token,
            params={"format": format},
        )

    def get_attachment(
        self,
        access_token: str,
        message_id: str,
        attachment_id: str,
    ) -> bytes:
        """Fetch and decode a Gmail message attachment payload."""
        safe_msg_id = quote(message_id, safe="")
        safe_att_id = quote(attachment_id, safe="")
        data = self._request(
            "GET",
            f"messages/{safe_msg_id}/attachments/{safe_att_id}",
            access_token=access_token,
        )
        encoded = data.get("data")
        if not isinstance(encoded, str):
            raise GmailApiError(
                "Gmail attachment response missing base64 data",
                code="gmail_invalid_attachment",
            )
        return urlsafe_b64decode_padded(encoded)

    def list_history(
        self,
        access_token: str,
        start_history_id: str,
        page_token: str | None = None,
        max_results: int = 500,
        *,
        history_types: Sequence[str] | None = None,
    ) -> dict[str, Any]:
        """List mailbox history records starting after `start_history_id`."""
        params: list[tuple[str, Any]] = [
            ("startHistoryId", str(start_history_id)),
            ("maxResults", max(1, min(int(max_results), 500))),
        ]
        if page_token:
            params.append(("pageToken", page_token))
        if history_types:
            for h_type in history_types:
                if h_type:
                    params.append(("historyTypes", h_type))
        return self._request(
            "GET",
            "history",
            access_token=access_token,
            params=params,
            is_history_list=True,
        )

    def modify_message_labels(
        self,
        access_token: str,
        message_id: str,
        *,
        add_label_ids: Sequence[str] = (),
        remove_label_ids: Sequence[str] = (),
    ) -> dict[str, Any]:
        """Add and/or remove Gmail labels on a single message."""
        safe_id = quote(message_id, safe="")
        body = {
            "addLabelIds": [label for label in add_label_ids if label],
            "removeLabelIds": [label for label in remove_label_ids if label],
        }
        return self._request(
            "POST",
            f"messages/{safe_id}/modify",
            access_token=access_token,
            json_body=body,
        )

    def batch_modify_messages(
        self,
        access_token: str,
        message_ids: Sequence[str],
        *,
        add_label_ids: Sequence[str] = (),
        remove_label_ids: Sequence[str] = (),
    ) -> None:
        """Add and/or remove Gmail labels across up to 1000 messages per batch."""
        ids = [msg_id for msg_id in message_ids if msg_id]
        if not ids:
            return
        add_list = [label for label in add_label_ids if label]
        remove_list = [label for label in remove_label_ids if label]
        for start in range(0, len(ids), _MAX_BATCH_MODIFY_IDS):
            chunk = ids[start : start + _MAX_BATCH_MODIFY_IDS]
            body = {
                "ids": chunk,
                "addLabelIds": add_list,
                "removeLabelIds": remove_list,
            }
            self._request(
                "POST",
                "messages/batchModify",
                access_token=access_token,
                json_body=body,
            )

    def trash_message(self, access_token: str, message_id: str) -> dict[str, Any]:
        """Move a Gmail message to Trash."""
        safe_id = quote(message_id, safe="")
        return self._request("POST", f"messages/{safe_id}/trash", access_token=access_token)

    def untrash_message(self, access_token: str, message_id: str) -> dict[str, Any]:
        """Remove a Gmail message from Trash."""
        safe_id = quote(message_id, safe="")
        return self._request("POST", f"messages/{safe_id}/untrash", access_token=access_token)

    def modify_thread_labels(
        self,
        access_token: str,
        thread_id: str,
        *,
        action: str,
        label_id: str | None = None,
    ) -> dict[str, Any]:
        """Apply a high-level mailbox action or label mutation to a Gmail thread."""
        safe_tid = quote(thread_id, safe="")
        normalized = action.strip().lower()
        if normalized == "trash":
            return self._request("POST", f"threads/{safe_tid}/trash", access_token=access_token)
        if normalized == "untrash":
            return self._request("POST", f"threads/{safe_tid}/untrash", access_token=access_token)

        add_labels: list[str] = []
        remove_labels: list[str] = []
        if normalized == "archive":
            remove_labels.append("INBOX")
        elif normalized == "unarchive":
            add_labels.append("INBOX")
        elif normalized == "mark_read":
            remove_labels.append("UNREAD")
        elif normalized == "mark_unread":
            add_labels.append("UNREAD")
        elif normalized == "star":
            add_labels.append("STARRED")
        elif normalized == "unstar":
            remove_labels.append("STARRED")
        elif normalized == "add_label" and label_id:
            add_labels.append(label_id)
        elif normalized == "remove_label" and label_id:
            remove_labels.append(label_id)
        else:
            return {}

        return self._request(
            "POST",
            f"threads/{safe_tid}/modify",
            access_token=access_token,
            json_body={"addLabelIds": add_labels, "removeLabelIds": remove_labels},
        )

    def send_raw_message(
        self,
        access_token: str,
        raw_bytes: bytes,
        thread_id: str | None = None,
    ) -> dict[str, Any]:
        """Send an RFC 5322 raw message via Gmail `messages.send`.

        Does not blindly retry 5xx or network timeouts so the caller can reconcile
        via `search_sent_by_rfc822_msgid` and prevent duplicate deliveries.
        """
        body: dict[str, Any] = {
            "raw": base64.urlsafe_b64encode(raw_bytes).decode("ascii"),
        }
        if thread_id:
            body["threadId"] = thread_id
        return self._request(
            "POST",
            "messages/send",
            access_token=access_token,
            json_body=body,
            retry_on_5xx_or_network=False,
        )

    def search_sent_by_rfc822_msgid(
        self,
        access_token: str,
        rfc822_msgid: str,
    ) -> dict[str, Any] | None:
        """Check Gmail Sent folder for a previously submitted message by RFC 822 Message-ID."""
        cleaned = rfc822_msgid.strip().lstrip("<").rstrip(">").strip()
        if not cleaned:
            return None
        query = f"in:sent rfc822msgid:{cleaned}"
        result = self.list_messages(
            access_token,
            q=query,
            max_results=5,
            include_spam_trash=True,
        )
        messages = result.get("messages")
        if isinstance(messages, list) and messages:
            first = messages[0]
            if isinstance(first, dict) and first.get("id"):
                return first
        return None


def stop_watch(access_token: str) -> None:
    """Module-level helper to stop Gmail Pub/Sub watch for the authorized mailbox."""
    client = GmailApiClient()
    try:
        client.stop_watch(access_token)
    finally:
        client.close()


def get_message_attachment(access_token: str, message_id: str, attachment_id: str) -> bytes:
    """Module-level helper to fetch and decode a Gmail message attachment."""
    client = GmailApiClient()
    try:
        return client.get_attachment(access_token, message_id, attachment_id)
    finally:
        client.close()


def modify_thread_labels(
    access_token: str,
    thread_id: str,
    *,
    action: str,
    label_id: str | None = None,
) -> dict[str, Any]:
    """Module-level helper to mutate labels or trash state on a Gmail thread."""
    client = GmailApiClient()
    try:
        return client.modify_thread_labels(
            access_token,
            thread_id,
            action=action,
            label_id=label_id,
        )
    finally:
        client.close()
