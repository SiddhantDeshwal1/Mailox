"""NVIDIA NIM AI adapter, prompt builders, and FastAPI router for Mailox."""

from __future__ import annotations

from typing import Any

__all__ = [
    "AiDisabledError",
    "NvidiaApiError",
    "NvidiaNimClient",
    "router",
]


def __getattr__(name: str) -> Any:
    if name in {"AiDisabledError", "NvidiaApiError", "NvidiaNimClient"}:
        from app.ai import nvidia_client

        return getattr(nvidia_client, name)
    if name == "router":
        from app.ai import router as ai_router

        return ai_router.router
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
