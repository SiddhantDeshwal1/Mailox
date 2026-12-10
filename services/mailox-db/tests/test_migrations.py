"""Unit tests for mailox-db schema migrations and owner seeding CLI."""

from __future__ import annotations

import hashlib
import shutil
import tempfile
import unittest
from pathlib import Path
from typing import Any

import main as mailox_db

MIGRATIONS_DIR = Path(__file__).resolve().parent.parent / "migrations"
VALID_ARGON2ID_HASH = "$argon2id$v=19$m=65536,t=3,p=4$c2FsdHlzYWx0$aGFzaGVkdmFsdWU"


def _strip_sql_comments_and_dollar_blocks(sql: str) -> str:
    """Strip `--` comments and `$$...$$` blocks for basic SQL syntax sanity checks."""
    out: list[str] = []
    i = 0
    n = len(sql)
    in_single_quote = False
    in_dollar_block = False

    while i < n:
        if not in_single_quote and not in_dollar_block and sql[i : i + 2] == "--":
            newline = sql.find("\n", i)
            if newline == -1:
                break
            i = newline + 1
            continue

        if not in_single_quote and sql[i : i + 2] == "$$":
            in_dollar_block = not in_dollar_block
            i += 2
            continue

        if not in_dollar_block and sql[i] == "'":
            if in_single_quote and i + 1 < n and sql[i + 1] == "'":
                i += 2
                continue
            in_single_quote = not in_single_quote
            i += 1
            continue

        if not in_single_quote and not in_dollar_block:
            out.append(sql[i])
        i += 1

    if in_single_quote:
        raise AssertionError("Unterminated single-quoted SQL string")
    if in_dollar_block:
        raise AssertionError("Unterminated $$ dollar-quoted block")
    return "".join(out)


class FakeCursor:
    """In-memory mock cursor recording executed SQL statements."""

    def __init__(self, conn: FakeConnection) -> None:
        self.conn = conn
        self._rows: list[tuple[Any, ...]] = []

    def __enter__(self) -> FakeCursor:
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        return None

    def execute(self, sql: str, params: tuple[Any, ...] | None = None) -> None:
        self.conn.executed.append((sql.strip(), params))
        self._rows = self.conn.handle_query(sql, params)

    def fetchall(self) -> list[tuple[Any, ...]]:
        return list(self._rows)

    def fetchone(self) -> tuple[Any, ...] | None:
        return self._rows[0] if self._rows else None


