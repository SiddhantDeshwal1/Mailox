"""PostgreSQL repository functions for authentication, tenancy, OAuth, and email outbox."""

from __future__ import annotations

import re
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from app.security import (
    hash_login_otp,
    verify_signup_otp,
)
from app.security import (
    verify_login_otp as _verify_login_otp,
)


class AuthRepositoryError(Exception):
    """Base domain error raised by repository operations."""

    def __init__(self, code: str, message: str, *, retry_after: int | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.retry_after = retry_after


class WorkspaceForbiddenError(AuthRepositoryError):
    """Raised when an authenticated user lacks access to the requested workspace/org."""


class RateLimitError(AuthRepositoryError):
    """Raised when OTP cooldown or daily rate limits are exceeded."""


class OtpInvalidOrExpiredError(AuthRepositoryError):
    """Raised when no active, unexpired OTP challenge matches."""


class OtpInvalidError(AuthRepositoryError):
    """Raised when the submitted OTP code does not match."""


class OtpMaxAttemptsError(AuthRepositoryError):
    """Raised when the OTP verification attempt threshold is exhausted."""


class PasswordRequiredError(AuthRepositoryError):
    """Raised when neither signup/start nor signup/verify supplied a password."""


class EmailAlreadyRegisteredError(AuthRepositoryError):
    """Raised when attempting to verify signup for an already registered email."""


class OAuthIdentityCollisionError(AuthRepositoryError):
    """Raised when an OAuth identity or provider is already linked inconsistently."""


class IdentityNotFoundError(AuthRepositoryError):
    """Raised when attempting to unlink a provider not attached to the user."""


class LastSignInMethodError(AuthRepositoryError):
    """Raised when unlinking would leave the user with zero authentication methods."""


def _slugify(value: str, suffix: str) -> str:
    cleaned = re.sub(r"[^a-z0-9]+", "-", value.strip().lower()).strip("-")
    base = cleaned[:40] if cleaned else "workspace"
    return f"{base}-{suffix}"


def _resolve_membership(
    conn: Any,
    user_id: str,
    *,
    workspace_id: str | None = None,
    org_id: str | None = None,
) -> dict[str, Any]:
    """Resolve the active workspace, organization, and role for a user."""
    clauses = ["wm.user_id = %s"]
    params: list[Any] = [user_id]

    if workspace_id:
        clauses.append("w.id = %s")
        params.append(workspace_id)
    if org_id:
        clauses.append("o.id = %s")
        params.append(org_id)

    where_sql = " AND ".join(clauses)
    with conn.cursor() as cur:
        cur.execute(
            f"""
            SELECT
                o.id::text AS org_id,
                o.name AS org_name,
                o.slug AS org_slug,
                w.id::text AS workspace_id,
                w.name AS workspace_name,
                w.slug AS workspace_slug,
                wm.role AS role,
                wm.is_primary AS is_primary
            FROM workspace_members wm
            JOIN workspaces w ON w.id = wm.workspace_id
            JOIN organizations o ON o.id = w.org_id
            WHERE {where_sql}
            ORDER BY wm.is_primary DESC, w.is_default DESC, wm.created_at ASC
            LIMIT 1
            """,
            params,
        )
        membership = cur.fetchone()

    if membership is None:
        raise WorkspaceForbiddenError(
            "WORKSPACE_FORBIDDEN",
            "User does not have access to the requested workspace or organization",
        )
    return dict(membership)


def get_user_with_workspace_by_id(
    conn: Any,
    user_id: str,
    *,
    workspace_id: str | None = None,
    org_id: str | None = None,
) -> dict[str, Any] | None:
    """Load user profile and resolved workspace/org membership by user ID."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT
                id::text AS user_id,
                email,
                display_name,
                is_active,
                email_verified_at,
                created_at
            FROM users
            WHERE id = %s
            """,
            (user_id,),
        )
        user = cur.fetchone()

    if user is None:
        return None

    membership = _resolve_membership(
        conn,
        user["user_id"],
        workspace_id=workspace_id,
        org_id=org_id,
    )
    return {**dict(user), **membership}


def get_user_with_credentials_by_email(
    conn: Any,
    email: str,
    *,
    workspace_id: str | None = None,
    org_id: str | None = None,
) -> dict[str, Any] | None:
    """Load user, password credential state, and resolved workspace/org by email."""
    email_lower = email.strip().lower()
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT
                u.id::text AS user_id,
                u.email,
                u.display_name,
                u.is_active,
                u.email_verified_at,
                u.created_at,
                uc.password_hash,
                COALESCE(uc.failed_attempts, 0) AS failed_attempts,
                uc.locked_until
            FROM users u
            LEFT JOIN user_credentials uc ON uc.user_id = u.id
            WHERE LOWER(u.email) = %s
            """,
            (email_lower,),
        )
        user = cur.fetchone()

    if user is None:
        return None

    membership = _resolve_membership(
        conn,
        user["user_id"],
        workspace_id=workspace_id,
        org_id=org_id,
    )
    return {**dict(user), **membership}


def record_failed_login(
    conn: Any,
    user_id: str,
    *,
    max_attempts: int = 5,
    lockout_minutes: int = 15,
) -> dict[str, Any]:
    """Increment failed login counter and apply temporary lockout at threshold."""
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            """
                UPDATE user_credentials
                SET
                    failed_attempts = CASE
                        WHEN locked_until IS NOT NULL AND locked_until <= NOW() THEN 1
                        ELSE failed_attempts + 1
                    END,
                    locked_until = CASE
                        WHEN (
                            CASE
                                WHEN locked_until IS NOT NULL AND locked_until <= NOW() THEN 1
                                ELSE failed_attempts + 1
                            END
                        ) >= %s
                        THEN NOW() + make_interval(mins => %s)
                        ELSE NULL
                    END,
                    updated_at = NOW()
                WHERE user_id = %s
                RETURNING failed_attempts, locked_until
                """,
            (max_attempts, lockout_minutes, user_id),
        )
        row = cur.fetchone()
    return dict(row) if row else {"failed_attempts": 0, "locked_until": None}


def reset_login_failures(conn: Any, user_id: str) -> None:
    """Clear failed login counters and any expired lockout state on successful login."""
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            """
                UPDATE user_credentials
                SET failed_attempts = 0,
                    locked_until = NULL,
                    updated_at = NOW()
                WHERE user_id = %s
                  AND (failed_attempts <> 0 OR locked_until IS NOT NULL)
                """,
            (user_id,),
        )


def upgrade_password_hash(conn: Any, user_id: str, new_hash: str) -> None:
    """Update a user's stored Argon2id password hash after parameter upgrade."""
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            """
                UPDATE user_credentials
                SET password_hash = %s,
                    password_updated_at = NOW(),
                    updated_at = NOW()
                WHERE user_id = %s
                """,
            (new_hash, user_id),
        )


