# mailox-db

PostgreSQL schema migrations, MongoDB index bootstrap, and idempotent owner-seeding CLI for Mailox.

## Architecture

- Runs as a non-root `python:3.12-slim` CLI container (`ENTRYPOINT ["python", "/app/main.py"]`) supporting both:
  - **Neon PostgreSQL 18.7 (`POSTGRES_CLOUD_ENABLED=true`)**: Cloud target project `alpha-home-01-mailox-postgres` (`tiny-shadow-23142660`, `aws-ap-southeast-1`) over outbound TLS (`:5432`, `sslmode=require`).
  - **Local PostgreSQL 16 Alpine (`POSTGRES_CLOUD_ENABLED=false`)**: Internal `mailox-postgres` Quadlet on the private `mailox-net` Podman bridge (retained for local development and rollback hold).
- Uses PostgreSQL session advisory lock `742910482` (`pg_advisory_lock`) to serialize concurrent `migrate` and `seed-owner` runs safely.
- Tracks applied scripts in `schema_migrations (version, checksum, applied_at)` and verifies SHA-256 checksums on every run, failing loudly with `RuntimeError` if an already-applied migration was tampered with.
- Includes `mongo_indexes.py` (`migrate-mongo` / `migrate --with-mongo`) to idempotently bootstrap external MongoDB + GridFS (`mailox_mail`, `mail_attachment_blobs.files`) indexes when `GMAIL_SYNC_ENABLED=true`.

## Neon PostgreSQL 18.7 Compatibility & Auto-Suspend Notes

- **Direct vs. `-pooler` endpoint split**:
  - `mailox-db` (`migrate` and `seed-owner`) connects as **`mailox_migrate`** to the **direct** (unpooled) Neon endpoint with `?sslmode=require` so PostgreSQL session advisory locks (`pg_advisory_lock`) and DDL statements execute without pooler interference.
  - Runtime application services (`mailox-backend`, `mailox-outbox-worker`) connect as **`mailox_app`** to the Neon **`-pooler`** endpoint with `?sslmode=require`.
  - Administrative ownership (`mailox_owner`) and DataOps read-only backups (`mailox_backup`) remain separate and are never injected into runtime app containers.
- **`pgcrypto` 1.4**: `0001_initial_auth_schema.sql` runs `CREATE EXTENSION IF NOT EXISTS pgcrypto;` (for `gen_random_uuid()`), which is compatible with Neon PostgreSQL 18.7's `pgcrypto` 1.4 extension.
- **Auto-suspend readiness (runtime services)**:
  - `mailox-backend` sets `DB_POOL_MIN_SIZE=0` and `DB_POOL_MAX_IDLE_SECONDS=60` so idle `psycopg_pool` connections drain to zero rather than holding Neon compute awake.
  - `mailox-outbox-worker` caps idle backoff with `OUTBOX_WORKER_MAX_IDLE_SECONDS=360` when no `email_outbox` rows are due.
  - Container `HEALTHCHECK` probes target `GET /livez` (no database queries), while `GET /healthz` runs active readiness checks (`SELECT 1`).

## Forward-Only PostgreSQL Migrations (`0001`–`0005`)

1. `migrations/0001_initial_auth_schema.sql`
   - Enables `pgcrypto` (`gen_random_uuid()`).
   - Creates `organizations`, `workspaces`, `users`, `workspace_members`, `user_credentials`, and `refresh_sessions` with indexes on `family_id` and `(user_id, revoked_at)`.
2. `migrations/0002_signup_otp_oauth_outbox.sql`
   - Adds `users.email_verified_at` and unique case-insensitive index `users_email_lower_uidx` on `LOWER(email)`.
   - Creates `signup_challenges` (active-email partial unique index, IP/email rate-limit indexes, `max_attempts` default `5`), `oauth_identities`, `oauth_states`, `auth_exchange_codes`, and `email_outbox`.
3. `migrations/0003_outbox_leases_reconciliation.sql`
   - Adds outbox lease and reconciliation columns (`claim_owner`, `claimed_at`, `lease_expires_at`, `accepted_at`, `delivered_at`, `last_provider_status`, `reconcile_attempts`).
   - Enforces `email_outbox_status_check` (`pending`, `sending`, `accepted`, `delivered`, `failed`, `needs_reconciliation`, `dead_letter`) and adds dispatcher/reconciler indexes.
4. `migrations/0004_login_otp_challenges.sql`
   - Adds `users.welcome_sent_at` (backfilled from `COALESCE(email_verified_at, created_at)`).
   - Creates `login_challenges` (supporting `'password'`, `'google'`, and `'github'` `auth_method` values) with active-user partial unique index `login_challenges_active_user_uidx` and email/IP lookup indexes.
5. `migrations/0005_oauth_state_mailbox_connect.sql`
   - Adds `oauth_states.mailbox_account_id` and updates `oauth_states_intent_check` / `oauth_states_intent_user_check` to allow `'connect_mailbox'` with a non-null `user_id`.

## MongoDB + GridFS Index Bootstrap (`migrate-mongo`)

Mailox preserves the external MongoDB + GridFS store design (`mailox_mail` database and GridFS bucket `mail_attachment_blobs`) in `mongo_indexes.py` for Gmail sync and attachment storage:

