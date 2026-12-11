"""FastAPI application factory, lifecycle management, and health probe."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pymongo.database import Database

from app.auth.router import router as auth_router
from app.config import Settings, load_settings, validate_runtime_settings
from app.db import check_db_health, close_pool, create_pool
from app.mail.mongo import (
    check_mongo_health,
    close_mongo_client,
    create_gridfs_bucket,
    create_mongo_client,
    ensure_mongo_indexes,
    get_database,
)

try:
    from app.mail.router import router as mail_router
except ModuleNotFoundError as exc:
    if exc.name != "app.mail.router":
        raise
    mail_router = None

try:
    from app.ai.router import router as ai_router
except ModuleNotFoundError as exc:
    if exc.name not in {"app.ai", "app.ai.router"}:
        raise
    ai_router = None

logger = logging.getLogger(__name__)


def create_app(
    settings: Settings | None = None,
    *,
    db_pool: Any | None = None,
    init_db_pool: bool = True,
    mongo_db: Any | None = None,
    init_mongo: bool = True,
    mail_gridfs_bucket: Any | None = None,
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
                max_idle=getattr(runtime_settings, "db_pool_max_idle_seconds", 60.0),
            )
            owns_pool = True

        owns_mongo = False
        mongo_client = None
        active_mongo_db = mongo_db
        active_gridfs_bucket = mail_gridfs_bucket
        if active_mongo_db is None and init_mongo and runtime_settings.mongodb_url:
            mongo_client = create_mongo_client(runtime_settings.mongodb_url)
            active_mongo_db = get_database(mongo_client, runtime_settings.mongodb_db_name)
            owns_mongo = True
            try:
                ensure_mongo_indexes(active_mongo_db)
            except Exception:
                logger.warning("Failed to ensure MongoDB indexes on startup", exc_info=True)

        if active_gridfs_bucket is None and isinstance(active_mongo_db, Database):
            active_gridfs_bucket = create_gridfs_bucket(active_mongo_db)

        application.state.db_pool = pool
        application.state.mongo_client = mongo_client
        application.state.mongo_db = active_mongo_db
        application.state.mail_gridfs_bucket = active_gridfs_bucket
        try:
            yield
        finally:
            if owns_mongo:
                close_mongo_client(mongo_client)
            if owns_pool:
                close_pool(pool)

    application = FastAPI(
        title="Mailox Backend",
        version="0.1.0",
        lifespan=lifespan,
    )
    application.state.settings = runtime_settings
    application.state.db_pool = db_pool
    application.state.mongo_client = None
    application.state.mongo_db = mongo_db
    application.state.mail_gridfs_bucket = (
        mail_gridfs_bucket
        if mail_gridfs_bucket is not None
        else (create_gridfs_bucket(mongo_db) if isinstance(mongo_db, Database) else None)
    )

    application.add_middleware(
        CORSMiddleware,
        allow_origins=list(runtime_settings.cors_allowed_origins),
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["*"],
    )

    application.include_router(auth_router)
    if mail_router is not None:
        application.include_router(mail_router)
    if ai_router is not None:
        application.include_router(ai_router)

    @application.get("/livez", tags=["health"])
    def livez() -> JSONResponse:
        return JSONResponse(status_code=status.HTTP_200_OK, content={"status": "ok"})

    @application.get("/healthz", tags=["health"])
    def healthz(request: Request) -> JSONResponse:
        pool = getattr(request.app.state, "db_pool", None)
        mongo_conn = getattr(request.app.state, "mongo_db", None)
        app_settings = getattr(request.app.state, "settings", runtime_settings)

        db_ok = check_db_health(pool)
        if mongo_conn is None:
            mail_store = (
                "unavailable"
                if (app_settings.gmail_sync_enabled or bool(app_settings.mongodb_url))
                else "disabled"
            )
        else:
            mail_store = "ok" if check_mongo_health(mongo_conn) else "unavailable"

        mongo_required = bool(app_settings.gmail_sync_enabled)
        healthy = db_ok and (not mongo_required or mail_store == "ok")
        if healthy:
            return JSONResponse(
                status_code=status.HTTP_200_OK,
                content={
                    "status": "ok",
                    "database": "ok",
                    "mail_store": mail_store,
                },
            )
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={
                "status": "degraded",
                "database": "ok" if db_ok else "unavailable",
                "mail_store": mail_store,
            },
        )

    return application


app = create_app()