def create_refresh_token(
    conn: Any,
    *,
    user_id: str,
    org_id: str,
    workspace_id: str,
    token_hash: str,
    expires_at: datetime,
    family_id: str | None = None,
    user_agent: str | None = None,
    ip_address: str | None = None,
) -> dict[str, Any]:
    """Persist a new refresh token inside a new or existing token family."""
    token_id = str(uuid.uuid4())
    effective_family_id = family_id or str(uuid.uuid4())
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            """
                INSERT INTO refresh_sessions (
                    id, family_id, user_id, org_id, workspace_id,
                    token_hash, expires_at, user_agent, ip_address
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING id::text, family_id::text, user_id::text,
                          org_id::text, workspace_id::text, expires_at
                """,
            (
                token_id,
                effective_family_id,
                user_id,
                org_id,
                workspace_id,
                token_hash,
                expires_at,
                user_agent,
                ip_address,
            ),
        )
        row = cur.fetchone()
    return dict(row)


def get_refresh_token_by_hash(conn: Any, token_hash: str) -> dict[str, Any] | None:
    """Look up a refresh token record by its SHA-256 hex digest."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT
                id::text,
                family_id::text,
                user_id::text,
                org_id::text,
                workspace_id::text,
                token_hash,
                expires_at,
                revoked_at,
                replaced_by_id::text,
                revoked_reason
            FROM refresh_sessions
            WHERE token_hash = %s
            """,
            (token_hash,),
        )
        row = cur.fetchone()
    return dict(row) if row else None


def revoke_refresh_family(conn: Any, family_id: str, *, reason: str = "revoked") -> int:
    """Revoke all unrevoked refresh tokens belonging to a token family."""
    with conn.cursor() as cur:
        cur.execute(
            """
            UPDATE refresh_sessions
            SET revoked_at = NOW(),
                revoked_reason = COALESCE(revoked_reason, %s)
            WHERE family_id = %s
              AND revoked_at IS NULL
            """,
            (reason, family_id),
        )
        return cur.rowcount


def revoke_refresh_family_by_token_hash(
    conn: Any,
    token_hash: str,
    *,
    reason: str = "logout",
) -> int:
    """Look up a token's family and revoke all active tokens in that family."""
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            "SELECT family_id::text FROM refresh_sessions WHERE token_hash = %s",
            (token_hash,),
        )
        row = cur.fetchone()
        if row is None:
            return 0
        return revoke_refresh_family(conn, row["family_id"], reason=reason)


def rotate_refresh_token(
    conn: Any,
    *,
    old_token_id: str,
    family_id: str,
    user_id: str,
    org_id: str,
    workspace_id: str,
    new_token_hash: str,
    expires_at: datetime,
    user_agent: str | None = None,
    ip_address: str | None = None,
) -> dict[str, Any] | None:
    """Atomically rotate a refresh token; revokes entire family on concurrent race."""
    new_id = str(uuid.uuid4())
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            """
                UPDATE refresh_sessions
                SET revoked_at = NOW(),
                    replaced_by_id = %s,
                    revoked_reason = 'rotated'
                WHERE id = %s
                  AND revoked_at IS NULL
                RETURNING id::text
                """,
            (new_id, old_token_id),
        )
        updated = cur.fetchone()
        if updated is None:
            revoke_refresh_family(conn, family_id, reason="replay_detected")
            return None

        cur.execute(
            """
                INSERT INTO refresh_sessions (
                    id, family_id, user_id, org_id, workspace_id,
                    token_hash, expires_at, user_agent, ip_address
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING id::text, family_id::text, user_id::text,
                          org_id::text, workspace_id::text, expires_at
                """,
            (
                new_id,
                family_id,
                user_id,
                org_id,
                workspace_id,
                new_token_hash,
                expires_at,
                user_agent,
                ip_address,
            ),
        )
        created = cur.fetchone()
    return dict(created)


def acquire_email_advisory_lock(conn: Any, email_lower: str) -> None:
    """Acquire a transaction-scoped PostgreSQL advisory lock for an email address."""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))",
            (f"signup:{email_lower}",),
        )


def acquire_login_advisory_lock(conn: Any, user_id: str) -> None:
    """Acquire a transaction-scoped PostgreSQL advisory lock for a user's login challenges."""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))",
            (f"login:{user_id}",),
        )


def _enforce_otp_rate_limits(
    conn: Any,
    *,
    table_name: str = "signup_challenges",
    email_lower: str,
    ip_address: str,
    cooldown_seconds: int,
    daily_email_cap: int,
    daily_ip_cap: int,
) -> None:
    if table_name not in {"signup_challenges", "login_challenges"}:
        raise ValueError(f"Unsupported OTP challenge table: {table_name}")

    with conn.cursor() as cur:
        cur.execute(
            f"""
            SELECT
                COALESCE(SUM(1 + resend_count), 0) AS email_count,
                MAX(last_sent_at) AS last_sent_at
            FROM {table_name}
            WHERE LOWER(email) = %s
              AND created_at > NOW() - INTERVAL '24 hours'
            """,
            (email_lower,),
        )
        email_stats = cur.fetchone() or {"email_count": 0, "last_sent_at": None}

        last_sent_at = email_stats.get("last_sent_at")
        if last_sent_at is not None:
            now = datetime.now(UTC)
            if last_sent_at.tzinfo is None:
                last_sent_at = last_sent_at.replace(tzinfo=UTC)
            elapsed = (now - last_sent_at).total_seconds()
            if elapsed < cooldown_seconds:
                retry_after = max(1, int(cooldown_seconds - elapsed) + 1)
                raise RateLimitError(
                    "OTP_COOLDOWN",
                    "Please wait before requesting another verification code",
                    retry_after=retry_after,
                )

        if int(email_stats.get("email_count") or 0) >= daily_email_cap:
            raise RateLimitError(
                "OTP_RATE_LIMITED",
                "Daily verification email limit reached for this address",
                retry_after=3600,
            )

        if ip_address:
            cur.execute(
                f"""
                SELECT COALESCE(SUM(1 + resend_count), 0) AS ip_count
                FROM {table_name}
                WHERE ip_address = %s
                  AND created_at > NOW() - INTERVAL '24 hours'
                """,
                (ip_address,),
            )
            ip_stats = cur.fetchone() or {"ip_count": 0}
            if int(ip_stats.get("ip_count") or 0) >= daily_ip_cap:
                raise RateLimitError(
                    "OTP_RATE_LIMITED",
                    "Daily verification request limit reached for this IP address",
                    retry_after=3600,
                )


