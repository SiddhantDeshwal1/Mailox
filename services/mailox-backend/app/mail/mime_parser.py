"""RFC 5322 / MIME parser and builder using Python standard library `email`."""

from __future__ import annotations

import email
import email.policy
import re
import uuid
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from email.header import decode_header, make_header
from email.message import EmailMessage, Message
from email.parser import BytesParser
from email.utils import formataddr, getaddresses, parsedate_to_datetime
from typing import Any, BinaryIO

_WHITESPACE_RE = re.compile(r"\s+")
_MSG_ID_TOKEN_RE = re.compile(r"<[^>]+>|[^\s,]+")


@dataclass(frozen=True, slots=True)
class EmailAddress:
    """Normalized email address with optional display name."""

    name: str
    email: str

    def to_dict(self) -> dict[str, str]:
        return {"name": self.name, "email": self.email}


@dataclass(frozen=True, slots=True)
class AttachmentDescriptor:
    """Metadata descriptor for an attachment or inline CID part (no raw bytes)."""

    part_id: str
    cid: str | None
    filename: str
    mime_type: str
    size_bytes: int
    is_inline: bool = False

    def to_dict(self) -> dict[str, Any]:
        data = asdict(self)
        data["content_type"] = self.mime_type
        return data


@dataclass(slots=True)
class ParsedMimeMessage:
    """Parsed email metadata, sanitized/plain bodies, and external attachment descriptors."""

    subject: str
    from_addr: dict[str, str] | None
    from_addresses: list[dict[str, str]]
    to: list[dict[str, str]]
    cc: list[dict[str, str]]
    bcc: list[dict[str, str]]
    reply_to: list[dict[str, str]]
    message_id: str | None
    in_reply_to: str | None
    references: list[str]
    date: datetime | None
    text_body: str
    html_body: str
    snippet: str
    attachments: list[dict[str, Any]] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "subject": self.subject,
            "from_addr": self.from_addr,
            "from_addresses": list(self.from_addresses),
            "to": list(self.to),
            "cc": list(self.cc),
            "bcc": list(self.bcc),
            "reply_to": list(self.reply_to),
            "message_id": self.message_id,
            "in_reply_to": self.in_reply_to,
            "references": list(self.references),
            "date": self.date,
            "text_body": self.text_body,
            "html_body": self.html_body,
            "snippet": self.snippet,
            "attachments": [dict(item) for item in self.attachments],
        }


def _decode_header_value(raw_value: Any) -> str:
    if raw_value is None:
        return ""
    text = str(raw_value)
    if not text:
        return ""
    if "=?" in text:
        try:
            decoded = str(make_header(decode_header(text)))
            return _WHITESPACE_RE.sub(" ", decoded).strip()
        except Exception:
            pass
    return _WHITESPACE_RE.sub(" ", text).strip()


def _parse_address_header(msg: Message, header_name: str) -> list[dict[str, str]]:
    raw_values = msg.get_all(header_name, [])
    if not raw_values:
        return []
    decoded_values = [_decode_header_value(val) for val in raw_values]
    parsed = getaddresses(decoded_values)
    result: list[dict[str, str]] = []
    seen: set[str] = set()
    for name, addr in parsed:
        clean_addr = addr.strip().lower()
        if not clean_addr or "@" not in clean_addr:
            continue
        if clean_addr in seen:
            continue
        seen.add(clean_addr)
        clean_name = _decode_header_value(name)
        result.append(EmailAddress(name=clean_name, email=clean_addr).to_dict())
    return result


def _normalize_message_id(raw_value: str | None) -> str | None:
    decoded = _decode_header_value(raw_value)
    if not decoded:
        return None
    match = _MSG_ID_TOKEN_RE.search(decoded)
    if not match:
        return None
    token = match.group(0).strip()
    if not token:
        return None
    if not token.startswith("<"):
        token = f"<{token}"
    if not token.endswith(">"):
        token = f"{token}>"
    return token


def _parse_references(raw_values: Sequence[Any]) -> list[str]:
    refs: list[str] = []
    seen: set[str] = set()
    for raw in raw_values:
        decoded = _decode_header_value(raw)
        for token in _MSG_ID_TOKEN_RE.findall(decoded):
            norm = _normalize_message_id(token)
            if norm and norm not in seen:
                seen.add(norm)
                refs.append(norm)
    return refs