class FakeConnection:
    """Stateful mock psycopg connection for migration and seed-owner tests."""

    def __init__(self, fail_on_sql_substring: str | None = None) -> None:
        self.fail_on_sql_substring = fail_on_sql_substring
        self.executed: list[tuple[str, tuple[Any, ...] | None]] = []
        self.commits = 0
        self.rollbacks = 0
        self.closed = False
        self.locks_acquired: list[int] = []
        self.locks_released: list[int] = []
        self.schema_migrations: dict[str, str] = {}
        self.organizations: dict[str, str] = {}
        self.workspaces: dict[tuple[str, str], str] = {}
        self.users: dict[str, dict[str, Any]] = {}
        self.credentials: dict[str, str] = {}
        self.memberships: set[tuple[str, str, str]] = set()
        self._pending_migrations: dict[str, str] = {}

    def cursor(self) -> FakeCursor:
        return FakeCursor(self)

    def commit(self) -> None:
        self.commits += 1
        if self._pending_migrations:
            self.schema_migrations.update(self._pending_migrations)
            self._pending_migrations.clear()

    def rollback(self) -> None:
        self.rollbacks += 1
        self._pending_migrations.clear()

    def close(self) -> None:
        self.closed = True

    def handle_query(self, sql: str, params: tuple[Any, ...] | None) -> list[tuple[Any, ...]]:
        if self.fail_on_sql_substring and self.fail_on_sql_substring in sql:
            raise RuntimeError(f"Simulated SQL failure on: {self.fail_on_sql_substring}")

        normalized = " ".join(sql.split())

        if "SELECT pg_advisory_lock" in normalized:
            assert params is not None
            self.locks_acquired.append(int(params[0]))
            return [(None,)]

        if "SELECT pg_advisory_unlock" in normalized:
            assert params is not None
            self.locks_released.append(int(params[0]))
            return [(True,)]

        if normalized == "SELECT version, checksum FROM schema_migrations ORDER BY version ASC":
            return sorted(self.schema_migrations.items(), key=lambda item: item[0])

        if normalized.startswith("INSERT INTO schema_migrations (version, checksum)"):
            assert params is not None
            self._pending_migrations[str(params[0])] = str(params[1])
            return []

        if normalized.startswith("INSERT INTO organizations"):
            assert params is not None
            name, slug = params
            self.organizations.setdefault(str(slug), f"org-{slug}")
            return []

        if normalized.startswith("SELECT id FROM organizations WHERE slug ="):
            assert params is not None
            slug = str(params[0])
            return [(self.organizations[slug],)] if slug in self.organizations else []

        if normalized.startswith("INSERT INTO workspaces"):
            assert params is not None
            org_id, _name, slug = params
            key = (str(org_id), str(slug))
            self.workspaces.setdefault(key, f"ws-{slug}")
            return []

        if normalized.startswith("SELECT id FROM workspaces WHERE org_id ="):
            assert params is not None
            key = (str(params[0]), str(params[1]))
            return [(self.workspaces[key],)] if key in self.workspaces else []

        if normalized.startswith("SELECT id FROM users WHERE LOWER(email) = LOWER"):
            assert params is not None
            target = str(params[0]).lower()
            user = self.users.get(target)
            return [(user["id"],)] if user else []

        if normalized.startswith(
            "INSERT INTO users (email, display_name, is_active, email_verified_at)"
        ):
            assert params is not None
            email, display_name = str(params[0]), str(params[1])
            user_id = f"user-{len(self.users) + 1}"
            self.users[email.lower()] = {
                "id": user_id,
                "email": email,
                "display_name": display_name,
                "email_verified_at": "NOW()",
            }
            return [(user_id,)]

        if normalized.startswith("INSERT INTO user_credentials"):
            assert params is not None
            user_id, password_hash = str(params[0]), str(params[1])
            self.credentials[user_id] = password_hash
            return []

        if normalized.startswith("INSERT INTO workspace_members"):
            assert params is not None
            self.memberships.add((str(params[0]), str(params[1]), str(params[2])))
            return []

        return []


class MigrationFilesTests(unittest.TestCase):
    """Verify migration files exist, are ordered lexically, and match schema contracts."""

    def test_discover_migrations_lexical_order(self) -> None:
        migrations = mailox_db.discover_migrations(MIGRATIONS_DIR)
        self.assertEqual(
            [m.version for m in migrations],
            [
                "0001_initial_auth_schema.sql",
                "0002_signup_otp_oauth_outbox.sql",
                "0003_outbox_leases_reconciliation.sql",
                "0004_login_otp_challenges.sql",
                "0005_oauth_state_mailbox_connect.sql",
            ],
        )
        for migration in migrations:
            expected_sha = hashlib.sha256(migration.path.read_bytes()).hexdigest()
            self.assertEqual(migration.checksum, expected_sha)

    def test_sql_syntax_sanity_and_balanced_parentheses(self) -> None:
        for migration in mailox_db.discover_migrations(MIGRATIONS_DIR):
            stripped = _strip_sql_comments_and_dollar_blocks(migration.sql)
            self.assertEqual(
                stripped.count("("),
                stripped.count(")"),
                f"Unbalanced parentheses in {migration.version}",
            )
            self.assertTrue(
                migration.sql.strip().endswith(";"),
                f"{migration.version} should end with a semicolon",
            )

    def test_schema_contract_contents(self) -> None:
        sql_by_name = {m.version: m.sql for m in mailox_db.discover_migrations(MIGRATIONS_DIR)}

        m1 = sql_by_name["0001_initial_auth_schema.sql"]
        for required in (
            "CREATE EXTENSION IF NOT EXISTS pgcrypto;",
            "organizations",
            "workspaces",
            "users",
            "workspace_members",
            "user_credentials",
            "refresh_sessions",
            "refresh_sessions_family_id_idx",
            "refresh_sessions_user_id_revoked_at_idx",
        ):
            self.assertIn(required, m1)

        m2 = sql_by_name["0002_signup_otp_oauth_outbox.sql"]
        for required in (
            "ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ NULL",
            "users_email_lower_uidx",
            "signup_challenges",
            "WHERE consumed_at IS NULL AND invalidated_at IS NULL",
            "max_attempts INTEGER NOT NULL DEFAULT 5",
            "oauth_identities",
            "UNIQUE (provider, provider_subject)",
            "UNIQUE (user_id, provider)",
            "oauth_states",
            "intent IN ('authenticate', 'link')",
            "auth_exchange_codes",
            "email_outbox",
        ):
            self.assertIn(required, m2)

        m3 = sql_by_name["0003_outbox_leases_reconciliation.sql"]
        for required in (
            "claim_owner",
            "claimed_at",
            "lease_expires_at",
            "accepted_at",
            "delivered_at",
            "last_provider_status",
            "reconcile_attempts",
            "'pending'",
            "'sending'",
            "'accepted'",
            "'delivered'",
            "'failed'",
            "'needs_reconciliation'",
            "'dead_letter'",
            "(status, next_attempt_at)",
            "(status, lease_expires_at)",
        ):
            self.assertIn(required, m3)

        m4 = sql_by_name["0004_login_otp_challenges.sql"]
        for required in (
            "ADD COLUMN IF NOT EXISTS welcome_sent_at TIMESTAMPTZ NULL",
            "login_challenges",
            "auth_method IN ('password', 'google', 'github')",
            "challenge_token_hash TEXT UNIQUE NOT NULL",
            "login_challenges_active_user_uidx",
            "WHERE consumed_at IS NULL AND invalidated_at IS NULL",
        ):
            self.assertIn(required, m4)

        m5 = sql_by_name["0005_oauth_state_mailbox_connect.sql"]
        for required in (
            "ADD COLUMN IF NOT EXISTS mailbox_account_id UUID NULL",
            "DROP CONSTRAINT IF EXISTS oauth_states_intent_check",
            "DROP CONSTRAINT IF EXISTS oauth_states_intent_user_check",
            "pg_constraint",
            "intent IN ('authenticate', 'link', 'connect_mailbox')",
            "(intent IN ('link', 'connect_mailbox') AND user_id IS NOT NULL)",
            "(intent = 'authenticate' AND user_id IS NULL)",
        ):
            self.assertIn(required, m5)