def _enqueue_outbox_email(
    conn: Any,
    *,
    idempotency_key: str,
    kind: str,
    from_email: str,
    to_email: str,
    subject: str,
    html_body: str,
    text_body: str,
    user_id: str | None = None,
    max_attempts: int = 5,
) -> str:
    outbox_id = str(uuid.uuid4())
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO email_outbox (
                id, event_key, user_id, template, from_email, to_email,
                subject, html_body, text_body, status, attempt_count,
                max_attempts, next_attempt_at
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, 'pending', 0, %s, NOW())
            ON CONFLICT (event_key) DO NOTHING
            """,
            (
                outbox_id,
                idempotency_key,
                user_id,
                kind,
                from_email,
                to_email,
                subject,
                html_body,
                text_body,
                max_attempts,
            ),
        )
    return outbox_id


def _create_user_workspace_bundle(
    conn: Any,
    *,
    email_lower: str,
    display_name: str,
    password_hash: str | None,
    welcome_from_email: str,
    welcome_subject: str,
    welcome_html: str,
    welcome_text: str,
    outbox_max_attempts: int = 5,
    mark_welcome_sent: bool = True,
    enqueue_welcome: bool = True,
) -> dict[str, Any]:
    """Atomically provision user, credential, org, Personal workspace, and welcome outbox."""
    user_id = str(uuid.uuid4())
    org_id = str(uuid.uuid4())
    workspace_id = str(uuid.uuid4())
    short_suffix = user_id.split("-")[0]
    org_name = f"{display_name}'s Organization"
    org_slug = _slugify(display_name, short_suffix)
    workspace_name = "Personal"
    workspace_slug = f"personal-{short_suffix}"

    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO users (
                id, email, display_name, is_active, email_verified_at, welcome_sent_at
            )
            VALUES (%s, %s, %s, TRUE, NOW(), CASE WHEN %s THEN NOW() ELSE NULL END)
            """,
            (user_id, email_lower, display_name, mark_welcome_sent),
        )
        if password_hash is not None:
            cur.execute(
                """
                INSERT INTO user_credentials (user_id, password_hash, failed_attempts)
                VALUES (%s, %s, 0)
                """,
                (user_id, password_hash),
            )
        cur.execute(
            """
            INSERT INTO organizations (id, name, slug)
            VALUES (%s, %s, %s)
            """,
            (org_id, org_name, org_slug),
        )
        cur.execute(
            """
            INSERT INTO workspaces (id, org_id, name, slug, is_default)
            VALUES (%s, %s, %s, %s, TRUE)
            """,
            (workspace_id, org_id, workspace_name, workspace_slug),
        )
        cur.execute(
            """
            INSERT INTO workspace_members (workspace_id, user_id, role, is_primary)
            VALUES (%s, %s, 'owner', TRUE)
            """,
            (workspace_id, user_id),
        )

    outbox_id: str | None = None
    if enqueue_welcome:
        outbox_id = _enqueue_outbox_email(
            conn,
            idempotency_key=f"welcome:{user_id}",
            kind="welcome",
            from_email=welcome_from_email,
            to_email=email_lower,
            subject=welcome_subject,
            html_body=welcome_html,
            text_body=welcome_text,
            user_id=user_id,
            max_attempts=outbox_max_attempts,
        )

    return {
        "user_id": user_id,
        "email": email_lower,
        "display_name": display_name,
        "is_active": True,
        "org_id": org_id,
        "org_name": org_name,
        "org_slug": org_slug,
        "workspace_id": workspace_id,
        "workspace_name": workspace_name,
        "workspace_slug": workspace_slug,
        "role": "owner",
        "welcome_outbox_id": outbox_id,
    }


def start_signup_otp(
    conn: Any,
    *,
    email: str,
    otp_hash: str,
    display_name: str | None,
    password_hash: str | None,
    ip_address: str,
    ttl_minutes: int,
    max_attempts: int,
    cooldown_seconds: int,
    daily_email_cap: int,
    daily_ip_cap: int,
    from_email: str,
    otp_subject: str,
    otp_html: str,
    otp_text: str,
    outbox_max_attempts: int = 5,
) -> dict[str, Any]:
    """Create a pending OTP challenge and enqueue its delivery atomically under advisory lock."""
    email_lower = email.strip().lower()
    with conn.transaction():
        acquire_email_advisory_lock(conn, email_lower)
        _enforce_otp_rate_limits(
            conn,
            email_lower=email_lower,
            ip_address=ip_address,
            cooldown_seconds=cooldown_seconds,
            daily_email_cap=daily_email_cap,
            daily_ip_cap=daily_ip_cap,
        )

        with conn.cursor() as cur:
            cur.execute("SELECT id FROM users WHERE LOWER(email) = %s", (email_lower,))
            existing_user = cur.fetchone()

        otp_id = str(uuid.uuid4())
        if existing_user is not None:
            # Record a consumed marker so cooldown & caps match without user enumeration.
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO signup_challenges (
                        id, email, otp_hash, attempts, max_attempts,
                        expires_at, consumed_at, resend_count,
                        last_sent_at, resend_available_at, ip_address
                    )
                    VALUES (
                        %s, %s, %s, 0, %s,
                        NOW(), NOW(), 0,
                        NOW(), NOW() + make_interval(secs => %s), %s
                    )
                    """,
                    (otp_id, email_lower, "suppressed", max_attempts, cooldown_seconds, ip_address),
                )
            return {"sent": False, "existing_user": True}

        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE signup_challenges
                SET invalidated_at = NOW(),
                    updated_at = NOW()
                WHERE LOWER(email) = %s
                  AND consumed_at IS NULL
                  AND invalidated_at IS NULL
                """,
                (email_lower,),
            )
            cur.execute(
                """
                INSERT INTO signup_challenges (
                    id, email, otp_hash, display_name, password_hash,
                    attempts, max_attempts, expires_at, resend_count,
                    last_sent_at, resend_available_at, ip_address
                )
                VALUES (
                    %s, %s, %s, %s, %s,
                    0, %s, NOW() + make_interval(mins => %s), 0,
                    NOW(), NOW() + make_interval(secs => %s), %s
                )
                """,
                (
                    otp_id,
                    email_lower,
                    otp_hash,
                    display_name,
                    password_hash,
                    max_attempts,
                    ttl_minutes,
                    cooldown_seconds,
                    ip_address,
                ),
            )

        outbox_id = _enqueue_outbox_email(
            conn,
            idempotency_key=f"signup-otp:{otp_id}:0",
            kind="signup_otp",
            from_email=from_email,
            to_email=email_lower,
            subject=otp_subject,
            html_body=otp_html,
            text_body=otp_text,
            max_attempts=outbox_max_attempts,
        )
        return {"sent": True, "existing_user": False, "otp_id": otp_id, "outbox_id": outbox_id}