def _parse_date_header(raw_value: Any) -> datetime | None:
    decoded = _decode_header_value(raw_value)
    if not decoded:
        return None
    try:
        dt = parsedate_to_datetime(decoded)
    except (TypeError, ValueError, IndexError, OverflowError):
        return None
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def _decode_part_bytes(part: Message) -> bytes:
    payload = part.get_payload(decode=True)
    if isinstance(payload, (bytes, bytearray)):
        return bytes(payload)
    raw = part.get_payload()
    if isinstance(raw, str):
        return raw.encode("utf-8", errors="replace")
    if isinstance(raw, list):
        # For nested message/rfc822 parts serialized as Message objects
        return b"".join(item.as_bytes() if isinstance(item, Message) else b"" for item in raw)
    return b""


def _decode_text_part(part: Message) -> str:
    raw_bytes = _decode_part_bytes(part)
    if not raw_bytes:
        return ""
    charset = part.get_content_charset() or "utf-8"
    for candidate in (charset, "utf-8", "latin-1"):
        try:
            return raw_bytes.decode(candidate, errors="replace")
        except LookupError:
            continue
    return raw_bytes.decode("utf-8", errors="replace")


def _clean_cid(raw_cid: Any) -> str | None:
    if not raw_cid:
        return None
    cleaned = _decode_header_value(raw_cid).strip().lstrip("<").rstrip(">").strip()
    return cleaned or None


def _default_filename(mime_type: str, part_id: str, cid: str | None) -> str:
    ext = ""
    if "/" in mime_type:
        subtype = mime_type.split("/", 1)[1].split(";", 1)[0].strip().lower()
        if subtype and subtype.isalnum() and len(subtype) <= 10:
            ext = f".{subtype}"
    if cid:
        safe_cid = re.sub(r"[^A-Za-z0-9._-]+", "_", cid)[:40]
        return f"inline-{safe_cid}{ext}" if not safe_cid.endswith(ext) else safe_cid
    return f"attachment-{part_id}{ext}"


def _make_snippet(text_body: str, html_body: str, max_len: int = 200) -> str:
    source = text_body.strip()
    if not source and html_body:
        source = re.sub(r"<[^>]+>", " ", html_body)
    normalized = _WHITESPACE_RE.sub(" ", source).strip()
    if len(normalized) <= max_len:
        return normalized
    return normalized[: max_len - 1].rstrip() + "…"


def _walk_mime_parts(
    part: Message,
    part_id: str,
    *,
    text_parts: list[str],
    html_parts: list[str],
    attachments: list[AttachmentDescriptor],
    payload_map: dict[str, tuple[bytes, str, str]] | None = None,
) -> None:
    content_type = (part.get_content_type() or "application/octet-stream").lower()
    disposition = (part.get_content_disposition() or "").lower()
    cid = _clean_cid(part.get("Content-ID"))
    filename = _decode_header_value(part.get_filename())

    # Treat message/rfc822 as a leaf attachment rather than merging inner email bodies.
    if part.is_multipart() and content_type != "message/rfc822":
        subparts = part.get_payload()
        if isinstance(subparts, list):
            for idx, sub in enumerate(subparts, start=1):
                if isinstance(sub, Message):
                    child_id = f"{part_id}.{idx}" if part_id != "0" else str(idx)
                    _walk_mime_parts(
                        sub,
                        child_id,
                        text_parts=text_parts,
                        html_parts=html_parts,
                        attachments=attachments,
                        payload_map=payload_map,
                    )
        return

    is_explicit_attachment = disposition == "attachment"
    is_inline_media = (
        cid is not None
        or disposition == "inline"
        or (
            content_type not in {"text/plain", "text/html"}
            and not content_type.startswith("multipart/")
        )
    )

    if content_type == "text/plain" and not is_explicit_attachment and not filename and cid is None:
        text_parts.append(_decode_text_part(part))
        return

    if content_type == "text/html" and not is_explicit_attachment and not filename and cid is None:
        html_parts.append(_decode_text_part(part))
        return

    if is_explicit_attachment or is_inline_media or filename or content_type == "message/rfc822":
        raw_payload = _decode_part_bytes(part)
        resolved_filename = filename or _default_filename(content_type, part_id, cid)
        is_inline = (not is_explicit_attachment) and (cid is not None or disposition == "inline")
        descriptor = AttachmentDescriptor(
            part_id=part_id,
            cid=cid,
            filename=resolved_filename,
            mime_type=content_type,
            size_bytes=len(raw_payload),
            is_inline=is_inline,
        )
        attachments.append(descriptor)
        if payload_map is not None:
            payload_map[part_id] = (raw_payload, content_type, resolved_filename)


