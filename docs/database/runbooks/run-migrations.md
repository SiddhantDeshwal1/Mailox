# Runbook: Run Database Migrations

This runbook describes how to execute forward-only PostgreSQL schema migrations (`0001..0003`+) using `scripts/database/*.sh` and `services/mailox-db/main.py`.

## 1. When to Run

- Automatically during `scripts/deployment/deploy.sh` before candidate `mailox-backend` startup.
- Manually during schema maintenance or initial host provisioning after `mailox-postgres` starts.

## 2. Preconditions

1. `mailox-postgres` is running and healthy on the internal `mailox-net` Podman bridge.
2. Host `alpha-home-01` has Instance Principal access (`alpha-dg-instances-01` / `alpha-policy-vault-read-01`) to read `alpha-home-01-mailox-postgres-password` from `alpha-vault-01` into RAM.
3. Runtime operational scripts from `scripts/database/` are synced to `/opt/mailox/bin/` via Ansible (or you are executing from a trusted local checkout for development).

> [!CAUTION]
> Never write `alpha-home-01-mailox-postgres-password` to a persistent `.env` file on disk. Passwords must remain RAM-injected only.

## 3. Procedure

### Production (`alpha-home-01`)

Run the Ansible-synced migration wrapper script from `/opt/mailox/bin/` (corresponding to `scripts/database/run-migrations.sh`):

```bash
/opt/mailox/bin/run-migrations.sh
```

What the wrapper performs:

1. Resolves database credentials in RAM from `alpha-vault-01` (`alpha-home-01-mailox-postgres-password`) — never persisted to disk.
2. Runs the `mailox-db-migrate` container attached to `mailox-net` (which executes `services/mailox-db/main.py`).
3. Acquires the PostgreSQL advisory lock (`pg_advisory_lock`) so no other migration runner can execute concurrently.
4. Validates SHA-256 checksums of all previously applied migrations in `schema_migrations`.
5. Applies pending forward-only SQL migrations (`0001..0003`+) in a transaction and records their SHA-256 checksums in `schema_migrations`.
6. Releases the advisory lock and exits `0` on success.

### Local / Repository Checkout

When running directly from the repository (`scripts/database/`):

```bash
./scripts/database/run-migrations.sh
```

Or invoking `services/mailox-db/main.py` directly against a reachable PostgreSQL instance with connection environment variables injected in memory:

```bash
python3 services/mailox-db/main.py migrate
```

## 4. Verification

1. Confirm the command exits with status `0` and logs each applied migration (or reports that the schema is already up to date).
2. Inspect `schema_migrations` inside `mailox-postgres` on `alpha-home-01` without printing secrets:

```bash
podman exec mailox-postgres psql -U postgres -d mailox -c \
  "SELECT version, checksum, applied_at FROM schema_migrations ORDER BY version;"
```

Confirm that all expected versions (`0001` through `0003`, or higher) are present with non-empty SHA-256 checksums.

## 5. Troubleshooting & Failure Modes

| Symptom | Cause | Resolution |
| --- | --- | --- |
| Checksum mismatch error on `0001..0003` | An already-applied `.sql` file was edited after deployment | **Never** modify applied migration files. Restore the original SQL file so the SHA-256 matches `schema_migrations`, and create a new forward-only migration (`0004+`) for schema changes. |
| Timeout / wait on advisory lock | Another deploy or migration process currently holds `pg_advisory_lock` | Check running `mailox-db-migrate` containers (`podman ps -a`) and active locks in `pg_stat_activity`; wait for the active runner to finish before retrying. |
| Connection refused to `mailox-postgres:5432` | `mailox-postgres` is stopped or container is not attached to `mailox-net` | Check `systemctl --user status mailox-postgres.service` and confirm `mailox-net` attachment (`podman network inspect mailox-net`). |
| Authentication failure | Role password mismatch between `alpha-vault-01` and PostgreSQL | Verify `alpha-home-01-mailox-postgres-password` in `alpha-vault-01` and ensure live role password synchronization ran cleanly. |

> [!NOTE]
> Schema migrations are strictly **forward-only**. If a deployment must be rolled back and the new schema is incompatible with the previous application build, either apply a new forward-only corrective migration or restore from `alpha-bucket-backup-01`.

## 6. Related Documentation

- [Database Architecture](../README.md)
- [Seed Owner Runbook](./seed-owner.md)
- [Deploy Service Runbook](../../deployment/runbooks/deploy-service.md)
- [Rollback Service Runbook](../../deployment/runbooks/rollback-service.md)