class MigrationRunnerTests(unittest.TestCase):
    """Test migrate advisory locking, ordering, idempotency, and tamper detection."""

    def test_apply_migrations_fresh_and_idempotent(self) -> None:
        conn = FakeConnection()
        applied_first = mailox_db.apply_migrations(conn, MIGRATIONS_DIR)

        self.assertEqual(
            applied_first,
            [
                "0001_initial_auth_schema.sql",
                "0002_signup_otp_oauth_outbox.sql",
                "0003_outbox_leases_reconciliation.sql",
                "0004_login_otp_challenges.sql",
                "0005_oauth_state_mailbox_connect.sql",
            ],
        )
        self.assertEqual(conn.locks_acquired, [742910482])
        self.assertEqual(conn.locks_released, [742910482])
        self.assertEqual(len(conn.schema_migrations), 5)

        # Second run should skip all migrations cleanly.
        applied_second = mailox_db.apply_migrations(conn, MIGRATIONS_DIR)
        self.assertEqual(applied_second, [])
        self.assertEqual(conn.locks_acquired, [742910482, 742910482])
        self.assertEqual(conn.locks_released, [742910482, 742910482])

    def test_tampered_migration_raises_runtime_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_migrations = Path(tmpdir) / "migrations"
            shutil.copytree(MIGRATIONS_DIR, tmp_migrations)

            conn = FakeConnection()
            mailox_db.apply_migrations(conn, tmp_migrations)

            # Tamper with an already-applied migration.
            target = tmp_migrations / "0001_initial_auth_schema.sql"
            target.write_text(
                target.read_text(encoding="utf-8") + "\n-- tampered\n", encoding="utf-8"
            )

            with self.assertRaises(RuntimeError) as ctx:
                mailox_db.apply_migrations(conn, tmp_migrations)

            self.assertIn("Checksum mismatch", str(ctx.exception))
            self.assertEqual(conn.locks_released, [742910482, 742910482])

    def test_migration_failure_rolls_back_and_releases_lock(self) -> None:
        conn = FakeConnection(fail_on_sql_substring="CREATE TABLE IF NOT EXISTS signup_challenges")

        with self.assertRaises(RuntimeError):
            mailox_db.apply_migrations(conn, MIGRATIONS_DIR)

        # 0001 committed, 0002 rolled back and did not record in schema_migrations.
        self.assertEqual(list(conn.schema_migrations.keys()), ["0001_initial_auth_schema.sql"])
        self.assertGreaterEqual(conn.rollbacks, 1)
        self.assertEqual(conn.locks_released, [742910482])

    def test_connect_with_retries(self) -> None:
        attempts = {"count": 0}
        sleeps: list[float] = []
        fake_conn = FakeConnection()

        def flaky_connect(_dsn: str) -> FakeConnection:
            attempts["count"] += 1
            if attempts["count"] < 3:
                raise ConnectionError("db starting up")
            return fake_conn

        result = mailox_db.connect_with_retries(
            dsn="postgresql://user:pass@db:5432/mailox",
            retries=3,
            delay_seconds=0.5,
            connect_fn=flaky_connect,
            sleep_fn=sleeps.append,
        )
        self.assertIs(result, fake_conn)
        self.assertEqual(attempts["count"], 3)
        self.assertEqual(sleeps, [0.5, 0.5])

        with self.assertRaises(ConnectionError):
            mailox_db.connect_with_retries(
                dsn="postgresql://user:pass@db:5432/mailox",
                retries=1,
                delay_seconds=0.1,
                connect_fn=lambda _dsn: (_ for _ in ()).throw(ConnectionError("down")),
                sleep_fn=sleeps.append,
            )


