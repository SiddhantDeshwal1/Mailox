# Runbook: Run Database Migrations

This runbook describes how to execute forward-only PostgreSQL schema migrations (`0001..0005`+) and conditional MongoDB + GridFS index bootstrap (`migrate-mongo`) using `scripts/deployment/deploy.sh`, `scripts/database/run-migrations.sh`, and `services/mailox-db/main.py`.

## 1. When to Run

- Automatically during `scripts/deployment/deploy.sh` before candidate `mailox-backend` startup (`mailox-db-migrate migrate`, plus `migrate-mongo` when `GMAIL_SYNC_ENABLED=true`).
- Manually during schema maintenance or initial host provisioning against either **Neon production** (`POSTGRES_CLOUD_ENABLED=true`) or **local `mailox-postgres`** (`POSTGRES_CLOUD_ENABLED=false`).

## 2. Preconditions

1. Target database readiness:
   - **Neon production (`POSTGRES_CLOUD_ENABLED=true`)**: Neon project `alpha-home-01-mailox-postgres` (PostgreSQL 18.7) is reachable over outbound TLS (`:5432`, `?sslmode=require`), and `migrate.env` targets the **`mailox_migrate` direct endpoint** (never the `-pooler` endpoint, so `pg_advisory_lock` and DDL execute in a direct session).
   - **Local transition / dev (`POSTGRES_CLOUD_ENABLED=false`)**: `mailox-postgres` is running and healthy on the internal `mailox-net` Podman bridge.
2. Host `alpha-home-01` has Instance Principal access (`alpha-dg-instances-01` / `alpha-policy-vault-read-01`) to read the required secret from `alpha-vault-01` into RAM:
   - `alpha-home-01-mailox-neon-migrate-postgres-password` when `POSTGRES_CLOUD_ENABLED=true`
   - `alpha-home-01-mailox-postgres-password` when `POSTGRES_CLOUD_ENABLED=false`
   - `alpha-home-01-mailox-mongodb-password` (or `MONGODB_URL_OVERRIDE`) only when `GMAIL_SYNC_ENABLED=true`
3. Runtime operational scripts from `scripts/database/` are synced to `/opt/mailox/bin/` via Ansible (or you are executing from a trusted local checkout for development).

> [!CAUTION]
> Never write `alpha-home-01-mailox-neon-migrate-postgres-password`, `alpha-home-01-mailox-postgres-password`, or `alpha-home-01-mailox-mongodb-password` to a persistent `.env` file on disk. Passwords and constructed connection URLs must remain RAM-injected only.

## 3. Procedure

### Production (`alpha-home-01` — Neon Direct TLS or Local `mailox-postgres`)

During automated deploys (`scripts/deployment/deploy.sh`), `fetch-oci-secrets.py` constructs RAM-only `${RAM_DIR}/migrate.env` containing `POSTGRES_URL` / `DATABASE_URL` (pointing to the `mailox_migrate` direct Neon host with `?sslmode=require` when `POSTGRES_CLOUD_ENABLED=true`, or `mailox-postgres:5432` when `POSTGRES_CLOUD_ENABLED=false`) and runs:

```bash
podman run --rm --network mailox-net \
  --env-file /etc/mailox/prod.env \
  --env-file "${RAM_DIR}/migrate.env" \
  "$MIGRATE_IMAGE_DIGEST" migrate
```

To run SQL migrations manually on `alpha-home-01` using the Ansible-synced wrapper (`/opt/mailox/bin/run-migrations.sh`, corresponding to `scripts/database/run-migrations.sh`) with a RAM-backed `migrate.env`:

```bash
# Dry-run discovery first (lists *.sql files without executing DDL)
/opt/mailox/bin/run-migrations.sh --env-file "${RAM_DIR}/migrate.env" --dry-run

# Neon production (POSTGRES_CLOUD_ENABLED=true; POSTGRES_URL uses mailox_migrate direct host + ?sslmode=require)
/opt/mailox/bin/run-migrations.sh --env-file "${RAM_DIR}/migrate.env"

# Local mailox-postgres on mailox-net (POSTGRES_CLOUD_ENABLED=false; default --network is mailox-internal)
/opt/mailox/bin/run-migrations.sh --env-file "${RAM_DIR}/migrate.env" --network mailox-net
```

