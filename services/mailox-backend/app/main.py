"""FastAPI application factory, lifecycle management, and health probe."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.auth.router import router as auth_router
from app.config import Settings, load_settings, validate_runtime_settings
from app.db import check_db_health, close_pool, create_pool


def create_app(
    settings: Settings | None = None,
    *,
    db_pool: Any | None = None,
    init_db_pool: bool = True,
) -> FastAPI:
    """Create and configure the Mailox FastAPI application."""
    runtime_settings = settings or load_settings()

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        validate_runtime_settings(runtime_settings)
        application.state.settings = runtime_settings

        owns_pool = False
        pool = db_pool
        if pool is None and init_db_pool and runtime_settings.database_url:
            pool = create_pool(
                runtime_settings.database_url,
                min_size=runtime_settings.db_pool_min_size,
                max_size=runtime_settings.db_pool_max_size,
            )
            owns_pool = True

        application.state.db_pool = pool
        try:
            yield
        finally:
            if owns_pool:
                close_pool(pool)

    application = FastAPI(
        title="Mailox Auth Backend",
        version="0.1.0",
        lifespan=lifespan,
    )
    application.state.settings = runtime_settings
    application.state.db_pool = db_pool

    application.add_middleware(
        CORSMiddleware,
        allow_origins=list(runtime_settings.cors_allowed_origins),
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["*"],
    )

    application.include_router(auth_router)

    @application.get("/healthz", tags=["health"])
    def healthz(request: Request) -> JSONResponse:
        pool = getattr(request.app.state, "db_pool", None)
        if check_db_health(pool):
            return JSONResponse(
                status_code=status.HTTP_200_OK,
                content={"status": "ok", "database": "ok"},
            )
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={"status": "degraded", "database": "unavailable"},
        )

    return application


app = create_app()