def resend_signup_otp(
    conn: Any,
    *,
    email: str,
    new_otp_hash: str,
    ip_address: str,
    ttl_minutes: int,
    cooldown_seconds: int,
    daily_email_cap: int,
    daily_ip_cap: int,
    from_email: str,
    otp_subject: str,
    otp_html: str,
    otp_text: str,
    outbox_max_attempts: int = 5,
) -> dict[str, Any]:
    """Rotate and re-enqueue a pending OTP challenge in an enumeration-safe manner."""
    email_lower = email.strip().lower()
    with conn.transaction():
        acquire_email_advisory_lock(conn, email_lower)
        _enforce_otp_rate_limits(
            conn,
            email_lower=email_lower,
            ip_address=ip_address,
            cooldown_seconds=cooldown_seconds,
            daily_email_cap=daily_email_cap,
            daily_ip_cap=daily_ip_cap,
        )

        with conn.cursor() as cur:
            cur.execute("SELECT id FROM users WHERE LOWER(email) = %s", (email_lower,))
            existing_user = cur.fetchone()
            cur.execute(
                """
                SELECT id::text, resend_count
                FROM signup_challenges
                WHERE LOWER(email) = %s
                  AND consumed_at IS NULL
                  AND invalidated_at IS NULL
                  AND expires_at > NOW()
                ORDER BY created_at DESC
                LIMIT 1
                FOR UPDATE
                """,
                (email_lower,),
            )
            active_otp = cur.fetchone()

        if existing_user is not None or active_otp is None:
            marker_id = str(uuid.uuid4())
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO signup_challenges (
                        id, email, otp_hash, attempts, max_attempts,
                        expires_at, consumed_at, resend_count,
                        last_sent_at, resend_available_at, ip_address
                    )
                    VALUES (
                        %s, %s, %s, 0, 5,
                        NOW(), NOW(), 0,
                        NOW(), NOW() + make_interval(secs => %s), %s
                    )
                    """,
                    (marker_id, email_lower, "suppressed", cooldown_seconds, ip_address),
                )
            return {"sent": False}

        new_resend_count = int(active_otp["resend_count"]) + 1
        otp_id = active_otp["id"]
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE signup_challenges
                SET otp_hash = %s,
                    attempts = 0,
                    resend_count = %s,
                    expires_at = NOW() + make_interval(mins => %s),
                    last_sent_at = NOW(),
                    resend_available_at = NOW() + make_interval(secs => %s),
                    ip_address = %s,
                    updated_at = NOW()
                WHERE id = %s
                """,
                (new_otp_hash, new_resend_count, ttl_minutes, cooldown_seconds, ip_address, otp_id),
            )

        outbox_id = _enqueue_outbox_email(
            conn,
            idempotency_key=f"signup-otp:{otp_id}:{new_resend_count}",
            kind="signup_otp",
            from_email=from_email,
            to_email=email_lower,
            subject=otp_subject,
            html_body=otp_html,
            text_body=otp_text,
            max_attempts=outbox_max_attempts,
        )
        return {
            "sent": True,
            "otp_id": otp_id,
            "resend_count": new_resend_count,
            "outbox_id": outbox_id,
        }