How `scripts/database/run-migrations.sh` handles TLS and `PGSSLMODE`:

- **Default container runner (`psql` inside `--postgres-image`)**: Passes `--env-file "$ENV_FILE"` (default `/run/mailox/secrets/migrate.env`) and executes `psql "$POSTGRES_URL"`, so `?sslmode=require` in `POSTGRES_URL` is enforced directly by `libpq`.
- **Host `psql` runner (`MAILOX_USE_LOCAL_PSQL=1`)**: Parses `POSTGRES_URL` into `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`, and maps query parameters to standard `libpq` environment variables — including **`sslmode` -> `PGSSLMODE`** (plus `PGSSLROOTCERT`, `PGSSLCERT`, `PGSSLKEY`, `PGCHANNELBINDING`, `PGCONNECT_TIMEOUT`, `PGAPPNAME`, and `PGOPTIONS`) — before unsetting `POSTGRES_URL` and clearing all `PG*` variables on exit.
- **Python runner via `--backend-image`**: Pass `--backend-image <image> --migrate-cmd "python /app/main.py migrate"` to execute `services/mailox-db/main.py` directly (uses PostgreSQL session advisory lock `742910482`).

What the migration runner performs:

1. Resolves database credentials in RAM from `alpha-vault-01` (never persisted to disk).
2. Connects over TLS (`sslmode=require`) to the `mailox_migrate` direct Neon endpoint when `POSTGRES_CLOUD_ENABLED=true`, or over `mailox-net` to `mailox-postgres:5432` when `POSTGRES_CLOUD_ENABLED=false`.
3. Acquires the PostgreSQL advisory lock (`pg_advisory_lock`, in `services/mailox-db/main.py`) so concurrent migration runs serialize cleanly.
4. Validates SHA-256 checksums of all previously applied migrations in `schema_migrations`.
5. Applies pending forward-only SQL migrations (`0001..0005`+) in a transaction and records their SHA-256 checksums in `schema_migrations`.
6. Releases the advisory lock and exits `0` on success.

### MongoDB + GridFS Index Bootstrap (`migrate-mongo`, Conditional on `GMAIL_SYNC_ENABLED=true`)

MongoDB + GridFS (`mailox_mail`, GridFS bucket `mail_attachment_blobs`) is currently inactive on `alpha-home-01` (`GMAIL_SYNC_ENABLED=false`) and is preserved for future **MongoDB Atlas** (`mongodb+srv://` via `MONGODB_URL_OVERRIDE`) or host-local enablement.

- During `scripts/deployment/deploy.sh`, when `GMAIL_SYNC_ENABLED=true`, the deploy pipeline automatically runs:

```bash
podman run --rm --network mailox-net \
  --add-host=host.containers.internal:host-gateway \
  --env-file /etc/mailox/prod.env \
  --env-file "${RAM_DIR}/migrate.env" \
  "$MIGRATE_IMAGE_DIGEST" migrate-mongo
```

- When invoking `services/mailox-db/main.py` manually against MongoDB (with `MONGODB_URL` and optional `MONGODB_DB=mailox_mail` injected in memory):

```bash
python3 services/mailox-db/main.py migrate-mongo
# Or chained after PostgreSQL migrations:
python3 services/mailox-db/main.py migrate --with-mongo
```

### Local / Repository Checkout

When running directly from the repository (`scripts/database/`):

```bash
# Using a RAM-backed migrate env file (add MAILOX_USE_LOCAL_PSQL=1 to use host psql with PGSSLMODE mapping)
./scripts/database/run-migrations.sh --env-file "${RAM_DIR}/migrate.env"
```

Or invoking `services/mailox-db/main.py` directly against a reachable PostgreSQL instance (local or Neon `mailox_migrate` direct endpoint with `DATABASE_URL="postgresql://mailox_migrate:<password>@<neon-direct-host>:5432/mailox?sslmode=require"` injected in memory):