class SeedOwnerTests(unittest.TestCase):
    """Test strict Argon2id validation and idempotent seed-owner behavior."""

    def test_rejects_invalid_owner_password_hashes(self) -> None:
        bad_hashes = [
            None,
            "",
            "plaintext-password",
            "$2b$12$abcdefghijklmnopqrstuvwxyz012345",
            "$argon2i$v=19$m=65536,t=3,p=4$c2FsdA$aGFzaA",
            " $argon2id$v=19$m=65536,t=3,p=4$c2FsdA$aGFzaA",
            "$argon2id$v=19$m=65536,t=3,p=4$c2FsdA$aGFzaA ",
            "$argon2id$v=19$m=65536,t=3,p=4$c2FsdA$aGFz aA",
            "$argon2id$",
        ]
        for bad_hash in bad_hashes:
            with self.subTest(bad_hash=bad_hash), self.assertRaises(ValueError):
                mailox_db.validate_owner_inputs("owner@mailox.me", bad_hash)

    def test_cli_seed_owner_fails_before_connecting_on_bad_hash(self) -> None:
        called = {"connected": False}

        def fail_if_connected(_dsn: str) -> FakeConnection:
            called["connected"] = True
            return FakeConnection()

        with self.assertRaises(ValueError):
            mailox_db.main(
                argv=["seed-owner"],
                env={
                    "DATABASE_URL": "postgresql://mailox:secret@db:5432/mailox",
                    "OWNER_EMAIL": "owner@mailox.me",
                    "OWNER_PASSWORD_HASH": "not-an-argon2id-hash",
                },
                connect_fn=fail_if_connected,
            )
        self.assertFalse(called["connected"])

    def test_seed_owner_creates_and_is_idempotent_on_existing_user(self) -> None:
        conn = FakeConnection()
        first = mailox_db.seed_owner(
            conn=conn,
            email="Owner@Mailox.me",
            password_hash=VALID_ARGON2ID_HASH,
            display_name="Siddhant",
        )
        self.assertTrue(first["created"])
        self.assertIn("mailox", conn.organizations)
        self.assertIn((first["org_id"], "personal"), conn.workspaces)
        self.assertEqual(conn.credentials[first["user_id"]], VALID_ARGON2ID_HASH)
        self.assertIn((first["workspace_id"], first["user_id"], "owner"), conn.memberships)

        # Second run with same email (different casing) and different hash must NOT
        # overwrite existing user_credentials.
        second_hash = "$argon2id$v=19$m=65536,t=3,p=4$bmV3c2FsdA$bmV3aGFzaA"
        conn.executed.clear()
        second = mailox_db.seed_owner(
            conn=conn,
            email="owner@mailox.me",
            password_hash=second_hash,
        )
        self.assertFalse(second["created"])
        self.assertEqual(second["user_id"], first["user_id"])
        self.assertEqual(conn.credentials[first["user_id"]], VALID_ARGON2ID_HASH)
        self.assertFalse(
            any("user_credentials" in sql for sql, _params in conn.executed),
            "Existing user_credentials must never be modified by seed-owner",
        )


if __name__ == "__main__":
    unittest.main()
