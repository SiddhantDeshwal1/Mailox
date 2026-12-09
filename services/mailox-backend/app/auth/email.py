"""Resend REST API client, email templates, and outbox delivery/reconciliation logic."""

from __future__ import annotations

import html
import logging
from typing import Any

import httpx

from app.auth import repository
from app.config import Settings

logger = logging.getLogger(__name__)

_RECONCILED_SUCCESS_EVENTS = {
    "",
    "queued",
    "sent",
    "delivered",
    "delivery_delayed",
    "opened",
    "clicked",
    "complained",
}
_RECONCILED_FAILURE_EVENTS = {"bounced", "canceled", "failed"}


class ResendError(Exception):
    """Base error raised by the Resend REST client."""


class ResendTransientError(ResendError):
    """Retryable error (network failure, 429 rate limit, 5xx upstream)."""


class ResendPermanentError(ResendError):
    """Non-retryable error (400/401/403/422 payload or auth failure)."""


class ResendNotFoundError(ResendTransientError):
    """Raised when Resend returns 404 for a queried email ID."""


class ResendClient:
    """Synchronous HTTP client for the Resend transactional email API."""

    def __init__(
        self,
        *,
        api_key: str,
        base_url: str = "https://api.resend.com",
        timeout_seconds: float = 10.0,
        http_client: httpx.Client | None = None,
    ) -> None:
        self._api_key = api_key
        self._base_url = base_url.rstrip("/")
        self._owns_client = http_client is None
        self._client = http_client or httpx.Client(timeout=timeout_seconds)

    def close(self) -> None:
        """Close the underlying httpx client if owned by this instance."""
        if self._owns_client:
            self._client.close()

    def _headers(self, idempotency_key: str | None = None) -> dict[str, str]:
        headers = {
            "Authorization": f"Bearer {self._api_key}",
            "Accept": "application/json",
            "Content-Type": "application/json",
        }
        if idempotency_key:
            headers["Idempotency-Key"] = idempotency_key
        return headers

    def send_email(
        self,
        *,
        from_email: str,
        to_email: str,
        subject: str,
        html_body: str,
        text_body: str,
        idempotency_key: str,
    ) -> str:
        """Send an email via Resend POST /emails with an Idempotency-Key header."""
        payload = {
            "from": from_email,
            "to": [to_email],
            "subject": subject,
            "html": html_body,
            "text": text_body,
        }
        try:
            response = self._client.post(
                f"{self._base_url}/emails",
                headers=self._headers(idempotency_key=idempotency_key),
                json=payload,
            )
        except httpx.HTTPError as exc:
            raise ResendTransientError(f"Resend network error: {exc.__class__.__name__}") from exc

        if 200 <= response.status_code < 300:
            data = response.json()
            message_id = data.get("id")
            if not isinstance(message_id, str) or not message_id:
                raise ResendTransientError("Resend response missing email id")
            return message_id

        if response.status_code in {400, 401, 403, 422}:
            raise ResendPermanentError(f"Resend rejected email ({response.status_code})")

        raise ResendTransientError(f"Resend transient error ({response.status_code})")

    def get_email_status(self, message_id: str) -> dict[str, Any]:
        """Poll Resend GET /emails/{id} to reconcile delivery status."""
        try:
            response = self._client.get(
                f"{self._base_url}/emails/{message_id}",
                headers=self._headers(),
            )
        except httpx.HTTPError as exc:
            raise ResendTransientError(f"Resend status poll network error: {exc.__class__.__name__}") from exc

        if response.status_code == 404:
            raise ResendNotFoundError(f"Resend email {message_id} not found")
        if response.status_code in {400, 401, 403}:
            raise ResendPermanentError(f"Resend status poll rejected ({response.status_code})")
        if response.status_code >= 400:
            raise ResendTransientError(f"Resend status poll error ({response.status_code})")

        data = response.json()
        return dict(data) if isinstance(data, dict) else {}


def build_signup_otp_email(email: str, otp: str, ttl_minutes: int) -> tuple[str, str, str]:
    """Build subject, HTML body, and plain-text body for signup verification OTP."""
    safe_email = html.escape(email)
    safe_otp = html.escape(otp)
    subject = "Your Mailox verification code"
    html_body = (
        "<div style=\"font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; "
        "max-width: 520px; margin: 0 auto; padding: 24px; color: #111827;\">"
        "<h2 style=\"margin: 0 0 12px;\">Verify your email for Mailox</h2>"
        f"<p style=\"margin: 0 0 16px;\">Enter this code to confirm <strong>{safe_email}</strong>:</p>"
        f"<p style=\"font-size: 28px; font-weight: 700; letter-spacing: 6px; margin: 16px 0;\">{safe_otp}</p>"
        f"<p style=\"margin: 16px 0 0; color: #4b5563; font-size: 14px;\">"
        f"This code expires in {ttl_minutes} minutes. If you did not request this, you can ignore this email.</p>"
        "</div>"
    )
    text_body = (
        "Verify your email for Mailox\n\n"
        f"Your verification code for {email} is: {otp}\n\n"
        f"This code expires in {ttl_minutes} minutes. If you did not request this, ignore this message.\n"
    )
    return subject, html_body, text_body


def build_welcome_subject(display_name: str) -> str:
    """Build welcome email subject line."""
    clean_name = display_name.strip() or "there"
    return f"Welcome to Mailox, {clean_name}"