```bash
python3 services/mailox-db/main.py migrate
```

## 4. Verification

1. Confirm the command exits with status `0` and logs each applied migration (or reports that the schema is already up to date).
2. Inspect `schema_migrations` without printing secrets:
   - **Neon production (`POSTGRES_CLOUD_ENABLED=true`)** using the RAM-injected `mailox_migrate` direct `POSTGRES_URL` (`?sslmode=require` / `PGSSLMODE=require`):

```bash
podman run --rm --env-file "${RAM_DIR}/migrate.env" docker.io/library/postgres:16-alpine \
  sh -c 'psql "$POSTGRES_URL" -c "SELECT version, checksum, applied_at FROM schema_migrations ORDER BY version;"'
```

   - **Local `mailox-postgres` (`POSTGRES_CLOUD_ENABLED=false`)** on `alpha-home-01`:

```bash
podman exec mailox-postgres psql -U postgres -d mailox -c \
  "SELECT version, checksum, applied_at FROM schema_migrations ORDER BY version;"
```

Confirm that all expected versions (`0001_initial_auth_schema.sql` through `0005_oauth_state_mailbox_connect.sql`, or higher) are present with non-empty SHA-256 checksums.

## 5. Troubleshooting & Failure Modes

| Symptom | Cause | Resolution |
| --- | --- | --- |
| Checksum mismatch error on `0001..0005`+ | An already-applied `.sql` file was edited after deployment | **Never** modify applied migration files. Restore the original SQL file so the SHA-256 matches `schema_migrations`, and create a new forward-only migration (`0006+`) for schema changes. |
| Timeout / wait on advisory lock | Another deploy or migration process currently holds `pg_advisory_lock`, or a pooled `-pooler` endpoint was mistakenly used | Ensure `POSTGRES_URL` / `DATABASE_URL` points to the **`mailox_migrate` direct endpoint** (never `-pooler` on Neon). Check running `mailox-db-migrate` containers (`podman ps -a`) and active locks in `pg_stat_activity`; wait for the active runner to finish before retrying. |
| TLS / SSL required error on Neon | `sslmode=require` missing from `POSTGRES_URL` / `DATABASE_URL` (or `PGSSLMODE` unset) | Ensure `POSTGRES_URL_PARAMS=sslmode=require` (or `?sslmode=require` on `POSTGRES_URL`); `scripts/database/run-migrations.sh` maps `sslmode` to `PGSSLMODE` when `MAILOX_USE_LOCAL_PSQL=1`. |
| Connection refused to `mailox-postgres:5432` | `POSTGRES_CLOUD_ENABLED=false` and `mailox-postgres` is stopped or container is not attached to `mailox-net` | Check `systemctl --user status mailox-postgres.service`, confirm `mailox-net` attachment (`podman network inspect mailox-net`), and pass `--network mailox-net` to `run-migrations.sh`. |
| Authentication failure | Role password mismatch between `alpha-vault-01` and Neon / PostgreSQL | Verify `alpha-home-01-mailox-neon-migrate-postgres-password` (when `POSTGRES_CLOUD_ENABLED=true`) or `alpha-home-01-mailox-postgres-password` (when `POSTGRES_CLOUD_ENABLED=false`) in `alpha-vault-01`. |

> [!NOTE]
> Schema migrations are strictly **forward-only**. If a deployment must be rolled back and the new schema is incompatible with the previous application build, either apply a new forward-only corrective migration or restore from Neon branch/snapshot recovery (`POSTGRES_CLOUD_ENABLED=true`) or `alpha-bucket-backup-01` (`POSTGRES_CLOUD_ENABLED=false`).

## 6. Related Documentation

- [Database Architecture](../README.md)
- [services/mailox-db/README.md](../../../services/mailox-db/README.md)
- [Seed Owner Runbook](./seed-owner.md)
- [Deploy Service Runbook](../../deployment/runbooks/deploy-service.md)
- [Rollback Service Runbook](../../deployment/runbooks/rollback-service.md)
