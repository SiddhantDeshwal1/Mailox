"""FastAPI router for NVIDIA NIM-powered Mailox AI endpoints."""

from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Any

from fastapi import APIRouter, Depends, Request, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from app.ai.nvidia_client import AiDisabledError, NvidiaApiError, NvidiaNimClient
from app.ai.prompts import (
    build_classify_messages,
    build_draft_reply_messages,
    build_rewrite_messages,
    build_summarize_messages,
    normalize_classification_result,
)
from app.auth import repository as auth_repository
from app.auth.router import _error_response, get_app_settings, get_current_token_claims
from app.cache import preferences_cache, user_workspace_cache
from app.config import Settings
from app.db import get_db_conn

router = APIRouter(prefix="/api/v1/ai", tags=["ai"])

TEXT_EXTRACTABLE_MIME_TYPES = frozenset(
    {
        "text/plain",
        "text/csv",
        "text/markdown",
        "application/json",
        "text/calendar",
    }
)
MAX_ATTACHMENT_TEXT_BYTES = 64 * 1024


class SummarizeRequest(BaseModel):
    """Request payload for summarizing an email thread or provided text."""

    model_config = ConfigDict(extra="forbid")

    thread_id: str | None = Field(default=None, max_length=128)
    subject: str = Field(default="", max_length=500)
    messages: list[dict[str, Any]] = Field(default_factory=list, max_length=50)
    include_attachment_ids: list[str] = Field(default_factory=list, max_length=10)
    stream: bool = False


class ClassifyRequest(BaseModel):
    """Request payload for hierarchical email classification."""

    model_config = ConfigDict(extra="forbid")

    thread_id: str | None = Field(default=None, max_length=128)
    message_id: str | None = Field(default=None, max_length=128)
    sender: str = Field(default="", max_length=320)
    subject: str = Field(default="", max_length=500)
    snippet: str = Field(default="", max_length=1000)
    body_text: str = Field(default="", max_length=30000)
    include_attachment_ids: list[str] = Field(default_factory=list, max_length=10)


class DraftReplyRequest(BaseModel):
    """Request payload for AI-assisted reply drafting."""

    model_config = ConfigDict(extra="forbid")

    thread_id: str | None = Field(default=None, max_length=128)
    subject: str = Field(default="", max_length=500)
    messages: list[dict[str, Any]] = Field(default_factory=list, max_length=50)
    instructions: str = Field(default="", max_length=1500)
    tone: str = Field(default="professional", max_length=64)
    include_attachment_ids: list[str] = Field(default_factory=list, max_length=10)
    stream: bool = False


class RewriteRequest(BaseModel):
    """Request payload for rewriting an email draft."""

    model_config = ConfigDict(extra="forbid")

    draft_id: str | None = Field(default=None, max_length=128)
    subject: str = Field(default="", max_length=500)
    draft_text: str = Field(default="", max_length=30000)
    tone: str = Field(default="concise", max_length=64)
    instructions: str = Field(default="", max_length=1500)
    stream: bool = False


def _resolve_active_user(
    claims: dict[str, Any],
    conn: Any,
) -> dict[str, Any]:
    user_id = str(claims.get("sub") or "").strip()
    if not user_id:
        raise _error_response(
            status.HTTP_401_UNAUTHORIZED,
            "UNAUTHORIZED",
            "Token missing subject claim",
        )
    cached_user = user_workspace_cache.get(user_id)
    if isinstance(cached_user, dict) and cached_user.get("is_active", True):
        return dict(cached_user)
    user = auth_repository.get_user_with_workspace_by_id(conn, user_id)
    if user is None or not user.get("is_active", True):
        raise _error_response(
            status.HTTP_401_UNAUTHORIZED,
            "UNAUTHORIZED",
            "User account is unavailable or inactive",
        )
    user_workspace_cache.set(user_id, dict(user))
    return user


def _get_mail_repo(request: Request) -> Any:
    """Resolve MailRepository from app.state or construct from app.state.mongo_db."""
    repo = getattr(request.app.state, "mail_repository", None)
    if repo is not None:
        return repo
    mongo_db = getattr(request.app.state, "mongo_db", None)
    if mongo_db is None:
        return None
    from app.mail.repository import MailRepository

    gridfs_bucket = getattr(request.app.state, "mail_gridfs_bucket", None)
    return MailRepository(mongo_db, gridfs_bucket=gridfs_bucket)


