"""Mailox PostgreSQL schema migration and owner seeding CLI."""

from __future__ import annotations

import argparse
import hashlib
import logging
import os
import sys
import time
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import quote

from mongo_indexes import (
    connect_mongo_with_retries,
    ensure_mongo_indexes,
    get_mongodb_config,
)

ADVISORY_LOCK_ID = 742910482
DEFAULT_MIGRATIONS_DIR = Path(__file__).resolve().parent / "migrations"
DEFAULT_MIGRATE_RETRIES = 10
DEFAULT_MIGRATE_RETRY_DELAY_SECONDS = 2.0
DEFAULT_OWNER_DISPLAY_NAME = "Mailox Owner"
ARGON2ID_PREFIX = "$argon2id$"

SCHEMA_MIGRATIONS_DDL = """
CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    checksum TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
""".strip()

logger = logging.getLogger("mailox-db")


@dataclass(frozen=True)
class MigrationFile:
    """Represents a single SQL migration script on disk."""

    version: str
    path: Path
    sql: str
    checksum: str


def compute_sha256(content: bytes) -> str:
    """Return the lowercase hex SHA-256 digest of raw bytes."""
    return hashlib.sha256(content).hexdigest()


def discover_migrations(migrations_dir: Path) -> list[MigrationFile]:
    """Load and lexically sort all `.sql` migration files in `migrations_dir`."""
    if not migrations_dir.is_dir():
        raise FileNotFoundError(f"Migrations directory does not exist: {migrations_dir}")

    sql_paths = sorted(
        (p for p in migrations_dir.iterdir() if p.is_file() and p.suffix == ".sql"),
        key=lambda p: p.name,
    )
    migrations: list[MigrationFile] = []
    for path in sql_paths:
        raw_bytes = path.read_bytes()
        migrations.append(
            MigrationFile(
                version=path.name,
                path=path,
                sql=raw_bytes.decode("utf-8"),
                checksum=compute_sha256(raw_bytes),
            )
        )
    return migrations


def get_database_url(env: Mapping[str, str] | None = None) -> str:
    """Resolve PostgreSQL connection string from environment variables."""
    source = os.environ if env is None else env
    database_url = (source.get("DATABASE_URL") or "").strip()
    if database_url:
        return database_url

    host = (source.get("PGHOST") or source.get("POSTGRES_HOST") or "").strip()
    if host:
        port = (source.get("PGPORT") or source.get("POSTGRES_PORT") or "5432").strip()
        user = (source.get("PGUSER") or source.get("POSTGRES_USER") or "postgres").strip()
        password = source.get("PGPASSWORD") or source.get("POSTGRES_PASSWORD") or ""
        dbname = (source.get("PGDATABASE") or source.get("POSTGRES_DB") or "mailox").strip()
        auth = quote(user, safe="")
        if password:
            auth = f"{auth}:{quote(password, safe='')}"
        return f"postgresql://{auth}@{host}:{port}/{quote(dbname, safe='')}"

    raise ValueError("DATABASE_URL environment variable is required")


def parse_retry_config(env: Mapping[str, str] | None = None) -> tuple[int, float]:
    """Parse and validate migration connection retry settings from env."""
    source = os.environ if env is None else env
    raw_retries = source.get("DB_MIGRATE_RETRIES", str(DEFAULT_MIGRATE_RETRIES)).strip()
    raw_delay = source.get(
        "DB_MIGRATE_RETRY_DELAY_SECONDS", str(DEFAULT_MIGRATE_RETRY_DELAY_SECONDS)
    ).strip()

    try:
        retries = int(raw_retries)
    except ValueError as exc:
        raise ValueError(f"DB_MIGRATE_RETRIES must be an integer, got {raw_retries!r}") from exc

    try:
        delay_seconds = float(raw_delay)
    except ValueError as exc:
        raise ValueError(
            f"DB_MIGRATE_RETRY_DELAY_SECONDS must be a number, got {raw_delay!r}"
        ) from exc

    if retries < 0:
        raise ValueError("DB_MIGRATE_RETRIES must be >= 0")
    if delay_seconds < 0:
        raise ValueError("DB_MIGRATE_RETRY_DELAY_SECONDS must be >= 0")

    return retries, delay_seconds


