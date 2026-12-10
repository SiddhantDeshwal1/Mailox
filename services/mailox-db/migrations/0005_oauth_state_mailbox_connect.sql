-- 0005_oauth_state_mailbox_connect.sql
-- Extends oauth_states to support connecting external mailbox accounts
-- (intent = 'connect_mailbox') with an optional target mailbox_account_id.

ALTER TABLE oauth_states
    ADD COLUMN IF NOT EXISTS mailbox_account_id UUID NULL;

ALTER TABLE oauth_states
    DROP CONSTRAINT IF EXISTS oauth_states_intent_check,
    DROP CONSTRAINT IF EXISTS oauth_states_intent_user_check;

DO $$
DECLARE
    constraint_record RECORD;
BEGIN
    FOR constraint_record IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'oauth_states'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) ~ '\mintent\M'
    LOOP
        EXECUTE format(
            'ALTER TABLE oauth_states DROP CONSTRAINT IF EXISTS %I',
            constraint_record.conname
        );
    END LOOP;
END
$$;

ALTER TABLE oauth_states
    ADD CONSTRAINT oauth_states_intent_check CHECK (
        intent IN ('authenticate', 'link', 'connect_mailbox')
    ),
    ADD CONSTRAINT oauth_states_intent_user_check CHECK (
        (intent IN ('link', 'connect_mailbox') AND user_id IS NOT NULL)
        OR (intent = 'authenticate' AND user_id IS NULL)
    );
