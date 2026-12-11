"""Versioned, immutable content accepted by the sending boundary."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class SendAttachment(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    gridfs_file_id: str
    filename: str
    mime_type: str
    sha256: str
    cid: str | None = None
    is_inline: bool = False


class SendCommand(BaseModel):
    """All delivery inputs; workers must never consult mutable drafts."""

    model_config = ConfigDict(frozen=True, extra="forbid", populate_by_name=True)

    version: Literal[1] = 1
    sender: str = Field(alias="from", min_length=1)
    to: tuple[str, ...] = Field(min_length=1)
    cc: tuple[str, ...] = ()
    bcc: tuple[str, ...] = ()
    subject: str = ""
    text_body: str = ""
    html_body: str = ""
    rfc822_message_id: str
    gmail_thread_id: str | None = None
    in_reply_to: str | None = None
    references: tuple[str, ...] = ()
    attachments: tuple[SendAttachment, ...] = ()

    @field_validator("sender", "subject", "rfc822_message_id", "in_reply_to")
    @classmethod
    def single_line(cls, value: str | None) -> str | None:
        if value is not None and any(c in value for c in "\r\n"):
            raise ValueError("Mail headers must contain a single line")
        return value

    @field_validator("to", "cc", "bcc", "references")
    @classmethod
    def header_list(cls, values: tuple[str, ...]) -> tuple[str, ...]:
        for value in values:
            cls.single_line(value)
        return values
