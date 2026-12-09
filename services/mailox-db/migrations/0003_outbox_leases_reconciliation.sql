-- 0003_outbox_leases_reconciliation.sql
-- Adds worker lease tracking, provider delivery/reconciliation timestamps,
-- status constraint enforcement, and dispatcher/reconciler indexes on email_outbox.

ALTER TABLE email_outbox
    ADD COLUMN IF NOT EXISTS claim_owner TEXT NULL,
    ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS last_provider_status TEXT NULL,
    ADD COLUMN IF NOT EXISTS reconcile_attempts INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'email_outbox_status_check'
          AND conrelid = 'email_outbox'::regclass
    ) THEN
        ALTER TABLE email_outbox
            ADD CONSTRAINT email_outbox_status_check
            CHECK (
                status IN (
                    'pending',
                    'sending',
                    'accepted',
                    'delivered',
                    'failed',
                    'needs_reconciliation',
                    'dead_letter'
                )
            );
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS email_outbox_status_next_attempt_idx
    ON email_outbox (status, next_attempt_at);

CREATE INDEX IF NOT EXISTS email_outbox_status_lease_expires_idx
    ON email_outbox (status, lease_expires_at);

CREATE INDEX IF NOT EXISTS email_outbox_resend_message_id_idx
    ON email_outbox (resend_message_id)
    WHERE resend_message_id IS NOT NULL;
