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
            raise ResendTransientError(
                f"Resend status poll network error: {exc.__class__.__name__}"
            ) from exc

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
        '<div style="margin: 0; padding: 32px 16px; background-color: #f7f4ee; '
        "font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; "
        'color: #1f1b16;">'
        '<div style="max-width: 540px; margin: 0 auto; background-color: #fdfbf7; '
        "border: 1px solid #e5dfd4; border-radius: 12px; padding: 32px 28px; "
        'box-shadow: 0 1px 2px rgba(31, 27, 22, 0.06);">'
        '<p style="margin: 0 0 18px; font-size: 13px; font-weight: 700; '
        'letter-spacing: 0.08em; text-transform: uppercase; color: #0f766e;">Mailox</p>'
        '<h1 style="margin: 0 0 12px; font-size: 22px; line-height: 1.3; font-weight: 700; '
        'color: #1f1b16;">Verify your email for Mailox</h1>'
        '<p style="margin: 0 0 22px; font-size: 15px; line-height: 1.6; color: #5e554a;">'
        f'Enter this 6-digit verification code to confirm <strong style="color: #1f1b16;">'
        f"{safe_email}</strong> and finish setting up your Personal workspace.</p>"
        '<div style="margin: 0 0 24px;">'
        '<span style="display: inline-block; padding: 14px 22px; background-color: #0f766e; '
        "color: #fdfbf7; border-radius: 10px; font-family: ui-monospace, SFMono-Regular, "
        "Menlo, Monaco, Consolas, 'Liberation Mono', monospace; font-size: 30px; "
        f'font-weight: 700; letter-spacing: 8px; line-height: 1;">{safe_otp}</span>'
        "</div>"
        '<hr style="border: 0; border-top: 1px solid rgba(31, 27, 22, 0.12); margin: 0 0 16px;" />'
        '<p style="margin: 0; font-size: 13px; line-height: 1.5; color: #5e554a;">'
        f"This code expires in {ttl_minutes} minutes. If you didn't request this, "
        "you can safely ignore this email.</p>"
        "</div>"
        "</div>"
    )
    text_body = (
        "Mailox - Verify your email\n\n"
        f"Your verification code for {email} is: {otp}\n\n"
        f"This code expires in {ttl_minutes} minutes. "
        "If you didn't request this, you can safely ignore this message.\n"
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
        '<div style="margin: 0; padding: 32px 16px; background-color: #f7f4ee; '
        "font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; "
        'color: #1f1b16;">'
        '<div style="max-width: 560px; margin: 0 auto; background-color: #fdfbf7; '
        "border: 1px solid #e5dfd4; border-radius: 12px; padding: 32px 28px; "
        'box-shadow: 0 1px 2px rgba(31, 27, 22, 0.06);">'
        '<p style="margin: 0 0 18px; font-size: 13px; font-weight: 700; '
        'letter-spacing: 0.08em; text-transform: uppercase; color: #0f766e;">Mailox</p>'
        f'<h1 style="margin: 0 0 12px; font-size: 24px; line-height: 1.3; font-weight: 700; '
        f'color: #1f1b16;">Welcome to Mailox, {safe_name}</h1>'
        '<p style="margin: 0 0 20px; font-size: 15px; line-height: 1.6; color: #5e554a;">'
        "Your Personal workspace is active and ready. Here is what Mailox brings to your inbox:"
        "</p>"
        '<ul style="margin: 0 0 24px; padding-left: 20px; color: #5e554a; '
        'font-size: 14px; line-height: 1.6;">'
        '<li style="margin: 0 0 12px;">'
        '<strong style="color: #1f1b16;">Zero-rule inbox triage:</strong> '
        "Incoming messages are sorted automatically across Work, Finance, Purchases, Travel, "
        "Education, Security, and Personal while keeping spam and phishing out of your way."
        "</li>"
        '<li style="margin: 0 0 12px;">'
        '<strong style="color: #1f1b16;">Subcategories &amp; confidence scores:</strong> '
        "Every message includes a granular subcategory and calibrated confidence badge so "
        "high-priority conversations stand out at a glance."
        "</li>"
        '<li style="margin: 0;">'
        '<strong style="color: #1f1b16;">Simple, secure access:</strong> '
        "Sign in anytime with your password or Google on mailox.me, and manage connected "
        "sign-in methods inside workspace settings."
        "</li>"
        "</ul>"
        '<p style="margin: 0 0 22px;">'
        f'<a href="{safe_url}" '
        'style="display: inline-block; padding: 12px 22px; background-color: #0f766e; '
        "color: #fdfbf7; font-size: 15px; font-weight: 600; text-decoration: none; "
        'border-radius: 8px;">Open Mailox Inbox</a></p>'
        '<hr style="border: 0; border-top: 1px solid rgba(31, 27, 22, 0.12); margin: 0 0 14px;" />'
        '<p style="margin: 0; font-size: 12px; line-height: 1.5; color: #5e554a;">'
        "Sent from Mailox Personal workspace onboarding.</p>"
        "</div>"
        "</div>"
    )
    text_body = (
        f"Welcome to Mailox, {clean_name}!\n\n"
        "Your Personal workspace is active and ready. Here is what Mailox brings to your inbox:\n\n"
        "- Zero-rule inbox triage: Incoming messages are sorted automatically across Work, "
        "Finance, Purchases, Travel, Education, Security, and Personal while keeping spam "
        "and phishing out of your way.\n"
        "- Subcategories & confidence scores: Every message includes a granular subcategory "
        "and calibrated confidence badge so high-priority conversations stand out at a glance.\n"
        "- Simple, secure access: Sign in anytime with your password or Google on mailox.me, "
        "and manage connected sign-in methods inside workspace settings.\n\n"
        f"Open Mailox Inbox: {inbox_url}\n"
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