def build_welcome_body(
    email: str,
    display_name: str,
    public_web_url: str,
) -> tuple[str, str]:
    """Build HTML and plain-text welcome email bodies."""
    clean_name = display_name.strip() or email.split("@")[0]
    safe_name = html.escape(clean_name)
    inbox_url = f"{public_web_url.rstrip('/')}/inbox"
    safe_url = html.escape(inbox_url)
    html_body = (
        "<div style=\"font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; "
        "max-width: 520px; margin: 0 auto; padding: 24px; color: #111827;\">"
        f"<h2 style=\"margin: 0 0 12px;\">Welcome to Mailox, {safe_name}</h2>"
        "<p style=\"margin: 0 0 16px;\">Your Personal workspace is ready.</p>"
        f"<p style=\"margin: 0 0 16px;\"><a href=\"{safe_url}\" "
        "style=\"display: inline-block; padding: 10px 18px; background: #111827; color: #ffffff; "
        "text-decoration: none; border-radius: 6px;\">Open Mailox</a></p>"
        "</div>"
    )
    text_body = (
        f"Welcome to Mailox, {clean_name}!\n\n"
        "Your Personal workspace is ready.\n"
        f"Open Mailox: {inbox_url}\n"
    )
    return html_body, text_body


def _handle_retry_or_dead_letter(
    conn: Any,
    *,
    entry: dict[str, Any],
    claim_owner: str,
    settings: Settings,
    error_message: str,
    force_dead_letter: bool = False,
) -> str:
    next_attempts = int(entry.get("attempts", 0)) + 1
    max_attempts = int(entry.get("max_attempts") or settings.outbox_max_attempts)
    if force_dead_letter or next_attempts >= max_attempts:
        repository.mark_outbox_dead_letter(
            conn,
            entry_id=entry["id"],
            claim_owner=claim_owner,
            attempts=next_attempts,
            last_error=error_message,
        )
        return "dead_letter"

    next_attempt_at = repository.compute_backoff_until(
        next_attempts,
        base_seconds=settings.outbox_backoff_base_seconds,
        max_seconds=settings.outbox_backoff_max_seconds,
    )
    repository.mark_outbox_retry(
        conn,
        entry_id=entry["id"],
        claim_owner=claim_owner,
        attempts=next_attempts,
        next_attempt_at=next_attempt_at,
        last_error=error_message,
    )
    return "retry"


def deliver_outbox_entry(
    conn: Any,
    entry: dict[str, Any],
    resend_client: ResendClient | None,
    settings: Settings,
    *,
    claim_owner: str,
) -> str:
    """Deliver or reconcile a single claimed outbox row using Resend."""
    if not settings.resend_enabled or resend_client is None:
        repository.release_outbox_claim(
            conn,
            entry_id=entry["id"],
            claim_owner=claim_owner,
        )
        return "skipped"

    existing_message_id = entry.get("provider_message_id")
    if isinstance(existing_message_id, str) and existing_message_id:
        try:
            status_payload = resend_client.get_email_status(existing_message_id)
            last_event = str(status_payload.get("last_event") or "").strip().lower()
            if last_event in _RECONCILED_SUCCESS_EVENTS:
                repository.mark_outbox_sent(
                    conn,
                    entry_id=entry["id"],
                    claim_owner=claim_owner,
                    provider_message_id=existing_message_id,
                )
                return "reconciled"
            if last_event in _RECONCILED_FAILURE_EVENTS:
                return _handle_retry_or_dead_letter(
                    conn,
                    entry=entry,
                    claim_owner=claim_owner,
                    settings=settings,
                    error_message=f"Resend reported terminal event: {last_event}",
                    force_dead_letter=False,
                )
        except ResendNotFoundError:
            # Message was not accepted previously; fall through to idempotent POST /emails.
            logger.info("Outbox entry %s provider_message_id not found; re-sending", entry["id"])
        except ResendPermanentError as exc:
            return _handle_retry_or_dead_letter(
                conn,
                entry=entry,
                claim_owner=claim_owner,
                settings=settings,
                error_message=str(exc),
                force_dead_letter=True,
            )
        except ResendTransientError as exc:
            return _handle_retry_or_dead_letter(
                conn,
                entry=entry,
                claim_owner=claim_owner,
                settings=settings,
                error_message=str(exc),
            )

    try:
        message_id = resend_client.send_email(
            from_email=entry["from_email"],
            to_email=entry["to_email"],
            subject=entry["subject"],
            html_body=entry["html_body"],
            text_body=entry["text_body"],
            idempotency_key=entry["idempotency_key"],
        )
        repository.set_outbox_provider_message_id(
            conn,
            entry_id=entry["id"],
            claim_owner=claim_owner,
            provider_message_id=message_id,
        )
        repository.mark_outbox_sent(
            conn,
            entry_id=entry["id"],
            claim_owner=claim_owner,
            provider_message_id=message_id,
        )
        return "sent"
    except ResendPermanentError as exc:
        logger.warning("Permanent email delivery failure for outbox %s: %s", entry["id"], exc)
        return _handle_retry_or_dead_letter(
            conn,
            entry=entry,
            claim_owner=claim_owner,
            settings=settings,
            error_message=str(exc),
            force_dead_letter=True,
        )
    except (ResendTransientError, Exception) as exc:
        logger.warning("Transient email delivery failure for outbox %s: %s", entry["id"], exc)
        return _handle_retry_or_dead_letter(
            conn,
            entry=entry,
            claim_owner=claim_owner,
            settings=settings,
            error_message=str(exc),
        )