def verify_signup_otp_and_create_account(
    conn: Any,
    *,
    email: str,
    otp: str,
    otp_secret: str,
    password_hash: str | None,
    display_name: str | None,
    welcome_from_email: str,
    welcome_subject_builder: Any,
    welcome_body_builder: Any,
    outbox_max_attempts: int = 5,
) -> dict[str, Any]:
    """Verify signup OTP under per-email advisory lock and atomically provision the account."""
    email_lower = email.strip().lower()
    with conn.transaction():
        acquire_email_advisory_lock(conn, email_lower)
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    id::text,
                    email,
                    otp_hash,
                    display_name,
                    password_hash,
                    attempts,
                    max_attempts,
                    expires_at
                FROM signup_challenges
                WHERE LOWER(email) = %s
                  AND consumed_at IS NULL
                  AND invalidated_at IS NULL
                ORDER BY created_at DESC
                LIMIT 1
                FOR UPDATE
                """,
                (email_lower,),
            )
            record = cur.fetchone()

        if record is None:
            raise OtpInvalidOrExpiredError(
                "OTP_INVALID_OR_EXPIRED",
                "Verification code is invalid or has expired",
            )

        expires_at = record["expires_at"]
        if expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=UTC)
        if expires_at <= datetime.now(UTC):
            raise OtpInvalidOrExpiredError(
                "OTP_INVALID_OR_EXPIRED",
                "Verification code is invalid or has expired",
            )

        attempts = int(record["attempts"])
        max_attempts = int(record["max_attempts"])
        if attempts >= max_attempts:
            raise OtpMaxAttemptsError(
                "OTP_MAX_ATTEMPTS",
                "Maximum verification attempts exceeded; please request a new code",
            )

        if not verify_signup_otp(email_lower, otp, record["otp_hash"], otp_secret):
            new_attempts = attempts + 1
            with conn.cursor() as cur:
                if new_attempts >= max_attempts:
                    cur.execute(
                        """
                        UPDATE signup_challenges
                        SET attempts = %s, invalidated_at = NOW(), updated_at = NOW()
                        WHERE id = %s
                        """,
                        (new_attempts, record["id"]),
                    )
                else:
                    cur.execute(
                        """
                        UPDATE signup_challenges
                        SET attempts = %s, updated_at = NOW()
                        WHERE id = %s
                        """,
                        (new_attempts, record["id"]),
                    )
            # Commit incremented attempt count before raising domain error.
            conn.commit()
            if new_attempts >= max_attempts:
                raise OtpMaxAttemptsError(
                    "OTP_MAX_ATTEMPTS",
                    "Maximum verification attempts exceeded; please request a new code",
                )
            raise OtpInvalidError("OTP_INVALID", "Invalid verification code")

        effective_password_hash = password_hash or record.get("password_hash")
        if not effective_password_hash:
            raise PasswordRequiredError(
                "PASSWORD_REQUIRED",
                "A password is required to complete account registration",
            )

        with conn.cursor() as cur:
            cur.execute("SELECT id FROM users WHERE LOWER(email) = %s", (email_lower,))
            if cur.fetchone() is not None:
                cur.execute(
                    """
                    UPDATE signup_challenges
                    SET consumed_at = NOW(), updated_at = NOW()
                    WHERE id = %s
                    """,
                    (record["id"],),
                )
                conn.commit()
                raise EmailAlreadyRegisteredError(
                    "EMAIL_ALREADY_REGISTERED",
                    "An account with this email address already exists",
                )

            cur.execute(
                """
                UPDATE signup_challenges
                SET consumed_at = NOW(), updated_at = NOW()
                WHERE id = %s
                """,
                (record["id"],),
            )

        effective_name = (
            (display_name or "").strip()
            or (record.get("display_name") or "").strip()
            or email_lower.split("@")[0]
        )
        welcome_subject = welcome_subject_builder(effective_name)
        welcome_html, welcome_text = welcome_body_builder(email_lower, effective_name)

        return _create_user_workspace_bundle(
            conn,
            email_lower=email_lower,
            display_name=effective_name,
            password_hash=effective_password_hash,
            welcome_from_email=welcome_from_email,
            welcome_subject=welcome_subject,
            welcome_html=welcome_html,
            welcome_text=welcome_text,
            outbox_max_attempts=outbox_max_attempts,
            mark_welcome_sent=True,
            enqueue_welcome=True,
        )


def start_login_otp(
    conn: Any,
    *,
    challenge_id: str,
    user_id: str,
    org_id: str,
    workspace_id: str,
    email: str,
    auth_method: str,
    challenge_token_hash: str,
    otp_hash: str,
    ip_address: str,
    user_agent: str | None,
    ttl_minutes: int,
    max_attempts: int,
    cooldown_seconds: int,
    daily_email_cap: int,
    daily_ip_cap: int,
    from_email: str,
    otp_subject: str,
    otp_html: str,
    otp_text: str,
    outbox_max_attempts: int = 5,
) -> dict[str, Any]:
    """Create a pending login OTP challenge and enqueue its delivery atomically under lock."""
    email_lower = email.strip().lower()
    with conn.transaction():
        acquire_login_advisory_lock(conn, user_id)
        _enforce_otp_rate_limits(
            conn,
            table_name="login_challenges",
            email_lower=email_lower,
            ip_address=ip_address,
            cooldown_seconds=cooldown_seconds,
            daily_email_cap=daily_email_cap,
            daily_ip_cap=daily_ip_cap,
        )

        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE login_challenges
                SET invalidated_at = NOW(),
                    updated_at = NOW()
                WHERE user_id = %s
                  AND consumed_at IS NULL
                  AND invalidated_at IS NULL
                """,
                (user_id,),
            )
            cur.execute(
                """
                INSERT INTO login_challenges (
                    id, user_id, org_id, workspace_id, email, auth_method,
                    challenge_token_hash, otp_hash, attempts, max_attempts,
                    expires_at, resend_count, last_sent_at, resend_available_at,
                    ip_address, user_agent
                )
                VALUES (
                    %s, %s, %s, %s, %s, %s,
                    %s, %s, 0, %s,
                    NOW() + make_interval(mins => %s), 0, NOW(), NOW() + make_interval(secs => %s),
                    %s, %s
                )
                """,
                (
                    challenge_id,
                    user_id,
                    org_id,
                    workspace_id,
                    email_lower,
                    auth_method,
                    challenge_token_hash,
                    otp_hash,
                    max_attempts,
                    ttl_minutes,
                    cooldown_seconds,
                    ip_address,
                    user_agent,
                ),
            )

        outbox_id = _enqueue_outbox_email(
            conn,
            idempotency_key=f"login-otp:{challenge_id}:0",
            kind="login_otp",
            from_email=from_email,
            to_email=email_lower,
            subject=otp_subject,
            html_body=otp_html,
            text_body=otp_text,
            user_id=user_id,
            max_attempts=outbox_max_attempts,
        )
        return {"sent": True, "challenge_id": challenge_id, "outbox_id": outbox_id}


def resend_login_otp(
    conn: Any,
    *,
    challenge_token_hash: str,
    new_otp: str,
    otp_secret: str,
    ip_address: str,
    ttl_minutes: int,
    cooldown_seconds: int,
    daily_email_cap: int,
    daily_ip_cap: int,
    from_email: str,
    otp_email_builder: Any,
    outbox_max_attempts: int = 5,
) -> dict[str, Any]:
    """Rotate and re-enqueue an active login OTP challenge under advisory lock."""
    with conn.transaction():
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    id::text,
                    user_id::text,
                    email,
                    auth_method,
                    resend_count
                FROM login_challenges
                WHERE challenge_token_hash = %s
                  AND consumed_at IS NULL
                  AND invalidated_at IS NULL
                  AND expires_at > NOW()
                FOR UPDATE
                """,
                (challenge_token_hash,),
            )
            row = cur.fetchone()

        if row is None:
            raise OtpInvalidOrExpiredError(
                "OTP_INVALID_OR_EXPIRED",
                "Sign-in verification session is invalid or has expired",
            )

        acquire_login_advisory_lock(conn, row["user_id"])
        email_lower = row["email"].strip().lower()
        _enforce_otp_rate_limits(
            conn,
            table_name="login_challenges",
            email_lower=email_lower,
            ip_address=ip_address,
            cooldown_seconds=cooldown_seconds,
            daily_email_cap=daily_email_cap,
            daily_ip_cap=daily_ip_cap,
        )

        new_otp_hash = hash_login_otp(row["email"], row["id"], new_otp, otp_secret)
        otp_subject, otp_html, otp_text = otp_email_builder(
            row["email"],
            new_otp,
            row["auth_method"],
        )
        new_resend_count = int(row["resend_count"]) + 1

        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE login_challenges
                SET otp_hash = %s,
                    attempts = 0,
                    resend_count = %s,
                    expires_at = NOW() + make_interval(mins => %s),
                    last_sent_at = NOW(),
                    resend_available_at = NOW() + make_interval(secs => %s),
                    ip_address = %s,
                    updated_at = NOW()
                WHERE id = %s
                """,
                (
                    new_otp_hash,
                    new_resend_count,
                    ttl_minutes,
                    cooldown_seconds,
                    ip_address,
                    row["id"],
                ),
            )

        outbox_id = _enqueue_outbox_email(
            conn,
            idempotency_key=f"login-otp:{row['id']}:{new_resend_count}",
            kind="login_otp",
            from_email=from_email,
            to_email=email_lower,
            subject=otp_subject,
            html_body=otp_html,
            text_body=otp_text,
            user_id=row["user_id"],
            max_attempts=outbox_max_attempts,
        )
        return {
            "sent": True,
            "challenge_id": row["id"],
            "resend_count": new_resend_count,
            "outbox_id": outbox_id,
        }