def parse_raw_rfc822(raw_bytes: bytes) -> ParsedMimeMessage:
    """Parse raw RFC 5322 bytes into structured headers, bodies, and attachment metadata.

    Raw attachment bytes are never stored in the returned `attachments` descriptors.
    """
    if not isinstance(raw_bytes, (bytes, bytearray)) or not raw_bytes:
        raise ValueError("raw_bytes must be a non-empty bytes object")

    try:
        msg = BytesParser(policy=email.policy.default).parsebytes(bytes(raw_bytes))
    except Exception:
        msg = BytesParser(policy=email.policy.compat32).parsebytes(bytes(raw_bytes))

    from_list = _parse_address_header(msg, "From")
    to_list = _parse_address_header(msg, "To")
    cc_list = _parse_address_header(msg, "Cc")
    bcc_list = _parse_address_header(msg, "Bcc")
    reply_to_list = _parse_address_header(msg, "Reply-To")

    subject = _decode_header_value(msg.get("Subject"))
    message_id = _normalize_message_id(msg.get("Message-ID"))
    in_reply_to = _normalize_message_id(msg.get("In-Reply-To"))
    references = _parse_references(msg.get_all("References", []))
    date_dt = _parse_date_header(msg.get("Date"))

    text_parts: list[str] = []
    html_parts: list[str] = []
    descriptors: list[AttachmentDescriptor] = []

    _walk_mime_parts(
        msg,
        "0",
        text_parts=text_parts,
        html_parts=html_parts,
        attachments=descriptors,
    )

    text_body = "\n".join(part for part in text_parts if part)
    html_body = "\n".join(part for part in html_parts if part)
    snippet = _make_snippet(text_body, html_body)

    return ParsedMimeMessage(
        subject=subject,
        from_addr=from_list[0] if from_list else None,
        from_addresses=from_list,
        to=to_list,
        cc=cc_list,
        bcc=bcc_list,
        reply_to=reply_to_list,
        message_id=message_id,
        in_reply_to=in_reply_to,
        references=references,
        date=date_dt,
        text_body=text_body,
        html_body=html_body,
        snippet=snippet,
        attachments=[desc.to_dict() for desc in descriptors],
    )


def extract_attachment_payload(
    raw_bytes: bytes,
    part_id: str,
) -> tuple[bytes, str, str] | None:
    """Extract `(data, mime_type, filename)` for a specific `part_id` from raw RFC 5322 bytes."""
    try:
        msg = BytesParser(policy=email.policy.default).parsebytes(bytes(raw_bytes))
    except Exception:
        msg = BytesParser(policy=email.policy.compat32).parsebytes(bytes(raw_bytes))

    payload_map: dict[str, tuple[bytes, str, str]] = {}
    _walk_mime_parts(
        msg,
        "0",
        text_parts=[],
        html_parts=[],
        attachments=[],
        payload_map=payload_map,
    )
    return payload_map.get(part_id)


def make_deterministic_message_id(seed: str, domain: str = "mailox.me") -> str:
    """Build a deterministic RFC 5322 Message-ID from a unique job/draft seed."""
    clean_domain = re.sub(r"[^a-zA-Z0-9.-]", "", domain) or "mailox.me"
    uid = uuid.uuid5(uuid.NAMESPACE_URL, f"mailox-send:{seed}")
    return f"<{uid.hex}@{clean_domain}>"


def _format_recipient(recipient: str | Mapping[str, Any]) -> str:
    if isinstance(recipient, str):
        return recipient.strip()
    addr = str(recipient.get("email") or "").strip()
    name = str(recipient.get("name") or "").strip()
    if not addr:
        return ""
    return formataddr((name, addr)) if name else addr


def _format_recipient_list(recipients: Sequence[str | Mapping[str, Any]] | None) -> str:
    if not recipients:
        return ""
    formatted = [_format_recipient(item) for item in recipients]
    return ", ".join(item for item in formatted if item)