def _default_connect(dsn: str) -> Any:
    import psycopg

    return psycopg.connect(dsn, autocommit=False)


def connect_with_retries(
    dsn: str,
    retries: int = DEFAULT_MIGRATE_RETRIES,
    delay_seconds: float = DEFAULT_MIGRATE_RETRY_DELAY_SECONDS,
    connect_fn: Callable[[str], Any] | None = None,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> Any:
    """Connect to PostgreSQL with bounded retries for container startup ordering."""
    if retries < 0:
        raise ValueError("retries must be >= 0")
    if delay_seconds < 0:
        raise ValueError("delay_seconds must be >= 0")

    connector = _default_connect if connect_fn is None else connect_fn
    max_attempts = retries + 1
    last_error: Exception | None = None

    for attempt in range(1, max_attempts + 1):
        try:
            return connector(dsn)
        except Exception as exc:
            last_error = exc
            if attempt >= max_attempts:
                break
            logger.warning(
                "Database connection attempt %d/%d failed (%s); retrying in %.1fs",
                attempt,
                max_attempts,
                type(exc).__name__,
                delay_seconds,
            )
            if delay_seconds > 0:
                sleep_fn(delay_seconds)

    assert last_error is not None
    raise last_error


@contextmanager
def advisory_lock(conn: Any, lock_id: int = ADVISORY_LOCK_ID) -> Iterator[None]:
    """Acquire and release a PostgreSQL session-level advisory lock."""
    with conn.cursor() as cur:
        cur.execute("SELECT pg_advisory_lock(%s)", (lock_id,))
    conn.commit()
    try:
        yield
    finally:
        with suppress(Exception):
            conn.rollback()
        try:
            with conn.cursor() as cur:
                cur.execute("SELECT pg_advisory_unlock(%s)", (lock_id,))
            conn.commit()
        except Exception as exc:
            logger.warning("Failed to release advisory lock %d: %s", lock_id, exc)


def apply_migrations(
    conn: Any,
    migrations_dir: Path = DEFAULT_MIGRATIONS_DIR,
) -> list[str]:
    """Apply pending SQL migrations and verify checksums of applied migrations."""
    migrations = discover_migrations(migrations_dir)
    applied_now: list[str] = []

    with advisory_lock(conn, ADVISORY_LOCK_ID):
        with conn.cursor() as cur:
            cur.execute(SCHEMA_MIGRATIONS_DDL)
        conn.commit()

        with conn.cursor() as cur:
            cur.execute("SELECT version, checksum FROM schema_migrations ORDER BY version ASC")
            applied = {row[0]: row[1] for row in cur.fetchall()}

        for migration in migrations:
            existing_checksum = applied.get(migration.version)
            if existing_checksum is not None:
                if existing_checksum != migration.checksum:
                    raise RuntimeError(
                        f"Checksum mismatch for applied migration '{migration.version}': "
                        f"database has {existing_checksum}, disk has {migration.checksum}"
                    )
                logger.info("Skipping already-applied migration %s", migration.version)
                continue

            logger.info("Applying migration %s", migration.version)
            try:
                with conn.cursor() as cur:
                    cur.execute(migration.sql)
                    cur.execute(
                        "INSERT INTO schema_migrations (version, checksum) VALUES (%s, %s)",
                        (migration.version, migration.checksum),
                    )
                conn.commit()
                applied_now.append(migration.version)
            except Exception:
                conn.rollback()
                raise

    return applied_now


def validate_owner_inputs(
    email: str | None,
    password_hash: str | None,
    display_name: str | None = None,
) -> tuple[str, str, str]:
    """Validate owner seed inputs, enforcing strict `$argon2id$` hash format."""
    if not email or any(ch.isspace() for ch in email):
        raise ValueError("OWNER_EMAIL must be a non-empty email address without whitespace")

    local, sep, domain = email.partition("@")
    if not sep or not local or not domain:
        raise ValueError("OWNER_EMAIL must be a valid email address")

    if not password_hash:
        raise ValueError("OWNER_PASSWORD_HASH is required")
    if any(ch.isspace() for ch in password_hash):
        raise ValueError("OWNER_PASSWORD_HASH must not contain whitespace")
    if not password_hash.startswith(ARGON2ID_PREFIX):
        raise ValueError("OWNER_PASSWORD_HASH must start strictly with '$argon2id$'")
    if len(password_hash) <= len(ARGON2ID_PREFIX):
        raise ValueError("OWNER_PASSWORD_HASH must include hash parameters and digest")

    resolved_display_name = (display_name or "").strip() or DEFAULT_OWNER_DISPLAY_NAME
    return email, password_hash, resolved_display_name


def seed_owner(
    conn: Any,
    email: str,
    password_hash: str,
    display_name: str = DEFAULT_OWNER_DISPLAY_NAME,
) -> dict[str, Any]:
    """Idempotently seed the Mailox organization, Personal workspace, and owner account."""
    valid_email, valid_hash, valid_display_name = validate_owner_inputs(
        email=email,
        password_hash=password_hash,
        display_name=display_name,
    )

    with advisory_lock(conn, ADVISORY_LOCK_ID):
        try:
            with conn.cursor() as cur:
                cur.execute(
                    "INSERT INTO organizations (name, slug) VALUES (%s, %s) "
                    "ON CONFLICT (slug) DO NOTHING",
                    ("Mailox", "mailox"),
                )
                cur.execute("SELECT id FROM organizations WHERE slug = %s", ("mailox",))
                org_row = cur.fetchone()
                if org_row is None:
                    raise RuntimeError("Failed to create or load 'mailox' organization")
                org_id = org_row[0]

                cur.execute(
                    "INSERT INTO workspaces (org_id, name, slug) VALUES (%s, %s, %s) "
                    "ON CONFLICT (org_id, slug) DO NOTHING",
                    (org_id, "Personal", "personal"),
                )
                cur.execute(
                    "SELECT id FROM workspaces WHERE org_id = %s AND slug = %s",
                    (org_id, "personal"),
                )
                workspace_row = cur.fetchone()
                if workspace_row is None:
                    raise RuntimeError("Failed to create or load 'personal' workspace")
                workspace_id = workspace_row[0]

                cur.execute("SELECT id FROM users WHERE LOWER(email) = LOWER(%s)", (valid_email,))
                existing_user = cur.fetchone()

                if existing_user is not None:
                    user_id = existing_user[0]
                    cur.execute(
                        "INSERT INTO workspace_members (workspace_id, user_id, role) "
                        "VALUES (%s, %s, %s) ON CONFLICT (workspace_id, user_id) DO NOTHING",
                        (workspace_id, user_id, "owner"),
                    )
                    conn.commit()
                    logger.info(
                        "Owner already exists (user_id=%s); existing credentials untouched",
                        user_id,
                    )
                    return {
                        "created": False,
                        "org_id": str(org_id),
                        "workspace_id": str(workspace_id),
                        "user_id": str(user_id),
                    }

                cur.execute(
                    "INSERT INTO users (email, display_name, is_active, email_verified_at) "
                    "VALUES (%s, %s, TRUE, NOW()) RETURNING id",
                    (valid_email, valid_display_name),
                )
                created_user_row = cur.fetchone()
                if created_user_row is None:
                    raise RuntimeError("Failed to create owner user")
                user_id = created_user_row[0]

                cur.execute(
                    "INSERT INTO user_credentials (user_id, password_hash) VALUES (%s, %s)",
                    (user_id, valid_hash),
                )
                cur.execute(
                    "INSERT INTO workspace_members (workspace_id, user_id, role) "
                    "VALUES (%s, %s, %s) ON CONFLICT (workspace_id, user_id) DO NOTHING",
                    (workspace_id, user_id, "owner"),
                )

            conn.commit()
            logger.info("Seeded Mailox owner user (user_id=%s)", user_id)
            return {
                "created": True,
                "org_id": str(org_id),
                "workspace_id": str(workspace_id),
                "user_id": str(user_id),
            }
        except Exception:
            conn.rollback()
            raise


def apply_mongo_indexes_from_env(
    env: Mapping[str, str],
    retries: int,
    delay_seconds: float,
    mongo_client_fn: Callable[[str], Any] | None = None,
) -> dict[str, list[str]]:
    """Connect to external MongoDB and idempotently ensure all mail indexes."""
    mongo_uri, mongo_db = get_mongodb_config(env)
    client = connect_mongo_with_retries(
        uri=mongo_uri,
        retries=retries,
        delay_seconds=delay_seconds,
        client_fn=mongo_client_fn,
    )
    try:
        return ensure_mongo_indexes(client[mongo_db])
    finally:
        with suppress(Exception):
            client.close()


def build_parser() -> argparse.ArgumentParser:
    """Create the CLI argument parser."""
    parser = argparse.ArgumentParser(
        prog="mailox-db",
        description="Mailox PostgreSQL schema migration, MongoDB index, and owner seeding CLI.",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    migrate_parser = subparsers.add_parser(
        "migrate",
        help="Apply pending SQL schema migrations in lexical order.",
    )
    migrate_parser.add_argument(
        "--migrations-dir",
        type=Path,
        default=Path(os.environ.get("MIGRATIONS_DIR", str(DEFAULT_MIGRATIONS_DIR))),
        help="Directory containing ordered .sql migration files.",
    )
    migrate_parser.add_argument(
        "--with-mongo",
        action="store_true",
        default=False,
        help="Also ensure external MongoDB mail indexes after PostgreSQL migrations.",
    )

    subparsers.add_parser(
        "migrate-mongo",
        help="Idempotently ensure external MongoDB mail indexes exist.",
    )

    subparsers.add_parser(
        "seed-owner",
        help="Seed the initial Mailox organization, Personal workspace, and owner user.",
    )
    return parser


def main(
    argv: Sequence[str] | None = None,
    env: Mapping[str, str] | None = None,
    connect_fn: Callable[[str], Any] | None = None,
    mongo_client_fn: Callable[[str], Any] | None = None,
) -> int:
    """CLI entrypoint."""
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    parser = build_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)
    source_env = os.environ if env is None else env
    retries, delay_seconds = parse_retry_config(source_env)

    if args.command == "migrate-mongo":
        apply_mongo_indexes_from_env(
            env=source_env,
            retries=retries,
            delay_seconds=delay_seconds,
            mongo_client_fn=mongo_client_fn,
        )
        return 0

    if args.command == "seed-owner":
        # Validate owner inputs before opening a database connection so invalid
        # credentials fail loudly and immediately.
        validate_owner_inputs(
            email=source_env.get("OWNER_EMAIL"),
            password_hash=source_env.get("OWNER_PASSWORD_HASH"),
            display_name=source_env.get("OWNER_DISPLAY_NAME"),
        )
    elif args.command == "migrate" and args.with_mongo:
        get_mongodb_config(source_env)

    dsn = get_database_url(source_env)
    conn = connect_with_retries(
        dsn=dsn,
        retries=retries,
        delay_seconds=delay_seconds,
        connect_fn=connect_fn,
    )
    try:
        if args.command == "migrate":
            applied = apply_migrations(conn, migrations_dir=args.migrations_dir)
            logger.info("Migrations complete (%d newly applied)", len(applied))
            if args.with_mongo:
                apply_mongo_indexes_from_env(
                    env=source_env,
                    retries=retries,
                    delay_seconds=delay_seconds,
                    mongo_client_fn=mongo_client_fn,
                )
            return 0

        if args.command == "seed-owner":
            seed_owner(
                conn=conn,
                email=source_env["OWNER_EMAIL"],
                password_hash=source_env["OWNER_PASSWORD_HASH"],
                display_name=source_env.get("OWNER_DISPLAY_NAME", DEFAULT_OWNER_DISPLAY_NAME),
            )
            return 0

        parser.error(f"Unknown command: {args.command}")
        return 2
    finally:
        with suppress(Exception):
            conn.close()


if __name__ == "__main__":
    sys.exit(main())