def _require_ai_access(
    request: Request,
    claims: dict[str, Any] = Depends(get_current_token_claims),
    conn: Any = Depends(get_db_conn),
    settings: Settings = Depends(get_app_settings),
) -> tuple[dict[str, Any], NvidiaNimClient, Any]:
    user = _resolve_active_user(claims, conn)
    user_id = user["user_id"]

    custom_client = getattr(request.app.state, "nvidia_client", None)
    if custom_client is not None:
        ai_client = custom_client
        if not getattr(settings, "is_nvidia_ai_enabled", True):
            raise _error_response(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "AI_DISABLED",
                "NVIDIA AI features are currently disabled",
            )
    else:
        try:
            ai_client = NvidiaNimClient.from_settings(settings)
        except AiDisabledError as exc:
            raise _error_response(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "AI_DISABLED",
                str(exc),
            ) from exc

    repo = _get_mail_repo(request)
    if repo is None:
        raise _error_response(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "AI_DISABLED",
            "Mail store is unavailable for AI consent verification",
        )

    prefs = preferences_cache.get(user_id)
    if prefs is None:
        prefs = repo.get_or_create_preferences(user_id)
        if isinstance(prefs, dict):
            preferences_cache.set(user_id, dict(prefs))
    if prefs.get("ai_consent_granted") is not True:
        raise _error_response(
            status.HTTP_403_FORBIDDEN,
            "AI_CONSENT_REQUIRED",
            "Explicit AI consent is required before sending email content to NVIDIA NIM",
        )

    mongo_db = (
        getattr(request.app.state, "mongo_db", None)
        or getattr(repo, "_db", None)
        or getattr(repo, "db", None)
    )
    return user, ai_client, mongo_db


def _load_thread_context(
    mongo_db: Any,
    *,
    user_id: str,
    thread_id: str,
) -> tuple[str, list[dict[str, Any]]]:
    if mongo_db is None:
        raise _error_response(
            status.HTTP_404_NOT_FOUND,
            "THREAD_NOT_FOUND",
            "Thread not found",
        )
    thread = mongo_db["mail_threads"].find_one({"id": thread_id, "user_id": user_id})
    if thread is None:
        thread = mongo_db["mail_threads"].find_one({"_id": thread_id, "user_id": user_id})
    if thread is None:
        thread = mongo_db["mail_threads"].find_one({"thread_id": thread_id, "user_id": user_id})
    if thread is None:
        raise _error_response(
            status.HTTP_404_NOT_FOUND,
            "THREAD_NOT_FOUND",
            "Thread not found",
        )
    messages = list(mongo_db["mail_messages"].find({"thread_id": thread_id, "user_id": user_id}))
    subject = str(thread.get("subject") or "")
    normalized_msgs = [
        {
            "from": m.get("from_addr") or m.get("from_email") or m.get("sender") or "",
            "to": m.get("to_addrs") or m.get("to") or [],
            "sent_at": str(
                m.get("internal_date") or m.get("sent_at") or m.get("received_at") or ""
            ),
            "body_text": m.get("body_text") or m.get("text_body") or m.get("snippet") or "",
        }
        for m in messages
    ]
    return subject, normalized_msgs


def _load_whitelisted_attachments(
    request: Request,
    mongo_db: Any,
    *,
    user_id: str,
    attachment_ids: list[str],
) -> list[dict[str, str]]:
    """Load user-owned, clean, text-extractable attachments only when requested."""
    if not attachment_ids:
        return []
    if mongo_db is None:
        raise _error_response(
            status.HTTP_404_NOT_FOUND,
            "ATTACHMENT_NOT_FOUND",
            "Attachment store unavailable",
        )
    gridfs_bucket = getattr(request.app.state, "mail_gridfs_bucket", None)
    extracted: list[dict[str, str]] = []
    for att_id in attachment_ids:
        att = None
        for col_name in ("mail_draft_attachments", "mail_attachments", "mail_incoming_attachments"):
            att = mongo_db[col_name].find_one({"id": att_id, "user_id": user_id})
            if att is None:
                att = mongo_db[col_name].find_one({"_id": att_id, "user_id": user_id})
            if att is None:
                att = mongo_db[col_name].find_one({"attachment_id": att_id, "user_id": user_id})
            if att is not None:
                break
        if att is None:
            raise _error_response(
                status.HTTP_404_NOT_FOUND,
                "ATTACHMENT_NOT_FOUND",
                f"Attachment {att_id} not found",
            )
        if att.get("scan_status") not in (None, "clean"):
            raise _error_response(
                status.HTTP_403_FORBIDDEN,
                "ATTACHMENT_BLOCKED",
                "Attachment cannot be processed by AI until scan is clean",
            )
        raw_mime = att.get("mime_type") or att.get("content_type") or ""
        content_type = str(raw_mime).split(";")[0].strip().lower()
        if content_type not in TEXT_EXTRACTABLE_MIME_TYPES:
            raise _error_response(
                status.HTTP_400_BAD_REQUEST,
                "ATTACHMENT_NOT_TEXT_EXTRACTABLE",
                f"Attachment content type {content_type!r} is not text-extractable for AI",
            )

        text_content = att.get("extracted_text")
        blob_id = att.get("gridfs_file_id") or att.get("gridfs_id")
        if text_content is None and gridfs_bucket is not None and blob_id is not None:
            stream = gridfs_bucket.open_download_stream(blob_id)
            raw_bytes = stream.read(MAX_ATTACHMENT_TEXT_BYTES)
            text_content = raw_bytes.decode("utf-8", errors="replace")

        extracted.append(
            {
                "filename": str(att.get("filename") or att_id),
                "content_type": content_type,
                "text": str(text_content or "")[:MAX_ATTACHMENT_TEXT_BYTES],
            }
        )
    return extracted


