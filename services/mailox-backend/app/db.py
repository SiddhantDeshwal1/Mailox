"""PostgreSQL connection pool management and health helpers."""

from __future__ import annotations

import logging
from collections.abc import Iterator
from typing import Any

from fastapi import HTTPException, Request, status
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

logger = logging.getLogger(__name__)


def create_pool(
    database_url: str,
    *,
    min_size: int = 0,
    max_size: int = 10,
    max_idle: float = 60.0,
) -> ConnectionPool[Any]:
    """Create and open a synchronous psycopg3 connection pool returning dict rows."""
    if not database_url:
        raise RuntimeError("DATABASE_URL must be configured before opening the database pool")
    pool: ConnectionPool[Any] = ConnectionPool(
        conninfo=database_url,
        min_size=min_size,
        max_size=max_size,
        max_idle=max_idle,
        kwargs={"row_factory": dict_row},
        open=True,
    )
    return pool


def close_pool(pool: ConnectionPool[Any] | None) -> None:
    """Safely close a connection pool if initialized."""
    if pool is None:
        return
    try:
        pool.close()
    except Exception:
        logger.exception("Error while closing database connection pool")


def check_db_health(pool: ConnectionPool[Any] | None) -> bool:
    """Execute a lightweight SELECT 1 probe against PostgreSQL."""
    if pool is None:
        return False
    try:
        with pool.connection(timeout=3.0) as conn, conn.cursor() as cur:
            cur.execute("SELECT 1 AS ok")
            row = cur.fetchone()
            return bool(row and row.get("ok") == 1)
    except Exception:
        logger.warning("Database health check failed", exc_info=True)
        return False


def get_db_conn(request: Request) -> Iterator[Any]:
    """FastAPI dependency yielding a pooled PostgreSQL connection."""
    pool: ConnectionPool[Any] | None = getattr(request.app.state, "db_pool", None)
    if pool is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": "DB_UNAVAILABLE", "message": "Database pool is not initialized"},
        )
    with pool.connection() as conn:
        yield conn