def _read_attachment_bytes(item: Mapping[str, Any]) -> bytes:
    raw_data = item.get("data")
    if isinstance(raw_data, (bytes, bytearray)):
        return bytes(raw_data)
    stream: BinaryIO | None = item.get("stream") or item.get("file_obj")
    if stream is not None:
        chunk = stream.read()
        if isinstance(chunk, (bytes, bytearray)):
            return bytes(chunk)
        raise ValueError("Attachment stream did not return bytes")
    raise ValueError("Outgoing attachment must provide 'data' bytes or a readable 'stream'")


def build_raw_rfc822(
    *,
    from_email: str | Mapping[str, Any],
    to: Sequence[str | Mapping[str, Any]],
    subject: str,
    text_body: str | None = None,
    html_body: str | None = None,
    cc: Sequence[str | Mapping[str, Any]] = (),
    bcc: Sequence[str | Mapping[str, Any]] = (),
    reply_to: str | Mapping[str, Any] | None = None,
    message_id: str | None = None,
    in_reply_to: str | None = None,
    references: Sequence[str] | str | None = None,
    attachments: Iterable[Mapping[str, Any]] = (),
    message_id_seed: str | None = None,
    message_id_domain: str = "mailox.me",
) -> bytes:
    """Build clean RFC 5322 / MIME bytes with UTF-8 bodies and GridFS/bytes attachments."""
    msg = EmailMessage(policy=email.policy.SMTP)

    formatted_from = _format_recipient(from_email)
    if not formatted_from:
        raise ValueError("from_email is required")
    msg["From"] = formatted_from

    to_header = _format_recipient_list(to)
    if to_header:
        msg["To"] = to_header

    cc_header = _format_recipient_list(cc)
    if cc_header:
        msg["Cc"] = cc_header

    bcc_header = _format_recipient_list(bcc)
    if bcc_header:
        msg["Bcc"] = bcc_header

    if reply_to:
        reply_to_header = _format_recipient(reply_to)
        if reply_to_header:
            msg["Reply-To"] = reply_to_header

    msg["Subject"] = _WHITESPACE_RE.sub(" ", subject or "").strip()

    resolved_msgid = _normalize_message_id(message_id)
    if not resolved_msgid:
        seed = message_id_seed or uuid.uuid4().hex
        resolved_msgid = make_deterministic_message_id(seed, domain=message_id_domain)
    msg["Message-ID"] = resolved_msgid

    if in_reply_to:
        norm_reply = _normalize_message_id(in_reply_to)
        if norm_reply:
            msg["In-Reply-To"] = norm_reply

    if references:
        if isinstance(references, str):
            ref_list = _parse_references([references])
        else:
            ref_list = _parse_references(references)
        if ref_list:
            msg["References"] = " ".join(ref_list)

    plain = text_body if text_body is not None else ""
    html = html_body if html_body is not None else ""

    if plain and html:
        msg.set_content(plain, subtype="plain", charset="utf-8")
        msg.add_alternative(html, subtype="html", charset="utf-8")
    elif html:
        msg.set_content(html, subtype="html", charset="utf-8")
    else:
        msg.set_content(plain, subtype="plain", charset="utf-8")

    for att in attachments:
        payload = _read_attachment_bytes(att)
        mime_type = str(att.get("mime_type") or "application/octet-stream").strip()
        if "/" in mime_type:
            maintype, subtype = mime_type.split("/", 1)
            subtype = subtype.split(";", 1)[0].strip() or "octet-stream"
        else:
            maintype, subtype = "application", "octet-stream"
        filename = str(att.get("filename") or "attachment").replace("\r", "").replace("\n", "")
        cid = _clean_cid(att.get("cid"))
        is_inline = bool(att.get("is_inline") and cid)

        if is_inline and html:
            # Attach inline resource alongside the HTML part when present.
            html_part = msg.get_body(preferencelist=("html",))
            if html_part is not None:
                html_part.add_related(
                    payload,
                    maintype=maintype,
                    subtype=subtype,
                    cid=f"<{cid}>",
                    filename=filename,
                    disposition="inline",
                )
                continue

        msg.add_attachment(
            payload,
            maintype=maintype,
            subtype=subtype,
            filename=filename,
        )

    return msg.as_bytes(policy=email.policy.SMTP)