- **Current state & future Atlas target**: Inactive on `alpha-home-01` when `GMAIL_SYNC_ENABLED=false`; preserved for future **MongoDB Atlas** enablement (`mongodb+srv://` via `MONGODB_URL_OVERRIDE`) or host-local MongoDB when `GMAIL_SYNC_ENABLED=true`.
- **Managed indexes**: Idempotently ensures indexes across `mailbox_accounts`, `mailbox_credentials`, `mailbox_sync_state`, `mail_sync_jobs`, `mail_threads`, `mail_messages`, `mail_drafts`, `mail_attachment_blobs.files`, `mail_send_jobs`, `mail_preferences`, `mail_webhook_events`, `mail_event_stream`, and collection creation for `mail_counters`.

## CLI Usage

### Apply Migrations

Local `mailox-postgres` (`POSTGRES_CLOUD_ENABLED=false`):

```bash
DATABASE_URL="postgresql://mailox:<password>@mailox-postgres:5432/mailox" \
  python main.py migrate
```

Neon PostgreSQL 18.7 production (`POSTGRES_CLOUD_ENABLED=true`, `mailox_migrate` direct TLS endpoint):

```bash
DATABASE_URL="postgresql://mailox_migrate:<password>@<neon-direct-host>:5432/mailox?sslmode=require" \
  python main.py migrate
```

### Ensure MongoDB + GridFS Indexes (`migrate-mongo`)

Run standalone or chained after PostgreSQL migrations (`--with-mongo`) when `GMAIL_SYNC_ENABLED=true`:

```bash
MONGODB_URL="mongodb+srv://<user>:<password>@<atlas-cluster>/mailox_mail" \
MONGODB_DB="mailox_mail" \
  python main.py migrate-mongo
```

```bash
DATABASE_URL="postgresql://mailox_migrate:<password>@<neon-direct-host>:5432/mailox?sslmode=require" \
MONGODB_URL="mongodb+srv://<user>:<password>@<atlas-cluster>/mailox_mail" \
MONGODB_DB="mailox_mail" \
  python main.py migrate --with-mongo
```

### Seed Initial Owner

`OWNER_PASSWORD_HASH` must be a pre-hashed Argon2id PHC string starting strictly with `$argon2id$` and containing no whitespace. Plaintext passwords are rejected before connecting to the database.

```bash
DATABASE_URL="postgresql://mailox_migrate:<password>@<neon-direct-host>:5432/mailox?sslmode=require" \
OWNER_EMAIL="owner@mailox.me" \
OWNER_PASSWORD_HASH='$argon2id$v=19$m=65536,t=3,p=4$...' \
  python main.py seed-owner
```

If a user matching `LOWER(OWNER_EMAIL)` already exists, `seed-owner` leaves existing `user_credentials` untouched.

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `DATABASE_URL` | — | PostgreSQL connection URI (use `?sslmode=require` on Neon `mailox_migrate` direct endpoint; falls back to `PGHOST` / `POSTGRES_HOST` vars). |
| `DB_MIGRATE_RETRIES` | `10` | Connection retry attempts after initial try (PostgreSQL and MongoDB). |
| `DB_MIGRATE_RETRY_DELAY_SECONDS` | `2.0` | Delay in seconds between connection retries. |
| `MIGRATIONS_DIR` | `./migrations` | Directory containing ordered `.sql` scripts. |
| `OWNER_EMAIL` | — | Initial owner email for `seed-owner`. |
| `OWNER_PASSWORD_HASH` | — | Strict `$argon2id$...` hash for `seed-owner` (no whitespace). |
| `OWNER_DISPLAY_NAME` | `Mailox Owner` | Optional display name when creating the owner user. |
| `MONGODB_URL` | — | External MongoDB connection URI for `migrate-mongo` / `migrate --with-mongo` (`mongodb+srv://...` for Atlas or host-local URI). |
| `MONGODB_DB` | URL path or `mailox` | Target MongoDB database name (configured as `mailox_mail` in `deploy/config/oci-secrets.json`). |

## Secret Handling

- Never store real credentials in this repository or container image.
- In production OCI Vault (`alpha-vault-01`) deployments:
  - When `POSTGRES_CLOUD_ENABLED=true`, inject `alpha-home-01-mailox-neon-migrate-postgres-password` into RAM-only `migrate.env` for `mailox_migrate` (direct endpoint), while runtime `backend.env` and `worker.env` receive `alpha-home-01-mailox-neon-app-postgres-password` (`mailox_app` `-pooler` endpoint).
  - When `POSTGRES_CLOUD_ENABLED=false` (local transition/rollback path), inject `alpha-home-01-mailox-postgres-password` into runtime RAM environment files.
  - When `GMAIL_SYNC_ENABLED=true`, inject `alpha-home-01-mailox-mongodb-password` (or `MONGODB_URL_OVERRIDE` for Atlas) into RAM-only runtime env files.

## Testing

```bash
python3 -m py_compile main.py mongo_indexes.py tests/test_migrations.py tests/test_mongo_indexes.py
python3 -m unittest discover -s tests -v
```