def verify_login_otp(
    conn: Any,
    *,
    challenge_token_hash: str,
    otp: str,
    otp_secret: str,
    welcome_from_email: str,
    welcome_subject_builder: Any,
    welcome_body_builder: Any,
    outbox_max_attempts: int = 5,
) -> dict[str, Any]:
    """Verify login OTP, reset lockout counters, and claim deferred welcome email if unsent."""
    with conn.transaction():
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    id::text,
                    user_id::text,
                    org_id::text,
                    workspace_id::text,
                    email,
                    auth_method,
                    otp_hash,
                    attempts,
                    max_attempts,
                    expires_at
                FROM login_challenges
                WHERE challenge_token_hash = %s
                  AND consumed_at IS NULL
                  AND invalidated_at IS NULL
                FOR UPDATE
                """,
                (challenge_token_hash,),
            )
            record = cur.fetchone()

        if record is None:
            raise OtpInvalidOrExpiredError(
                "OTP_INVALID_OR_EXPIRED",
                "Sign-in verification session is invalid or has expired",
            )

        expires_at = record["expires_at"]
        if expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=UTC)
        if expires_at <= datetime.now(UTC):
            raise OtpInvalidOrExpiredError(
                "OTP_INVALID_OR_EXPIRED",
                "Sign-in verification session is invalid or has expired",
            )

        attempts = int(record["attempts"])
        max_attempts = int(record["max_attempts"])
        if attempts >= max_attempts:
            raise OtpMaxAttemptsError(
                "OTP_MAX_ATTEMPTS",
                "Maximum verification attempts exceeded; please request a new code",
            )

        if not _verify_login_otp(
            record["email"],
            record["id"],
            otp,
            record["otp_hash"],
            otp_secret,
        ):
            new_attempts = attempts + 1
            with conn.cursor() as cur:
                if new_attempts >= max_attempts:
                    cur.execute(
                        """
                        UPDATE login_challenges
                        SET attempts = %s, invalidated_at = NOW(), updated_at = NOW()
                        WHERE id = %s
                        """,
                        (new_attempts, record["id"]),
                    )
                else:
                    cur.execute(
                        """
                        UPDATE login_challenges
                        SET attempts = %s, updated_at = NOW()
                        WHERE id = %s
                        """,
                        (new_attempts, record["id"]),
                    )
            # Commit incremented attempt count before raising domain error.
            conn.commit()
            if new_attempts >= max_attempts:
                raise OtpMaxAttemptsError(
                    "OTP_MAX_ATTEMPTS",
                    "Maximum verification attempts exceeded; please request a new code",
                )
            raise OtpInvalidError("OTP_INVALID", "Invalid verification code")

        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE login_challenges
                SET consumed_at = NOW(), updated_at = NOW()
                WHERE id = %s
                """,
                (record["id"],),
            )

        user_ctx = get_user_with_workspace_by_id(
            conn,
            record["user_id"],
            workspace_id=record["workspace_id"],
            org_id=record["org_id"],
        )
        if user_ctx is None:
            raise OtpInvalidOrExpiredError(
                "OTP_INVALID_OR_EXPIRED",
                "Sign-in verification session is invalid or has expired",
            )

        welcome_outbox_id: str | None = None
        if user_ctx.get("is_active", False):
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE user_credentials
                    SET failed_attempts = 0,
                        locked_until = NULL,
                        updated_at = NOW()
                    WHERE user_id = %s
                      AND (failed_attempts <> 0 OR locked_until IS NOT NULL)
                    """,
                    (record["user_id"],),
                )
                cur.execute(
                    """
                    UPDATE users
                    SET welcome_sent_at = NOW()
                    WHERE id = %s
                      AND welcome_sent_at IS NULL
                    RETURNING display_name, email
                    """,
                    (record["user_id"],),
                )
                claimed_welcome = cur.fetchone()

            if claimed_welcome is not None:
                welcome_name = (
                    claimed_welcome.get("display_name") or ""
                ).strip() or claimed_welcome["email"].split("@")[0]
                welcome_subject = welcome_subject_builder(welcome_name)
                welcome_html, welcome_text = welcome_body_builder(
                    claimed_welcome["email"],
                    welcome_name,
                )
                welcome_outbox_id = _enqueue_outbox_email(
                    conn,
                    idempotency_key=f"welcome:{record['user_id']}",
                    kind="welcome",
                    from_email=welcome_from_email,
                    to_email=claimed_welcome["email"].strip().lower(),
                    subject=welcome_subject,
                    html_body=welcome_html,
                    text_body=welcome_text,
                    user_id=record["user_id"],
                    max_attempts=outbox_max_attempts,
                )

        return {
            **user_ctx,
            "welcome_outbox_id": welcome_outbox_id,
            "auth_method": record["auth_method"],
        }


def create_oauth_state(
    conn: Any,
    *,
    state_hash: str,
    provider: str,
    intent: str,
    user_id: str | None,
    code_verifier: str,
    nonce: str | None,
    browser_binding_hash: str,
    redirect_to: str | None,
    ttl_seconds: int,
    mailbox_account_id: str | None = None,
) -> str:
    """Persist an OAuth authorization state with PKCE verifier and browser binding hash."""
    state_id = str(uuid.uuid4())
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            """
                INSERT INTO oauth_states (
                    id, state_hash, provider, intent, user_id,
                    mailbox_account_id, code_verifier, nonce, browser_binding_hash,
                    redirect_to, expires_at
                )
                VALUES (
                    %s, %s, %s, %s, %s,
                    %s, %s, %s, %s,
                    %s, NOW() + make_interval(secs => %s)
                )
                """,
            (
                state_id,
                state_hash,
                provider,
                intent,
                user_id,
                mailbox_account_id,
                code_verifier,
                nonce,
                browser_binding_hash,
                redirect_to,
                ttl_seconds,
            ),
        )
    return state_id


def consume_oauth_state(
    conn: Any,
    *,
    state_hash: str,
    provider: str,
    intent: str,
) -> dict[str, Any] | None:
    """Atomically consume an unexpired, single-use OAuth state row."""
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            """
                UPDATE oauth_states
                SET consumed_at = NOW()
                WHERE state_hash = %s
                  AND provider = %s
                  AND intent = %s
                  AND consumed_at IS NULL
                  AND expires_at > NOW()
                RETURNING
                    id::text,
                    provider,
                    intent,
                    user_id::text,
                    mailbox_account_id::text,
                    code_verifier,
                    nonce,
                    browser_binding_hash,
                    redirect_to
                """,
            (state_hash, provider, intent),
        )
        row = cur.fetchone()
    return dict(row) if row else None


def get_oauth_identity(
    conn: Any,
    *,
    provider: str,
    provider_user_id: str,
) -> dict[str, Any] | None:
    """Look up an existing OAuth identity link."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT
                id::text,
                user_id::text,
                provider,
                provider_subject AS provider_user_id,
                provider_email,
                email_verified
            FROM oauth_identities
            WHERE provider = %s
              AND provider_subject = %s
            """,
            (provider, provider_user_id),
        )
        row = cur.fetchone()
    return dict(row) if row else None


def get_user_by_email(conn: Any, email: str) -> dict[str, Any] | None:
    """Look up a user record by normalized email address."""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT id::text, email, is_active FROM users WHERE LOWER(email) = %s",
            (email.strip().lower(),),
        )
        row = cur.fetchone()
    return dict(row) if row else None


def create_user_with_oauth_identity(
    conn: Any,
    *,
    email: str,
    display_name: str,
    provider: str,
    provider_user_id: str,
    provider_email: str,
    email_verified: bool,
    welcome_from_email: str,
    welcome_subject: str,
    welcome_html: str,
    welcome_text: str,
    outbox_max_attempts: int = 5,
    mark_welcome_sent: bool = True,
    enqueue_welcome: bool = True,
) -> dict[str, Any]:
    """Atomically create a new user, Personal workspace, OAuth identity, and welcome outbox."""
    email_lower = email.strip().lower()
    with conn.transaction():
        bundle = _create_user_workspace_bundle(
            conn,
            email_lower=email_lower,
            display_name=display_name,
            password_hash=None,
            welcome_from_email=welcome_from_email,
            welcome_subject=welcome_subject,
            welcome_html=welcome_html,
            welcome_text=welcome_text,
            outbox_max_attempts=outbox_max_attempts,
            mark_welcome_sent=mark_welcome_sent,
            enqueue_welcome=enqueue_welcome,
        )
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO oauth_identities (
                    id, user_id, provider, provider_subject, provider_email, email_verified
                )
                VALUES (%s, %s, %s, %s, %s, %s)
                """,
                (
                    str(uuid.uuid4()),
                    bundle["user_id"],
                    provider,
                    provider_user_id,
                    provider_email.strip().lower(),
                    email_verified,
                ),
            )
    return bundle


