# mailox-db

PostgreSQL schema migrations and idempotent owner-seeding CLI for Mailox.

## Architecture

- Runs as a non-root `python:3.12-slim` CLI container (`ENTRYPOINT ["python", "/app/main.py"]`) against an internal PostgreSQL 16 instance on the private Podman network.
- Uses PostgreSQL session advisory lock `742910482` to serialize concurrent `migrate` and `seed-owner` runs safely.
- Tracks applied scripts in `schema_migrations (version, checksum, applied_at)` and verifies SHA-256 checksums on every run, failing loudly with `RuntimeError` if an already-applied migration was tampered with.

## Migrations

1. `migrations/0001_initial_auth_schema.sql`
   - Enables `pgcrypto` (`gen_random_uuid()`).
   - Creates `organizations`, `workspaces`, `users`, `workspace_members`, `user_credentials`, and `refresh_sessions` with indexes on `family_id` and `(user_id, revoked_at)`.
2. `migrations/0002_signup_otp_oauth_outbox.sql`
   - Adds `users.email_verified_at` and unique case-insensitive index `users_email_lower_uidx` on `LOWER(email)`.
   - Creates `signup_challenges` (active-email partial unique index, IP/email rate-limit indexes, `max_attempts` default `5`), `oauth_identities`, `oauth_states`, `auth_exchange_codes`, and `email_outbox`.
3. `migrations/0003_outbox_leases_reconciliation.sql`
   - Adds outbox lease and reconciliation columns (`claim_owner`, `claimed_at`, `lease_expires_at`, `accepted_at`, `delivered_at`, `last_provider_status`, `reconcile_attempts`).
   - Enforces `email_outbox_status_check` (`pending`, `sending`, `accepted`, `delivered`, `failed`, `needs_reconciliation`, `dead_letter`) and adds dispatcher/reconciler indexes.

## CLI Usage

### Apply Migrations

```bash
DATABASE_URL="postgresql://mailox:<password>@mailox-postgres:5432/mailox" \
  python main.py migrate
```

### Seed Initial Owner

`OWNER_PASSWORD_HASH` must be a pre-hashed Argon2id PHC string starting strictly with `$argon2id$` and containing no whitespace. Plaintext passwords are rejected before connecting to the database.

```bash
DATABASE_URL="postgresql://mailox:<password>@mailox-postgres:5432/mailox" \
OWNER_EMAIL="owner@mailox.me" \
OWNER_PASSWORD_HASH='$argon2id$v=19$m=65536,t=3,p=4$...' \
  python main.py seed-owner
```

If a user matching `LOWER(OWNER_EMAIL)` already exists, `seed-owner` leaves existing `user_credentials` untouched.

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `DATABASE_URL` | — | PostgreSQL connection URI (or `PGHOST` / `POSTGRES_HOST` vars). |
| `DB_MIGRATE_RETRIES` | `10` | Connection retry attempts after initial try. |
| `DB_MIGRATE_RETRY_DELAY_SECONDS` | `2.0` | Delay in seconds between connection retries. |
| `MIGRATIONS_DIR` | `./migrations` | Directory containing ordered `.sql` scripts. |
| `OWNER_EMAIL` | — | Initial owner email for `seed-owner`. |
| `OWNER_PASSWORD_HASH` | — | Strict `$argon2id$...` hash for `seed-owner` (no whitespace). |
| `OWNER_DISPLAY_NAME` | `Mailox Owner` | Optional display name when creating the owner user. |

## Secret Handling

- Never store real credentials in this repository or container image.
- In production OCI Vault deployments, store the PostgreSQL password under the Mailox-scoped secret name `alpha-home-01-mailox-postgres-password` and inject it via runtime environment files.

## Testing

```bash
python3 -m py_compile main.py tests/test_migrations.py
python3 -m unittest discover -s tests -v
```