def _sse_stream_response(chunks: Iterator[str]) -> StreamingResponse:
    def _event_gen() -> Iterator[str]:
        try:
            for delta in chunks:
                payload = json.dumps({"delta": delta}, ensure_ascii=False)
                yield f"data: {payload}\n\n"
            yield "data: [DONE]\n\n"
        except NvidiaApiError as exc:
            err_payload = json.dumps({"error": {"code": "AI_UPSTREAM_ERROR", "message": str(exc)}})
            yield f"event: error\ndata: {err_payload}\n\n"

    return StreamingResponse(
        _event_gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/summarize")
def summarize_email(
    payload: SummarizeRequest,
    request: Request,
    ai_ctx: tuple[dict[str, Any], NvidiaNimClient, Any] = Depends(_require_ai_access),
) -> Any:
    """Summarize an email thread or supplied messages using NVIDIA NIM."""
    user, ai_client, mongo_db = ai_ctx
    user_id = user["user_id"]

    subject = payload.subject
    messages_data = payload.messages
    if payload.thread_id:
        loaded_subject, loaded_msgs = _load_thread_context(
            mongo_db, user_id=user_id, thread_id=payload.thread_id
        )
        subject = subject or loaded_subject
        messages_data = loaded_msgs or messages_data

    if not subject and not messages_data:
        raise _error_response(
            status.HTTP_400_BAD_REQUEST,
            "EMPTY_AI_INPUT",
            "Provide thread_id or messages to summarize",
        )

    attachment_texts = _load_whitelisted_attachments(
        request,
        mongo_db,
        user_id=user_id,
        attachment_ids=payload.include_attachment_ids,
    )
    prompt_messages = build_summarize_messages(
        subject=subject,
        messages_data=messages_data,
        attachment_texts=attachment_texts,
    )

    if payload.stream:
        return _sse_stream_response(ai_client.stream_chat_completions(prompt_messages))

    try:
        result = ai_client.chat_completions(prompt_messages)
    except NvidiaApiError as exc:
        raise _error_response(
            status.HTTP_502_BAD_GATEWAY,
            "AI_UPSTREAM_ERROR",
            str(exc),
        ) from exc

    return {
        "summary": result["content"],
        "model": result["model"],
        "usage": result["usage"],
    }


@router.post("/classify")
def classify_email(
    payload: ClassifyRequest,
    request: Request,
    ai_ctx: tuple[dict[str, Any], NvidiaNimClient, Any] = Depends(_require_ai_access),
) -> dict[str, Any]:
    """Classify an email into Mailox's 10-parent hierarchical taxonomy."""
    user, ai_client, mongo_db = ai_ctx
    user_id = user["user_id"]

    sender = payload.sender
    subject = payload.subject
    snippet = payload.snippet
    body_text = payload.body_text

    if payload.message_id and mongo_db is not None:
        msg = mongo_db["mail_messages"].find_one({"id": payload.message_id, "user_id": user_id})
        if msg is None:
            msg = mongo_db["mail_messages"].find_one(
                {"_id": payload.message_id, "user_id": user_id}
            )
        if msg is None:
            msg = mongo_db["mail_messages"].find_one(
                {"message_id": payload.message_id, "user_id": user_id}
            )
        if msg is None:
            raise _error_response(
                status.HTTP_404_NOT_FOUND,
                "MESSAGE_NOT_FOUND",
                "Message not found",
            )
        sender = sender or str(
            msg.get("from_addr") or msg.get("from_email") or msg.get("sender") or ""
        )
        subject = subject or str(msg.get("subject") or "")
        snippet = snippet or str(msg.get("snippet") or "")
        body_text = body_text or str(msg.get("body_text") or msg.get("text_body") or "")
    elif payload.thread_id:
        loaded_subject, loaded_msgs = _load_thread_context(
            mongo_db, user_id=user_id, thread_id=payload.thread_id
        )
        subject = subject or loaded_subject
        if loaded_msgs:
            last_msg = loaded_msgs[-1]
            sender = sender or str(last_msg.get("from") or "")
            body_text = body_text or str(last_msg.get("body_text") or "")

    if not any((sender, subject, snippet, body_text)):
        raise _error_response(
            status.HTTP_400_BAD_REQUEST,
            "EMPTY_AI_INPUT",
            "Provide message_id, thread_id, or email fields to classify",
        )

    attachment_texts = _load_whitelisted_attachments(
        request,
        mongo_db,
        user_id=user_id,
        attachment_ids=payload.include_attachment_ids,
    )
    prompt_messages = build_classify_messages(
        subject=subject,
        sender=sender,
        snippet=snippet,
        body_text=body_text,
        attachment_texts=attachment_texts,
    )

    try:
        result = ai_client.chat_completions(prompt_messages, temperature=0.1, max_tokens=256)
    except NvidiaApiError as exc:
        raise _error_response(
            status.HTTP_502_BAD_GATEWAY,
            "AI_UPSTREAM_ERROR",
            str(exc),
        ) from exc

    classification = normalize_classification_result(result["content"])
    return {
        **classification,
        "model": result["model"],
        "usage": result["usage"],
    }


@router.post("/draft")
def draft_reply(
    payload: DraftReplyRequest,
    request: Request,
    ai_ctx: tuple[dict[str, Any], NvidiaNimClient, Any] = Depends(_require_ai_access),
) -> Any:
    """Draft an email reply using NVIDIA NIM."""
    user, ai_client, mongo_db = ai_ctx
    user_id = user["user_id"]

    subject = payload.subject
    messages_data = payload.messages
    if payload.thread_id:
        loaded_subject, loaded_msgs = _load_thread_context(
            mongo_db, user_id=user_id, thread_id=payload.thread_id
        )
        subject = subject or loaded_subject
        messages_data = loaded_msgs or messages_data

    if not subject and not messages_data and not payload.instructions:
        raise _error_response(
            status.HTTP_400_BAD_REQUEST,
            "EMPTY_AI_INPUT",
            "Provide thread_id, messages, or instructions to draft a reply",
        )

    attachment_texts = _load_whitelisted_attachments(
        request,
        mongo_db,
        user_id=user_id,
        attachment_ids=payload.include_attachment_ids,
    )
    prompt_messages = build_draft_reply_messages(
        subject=subject,
        messages_data=messages_data,
        instructions=payload.instructions,
        tone=payload.tone,
        attachment_texts=attachment_texts,
    )

    if payload.stream:
        return _sse_stream_response(ai_client.stream_chat_completions(prompt_messages))

    try:
        result = ai_client.chat_completions(prompt_messages)
    except NvidiaApiError as exc:
        raise _error_response(
            status.HTTP_502_BAD_GATEWAY,
            "AI_UPSTREAM_ERROR",
            str(exc),
        ) from exc

    return {
        "draft_text": result["content"],
        "model": result["model"],
        "usage": result["usage"],
    }


@router.post("/rewrite")
def rewrite_draft(
    payload: RewriteRequest,
    ai_ctx: tuple[dict[str, Any], NvidiaNimClient, Any] = Depends(_require_ai_access),
) -> Any:
    """Rewrite a user-supplied or stored draft using NVIDIA NIM."""
    user, ai_client, mongo_db = ai_ctx
    user_id = user["user_id"]

    subject = payload.subject
    draft_text = payload.draft_text
    if payload.draft_id and mongo_db is not None:
        draft = mongo_db["mail_drafts"].find_one({"id": payload.draft_id, "user_id": user_id})
        if draft is None:
            draft = mongo_db["mail_drafts"].find_one({"_id": payload.draft_id, "user_id": user_id})
        if draft is None:
            draft = mongo_db["mail_drafts"].find_one(
                {"draft_id": payload.draft_id, "user_id": user_id}
            )
        if draft is None:
            raise _error_response(
                status.HTTP_404_NOT_FOUND,
                "DRAFT_NOT_FOUND",
                "Draft not found",
            )
        subject = subject or str(draft.get("subject") or "")
        draft_text = draft_text or str(draft.get("body_text") or draft.get("text_body") or "")

    if not draft_text.strip():
        raise _error_response(
            status.HTTP_400_BAD_REQUEST,
            "EMPTY_AI_INPUT",
            "Provide draft_id or draft_text to rewrite",
        )

    prompt_messages = build_rewrite_messages(
        draft_text=draft_text,
        subject=subject,
        tone=payload.tone,
        instructions=payload.instructions,
    )

    if payload.stream:
        return _sse_stream_response(ai_client.stream_chat_completions(prompt_messages))

    try:
        result = ai_client.chat_completions(prompt_messages)
    except NvidiaApiError as exc:
        raise _error_response(
            status.HTTP_502_BAD_GATEWAY,
            "AI_UPSTREAM_ERROR",
            str(exc),
        ) from exc

    return {
        "rewritten_text": result["content"],
        "model": result["model"],
        "usage": result["usage"],
    }