def link_oauth_identity(
    conn: Any,
    *,
    user_id: str,
    provider: str,
    provider_user_id: str,
    provider_email: str,
    email_verified: bool,
) -> None:
    """Link an OAuth provider identity to an existing authenticated user."""
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            "SELECT id FROM users WHERE id = %s FOR UPDATE",
            (user_id,),
        )
        cur.execute(
            """
                SELECT user_id::text
                FROM oauth_identities
                WHERE provider = %s AND provider_subject = %s
                """,
            (provider, provider_user_id),
        )
        by_subject = cur.fetchone()
        if by_subject is not None:
            if by_subject["user_id"] == user_id:
                return
            raise OAuthIdentityCollisionError(
                "oauth_already_linked",
                "This external account is already linked to another Mailox user",
            )

        cur.execute(
            """
                SELECT id
                FROM oauth_identities
                WHERE user_id = %s AND provider = %s
                """,
            (user_id, provider),
        )
        if cur.fetchone() is not None:
            raise OAuthIdentityCollisionError(
                "provider_already_linked",
                "A different account for this provider is already linked",
            )

        cur.execute(
            """
                INSERT INTO oauth_identities (
                    id, user_id, provider, provider_subject, provider_email, email_verified
                )
                VALUES (%s, %s, %s, %s, %s, %s)
                """,
            (
                str(uuid.uuid4()),
                user_id,
                provider,
                provider_user_id,
                provider_email.strip().lower(),
                email_verified,
            ),
        )


def create_exchange_code(
    conn: Any,
    *,
    code_hash: str,
    user_id: str,
    org_id: str,
    workspace_id: str,
    provider: str,
    intent: str = "authenticate",
    ttl_seconds: int = 60,
) -> str:
    """Persist a single-use 60-second OAuth exchange code."""
    code_id = str(uuid.uuid4())
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            """
                INSERT INTO auth_exchange_codes (
                    id, code_hash, user_id, org_id, workspace_id, provider, intent, expires_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, NOW() + make_interval(secs => %s))
                """,
            (code_id, code_hash, user_id, org_id, workspace_id, provider, intent, ttl_seconds),
        )
    return code_id


def consume_exchange_code(conn: Any, *, code_hash: str) -> dict[str, Any] | None:
    """Atomically consume a single-use OAuth exchange code if unexpired."""
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            """
                UPDATE auth_exchange_codes
                SET consumed_at = NOW()
                WHERE code_hash = %s
                  AND consumed_at IS NULL
                  AND expires_at > NOW()
                RETURNING
                    id::text,
                    user_id::text,
                    org_id::text,
                    workspace_id::text,
                    provider,
                    intent
                """,
            (code_hash,),
        )
        row = cur.fetchone()
    return dict(row) if row else None


def list_user_identities(conn: Any, user_id: str) -> dict[str, Any]:
    """Return password presence and linked OAuth identities for a user."""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT 1 FROM user_credentials WHERE user_id = %s",
            (user_id,),
        )
        has_password = cur.fetchone() is not None
        cur.execute(
            """
            SELECT
                provider,
                provider_subject AS provider_user_id,
                provider_email,
                email_verified,
                created_at
            FROM oauth_identities
            WHERE user_id = %s
            ORDER BY created_at ASC
            """,
            (user_id,),
        )
        identities = [dict(row) for row in cur.fetchall()]
    return {"has_password": has_password, "identities": identities}


def unlink_oauth_identity(conn: Any, *, user_id: str, provider: str) -> None:
    """Unlink an OAuth identity while enforcing the LAST_SIGN_IN_METHOD guard under FOR UPDATE."""
    with conn.transaction(), conn.cursor() as cur:
        cur.execute("SELECT id FROM users WHERE id = %s FOR UPDATE", (user_id,))
        cur.execute(
            "SELECT 1 FROM user_credentials WHERE user_id = %s FOR UPDATE",
            (user_id,),
        )
        has_password = cur.fetchone() is not None

        cur.execute(
            """
                SELECT id::text, provider
                FROM oauth_identities
                WHERE user_id = %s
                FOR UPDATE
                """,
            (user_id,),
        )
        identities = list(cur.fetchall())

        matching = [row for row in identities if row["provider"] == provider]
        if not matching:
            raise IdentityNotFoundError(
                "IDENTITY_NOT_FOUND",
                f"No linked {provider} identity found for this account",
            )

        remaining_methods = (1 if has_password else 0) + (len(identities) - 1)
        if remaining_methods < 1:
            raise LastSignInMethodError(
                "LAST_SIGN_IN_METHOD",
                "Cannot unlink your only remaining sign-in method",
            )

        cur.execute(
            "DELETE FROM oauth_identities WHERE user_id = %s AND provider = %s",
            (user_id, provider),
        )


