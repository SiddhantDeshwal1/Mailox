"""NVIDIA NIM OpenAI-compatible HTTP client for Mailox AI features."""

from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Any

import httpx

from app.config import Settings, is_placeholder_secret

DEFAULT_NVIDIA_BASE_URL = "https://integrate.api.nvidia.com/v1"
DEFAULT_NVIDIA_MODEL = "meta/llama-3.1-70b-instruct"


class AiDisabledError(RuntimeError):
    """Raised when NVIDIA AI is disabled or missing required configuration."""


class NvidiaApiError(RuntimeError):
    """Raised when the upstream NVIDIA NIM endpoint fails or returns invalid data."""

    def __init__(self, message: str, *, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code


class NvidiaNimClient:
    """Thin synchronous client for NVIDIA NIM `/chat/completions`."""

    def __init__(
        self,
        base_url: str,
        api_key: str,
        model: str,
        *,
        timeout_seconds: float = 30.0,
        http_client: httpx.Client | None = None,
    ) -> None:
        self.base_url = (base_url or "").strip().rstrip("/")
        self.api_key = (api_key or "").strip()
        self.model = (model or "").strip()
        self.timeout_seconds = timeout_seconds
        self._http_client = http_client

    @property
    def is_configured(self) -> bool:
        """Return True when base_url, non-placeholder api_key, and model are set."""
        return bool(
            self.base_url
            and self.model
            and self.api_key
            and not is_placeholder_secret(self.api_key)
        )

    @classmethod
    def from_settings(
        cls,
        settings: Settings,
        *,
        http_client: httpx.Client | None = None,
    ) -> NvidiaNimClient:
        """Construct a client from runtime Settings, enforcing enablement checks."""
        enabled_flag = getattr(settings, "is_nvidia_ai_enabled", None)
        if enabled_flag is False:
            raise AiDisabledError("NVIDIA AI features are disabled")

        base_url = (
            getattr(settings, "nvidia_api_base_url", None)
            or getattr(settings, "nvidia_nim_base_url", None)
            or getattr(settings, "nvidia_base_url", None)
            or getattr(settings, "nvidia_ai_base_url", None)
            or DEFAULT_NVIDIA_BASE_URL
        )
        api_key = (
            getattr(settings, "nvidia_api_key", None)
            or getattr(settings, "nvidia_nim_api_key", None)
            or getattr(settings, "nvidia_ai_api_key", None)
            or ""
        )
        model = (
            getattr(settings, "nvidia_model", None)
            or getattr(settings, "nvidia_nim_model", None)
            or getattr(settings, "nvidia_ai_model", None)
            or DEFAULT_NVIDIA_MODEL
        )
        client = cls(
            base_url=str(base_url),
            api_key=str(api_key),
            model=str(model),
            http_client=http_client,
        )
        if not client.is_configured:
            raise AiDisabledError("NVIDIA NIM credentials are not configured")
        return client

    def _ensure_configured(self) -> None:
        if not self.is_configured:
            raise AiDisabledError("NVIDIA NIM client is not configured")

    def _headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        }

    def chat_completions(
        self,
        messages: list[dict[str, str]],
        *,
        temperature: float = 0.2,
        max_tokens: int = 1024,
        response_format: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Execute a non-streaming `/chat/completions` request."""
        self._ensure_configured()
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
            "stream": False,
        }
        if response_format is not None:
            payload["response_format"] = response_format

        url = f"{self.base_url}/chat/completions"
        client = self._http_client or httpx.Client(timeout=self.timeout_seconds)
        owns_client = self._http_client is None
        try:
            response = client.post(url, headers=self._headers(), json=payload)
        except httpx.HTTPError as exc:
            raise NvidiaApiError(f"NVIDIA NIM request failed: {exc.__class__.__name__}") from exc
        finally:
            if owns_client:
                client.close()

        if response.status_code != 200:
            raise NvidiaApiError(
                f"NVIDIA NIM returned HTTP {response.status_code}",
                status_code=response.status_code,
            )

        try:
            data = response.json()
        except ValueError as exc:
            raise NvidiaApiError("NVIDIA NIM returned malformed JSON") from exc

        choices = data.get("choices") if isinstance(data, dict) else None
        if not isinstance(choices, list) or not choices:
            raise NvidiaApiError("NVIDIA NIM response missing choices")

        message = choices[0].get("message") if isinstance(choices[0], dict) else None
        content = message.get("content") if isinstance(message, dict) else None
        if not isinstance(content, str):
            raise NvidiaApiError("NVIDIA NIM response missing assistant message content")

        return {
            "content": content,
            "model": str(data.get("model") or self.model),
            "usage": data.get("usage") if isinstance(data.get("usage"), dict) else {},
        }

    def stream_chat_completions(
        self,
        messages: list[dict[str, str]],
        *,
        temperature: float = 0.2,
        max_tokens: int = 1024,
    ) -> Iterator[str]:
        """Execute a streaming `/chat/completions` request and yield text deltas."""
        self._ensure_configured()
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
            "stream": True,
        }
        url = f"{self.base_url}/chat/completions"
        headers = {**self._headers(), "Accept": "text/event-stream"}

        client = self._http_client or httpx.Client(timeout=self.timeout_seconds)
        owns_client = self._http_client is None
        try:
            with client.stream("POST", url, headers=headers, json=payload) as response:
                if response.status_code != 200:
                    raise NvidiaApiError(
                        f"NVIDIA NIM streaming returned HTTP {response.status_code}",
                        status_code=response.status_code,
                    )
                for raw_line in response.iter_lines():
                    line = raw_line.strip() if isinstance(raw_line, str) else ""
                    if not line or not line.startswith("data:"):
                        continue
                    data_str = line[5:].strip()
                    if data_str == "[DONE]":
                        break
                    try:
                        chunk = json.loads(data_str)
                    except ValueError as exc:
                        raise NvidiaApiError("Malformed SSE chunk from NVIDIA NIM") from exc
                    choices = chunk.get("choices") if isinstance(chunk, dict) else None
                    if not isinstance(choices, list) or not choices:
                        continue
                    delta = choices[0].get("delta") if isinstance(choices[0], dict) else None
                    content = delta.get("content") if isinstance(delta, dict) else None
                    if isinstance(content, str) and content:
                        yield content
        except httpx.HTTPError as exc:
            raise NvidiaApiError(f"NVIDIA NIM stream failed: {exc.__class__.__name__}") from exc
        finally:
            if owns_client:
                client.close()
