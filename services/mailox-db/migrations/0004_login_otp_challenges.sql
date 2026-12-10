-- 0004_login_otp_challenges.sql
-- Adds welcome_sent_at tracking on users (backfilled for existing users)
-- and login_challenges table for post-credential/OAuth login OTP verification.

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS welcome_sent_at TIMESTAMPTZ NULL;

UPDATE users
   SET welcome_sent_at = COALESCE(email_verified_at, created_at)
 WHERE welcome_sent_at IS NULL;

CREATE TABLE IF NOT EXISTS login_challenges (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    auth_method TEXT NOT NULL CHECK (auth_method IN ('password', 'google', 'github')),
    challenge_token_hash TEXT UNIQUE NOT NULL,
    otp_hash TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 5,
    resend_count INTEGER NOT NULL DEFAULT 0,
    last_sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resend_available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ip_address TEXT NULL,
    user_agent TEXT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ NULL,
    invalidated_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS login_challenges_active_user_uidx
    ON login_challenges (user_id)
    WHERE consumed_at IS NULL AND invalidated_at IS NULL;

CREATE INDEX IF NOT EXISTS login_challenges_email_created_at_idx
    ON login_challenges (LOWER(email), created_at DESC);

CREATE INDEX IF NOT EXISTS login_challenges_ip_created_at_idx
    ON login_challenges (ip_address, created_at DESC)
    WHERE ip_address IS NOT NULL;