def claim_outbox_entry_by_id(
    conn: Any,
    *,
    entry_id: str,
    claim_owner: str,
    lease_seconds: int = 60,
) -> dict[str, Any] | None:
    """Atomically claim a single pending outbox row by ID for immediate delivery."""
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            """
            UPDATE email_outbox AS eo
            SET status = 'sending',
                claim_owner = %s,
                claimed_at = NOW(),
                lease_expires_at = NOW() + make_interval(secs => %s),
                updated_at = NOW()
            WHERE eo.id = %s
              AND eo.status = 'pending'
              AND eo.attempt_count < eo.max_attempts
            RETURNING
                eo.id::text,
                eo.event_key AS idempotency_key,
                eo.template AS kind,
                eo.from_email,
                eo.to_email,
                eo.subject,
                eo.html_body,
                eo.text_body,
                eo.status,
                eo.attempt_count AS attempts,
                eo.max_attempts,
                eo.resend_message_id AS provider_message_id,
                eo.last_error
            """,
            (claim_owner, lease_seconds, entry_id),
        )
        row = cur.fetchone()
    return dict(row) if row else None


def claim_outbox_batch(
    conn: Any,
    *,
    claim_owner: str,
    batch_size: int = 10,
    lease_seconds: int = 60,
    max_attempts: int = 5,
) -> list[dict[str, Any]]:
    """Claim due or stale-leased email outbox rows using FOR UPDATE SKIP LOCKED."""
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            """
            WITH claimable AS (
                SELECT id
                FROM email_outbox
                WHERE attempt_count < %s
                  AND (
                      (status IN ('pending', 'failed') AND next_attempt_at <= NOW())
                      OR (
                          status IN ('sending', 'accepted', 'needs_reconciliation')
                          AND (lease_expires_at IS NULL OR lease_expires_at <= NOW())
                      )
                  )
                ORDER BY next_attempt_at ASC, created_at ASC
                LIMIT %s
                FOR UPDATE SKIP LOCKED
            )
            UPDATE email_outbox AS eo
            SET status = 'sending',
                claim_owner = %s,
                claimed_at = NOW(),
                lease_expires_at = NOW() + make_interval(secs => %s),
                updated_at = NOW()
            FROM claimable
            WHERE eo.id = claimable.id
            RETURNING
                eo.id::text,
                eo.event_key AS idempotency_key,
                eo.template AS kind,
                eo.from_email,
                eo.to_email,
                eo.subject,
                eo.html_body,
                eo.text_body,
                eo.status,
                eo.attempt_count AS attempts,
                eo.max_attempts,
                eo.resend_message_id AS provider_message_id,
                eo.last_error
            """,
            (max_attempts, batch_size, claim_owner, lease_seconds),
        )
        rows = cur.fetchall()
    return [dict(row) for row in rows]


def set_outbox_provider_message_id(
    conn: Any,
    *,
    entry_id: str,
    claim_owner: str,
    provider_message_id: str,
) -> None:
    """Persist Resend message ID immediately after send for crash-recovery reconciliation."""
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            """
                UPDATE email_outbox
                SET resend_message_id = %s,
                    accepted_at = COALESCE(accepted_at, NOW()),
                    updated_at = NOW()
                WHERE id = %s
                  AND claim_owner = %s
                """,
            (provider_message_id, entry_id, claim_owner),
        )


def mark_outbox_sent(
    conn: Any,
    *,
    entry_id: str,
    claim_owner: str,
    provider_message_id: str | None = None,
) -> None:
    """Mark a claimed outbox entry as delivered."""
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            """
                UPDATE email_outbox
                SET status = 'delivered',
                    resend_message_id = COALESCE(%s, resend_message_id),
                    sent_at = COALESCE(sent_at, NOW()),
                    accepted_at = COALESCE(accepted_at, NOW()),
                    delivered_at = NOW(),
                    last_provider_status = 'delivered',
                    claim_owner = NULL,
                    lease_expires_at = NULL,
                    last_error = NULL,
                    updated_at = NOW()
                WHERE id = %s
                  AND claim_owner = %s
                """,
            (provider_message_id, entry_id, claim_owner),
        )


def mark_outbox_retry(
    conn: Any,
    *,
    entry_id: str,
    claim_owner: str,
    attempts: int,
    next_attempt_at: datetime,
    last_error: str,
) -> None:
    """Return a claimed outbox entry to failed/retry state with exponential backoff."""
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            """
                UPDATE email_outbox
                SET status = 'failed',
                    attempt_count = %s,
                    next_attempt_at = %s,
                    claim_owner = NULL,
                    lease_expires_at = NULL,
                    last_error = %s,
                    updated_at = NOW()
                WHERE id = %s
                  AND claim_owner = %s
                """,
            (attempts, next_attempt_at, last_error[:1000], entry_id, claim_owner),
        )


def mark_outbox_dead_letter(
    conn: Any,
    *,
    entry_id: str,
    claim_owner: str,
    attempts: int,
    last_error: str,
) -> None:
    """Move an exhausted or permanently failing outbox entry to dead_letter."""
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            """
                UPDATE email_outbox
                SET status = 'dead_letter',
                    attempt_count = %s,
                    claim_owner = NULL,
                    lease_expires_at = NULL,
                    last_error = %s,
                    updated_at = NOW()
                WHERE id = %s
                  AND claim_owner = %s
                """,
            (attempts, last_error[:1000], entry_id, claim_owner),
        )


def release_outbox_claim(conn: Any, *, entry_id: str, claim_owner: str) -> None:
    """Release an outbox lease without incrementing attempts."""
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            """
                UPDATE email_outbox
                SET status = 'pending',
                    claim_owner = NULL,
                    lease_expires_at = NULL,
                    next_attempt_at = NOW() + INTERVAL '5 seconds',
                    updated_at = NOW()
                WHERE id = %s
                  AND claim_owner = %s
                """,
            (entry_id, claim_owner),
        )


def compute_backoff_until(
    attempts: int,
    *,
    base_seconds: int = 30,
    max_seconds: int = 3600,
    now: datetime | None = None,
) -> datetime:
    """Compute next retry timestamp using capped exponential backoff."""
    exponent = max(0, attempts - 1)
    delay = min(base_seconds * (2**exponent), max_seconds)
    anchor = now or datetime.now(UTC)
    return anchor + timedelta(seconds=delay)
