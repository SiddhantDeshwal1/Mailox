---
name: manage-database
description: Manages Mailox PostgreSQL database operations, schema changes, migrations in services/mailox-db, owner seeding (seed-owner), backups, and database credential rules (alpha-home-01-mailox-postgres-password). Activates when modifying database schemas, running migrations, seeding owners, managing backups, or configuring mailox-postgres.
---

# Manage Database

Handles Mailox PostgreSQL (`mailox-postgres`) schema changes, migrations, owner seeding, backups, and database credential compliance.

## When to Use

Trigger this skill when tasks involve:
- PostgreSQL schema updates or migrations under `services/mailox-db/`.
- Owner seeding (`seed-owner`) and initial database provisioning.
- Database backup, restore, or verification workflows.
- Database credential rules or connection configuration for `alpha-home-01-mailox-postgres-password`.

If you need to add, rotate, or fetch Vault secrets directly, activate the `manage-secrets` skill alongside this workflow.

## References & Tooling

- **Docs:**
  - [docs/database/README.md](../../../docs/database/README.md)
  - Runbooks: `docs/database/runbooks/*.md`
- **Service Assets:** [services/mailox-db/](../../../services/mailox-db/)
- **Scripts:** `scripts/database/*.sh`
- **Related Secrets Config:** `deploy/config/oci-secrets.json` (must use `alpha-home-01-mailox-postgres-password`)

## Database Security & Naming Rules

1. **Explicit DB Credential Name:** The PostgreSQL password in OCI Vault (`alpha-vault-01`) must be named `alpha-home-01-mailox-postgres-password` — lowercase, hyphens only, explicit DB tech (`postgres`), and full `password` suffix (never `pass` or generic `*-database-password`).
2. **RAM-Only Injection:** Database credentials are fetched into `/dev/shm` or `$XDG_RUNTIME_DIR` and never committed to `services/mailox-db/`, `.env*`, Dockerfiles, or Quadlet files.
3. **Internal Network Only:** `mailox-postgres` binds strictly on the internal `mailox-net` Podman network and is never published on public host ports.
4. **Secret-Free Frontend:** `mailox-web` never connects directly to `mailox-postgres` and never receives database credentials.

## Step-by-Step Workflow

### 1. Schema Changes & Migrations (`services/mailox-db/`)
1. Read `docs/database/README.md` and the relevant runbook in `docs/database/runbooks/*.md`.
2. Add or update migration SQL / schema files in `services/mailox-db/`.
3. Ensure migrations are idempotent, forward-safe, and free of hardcoded credentials.
4. Apply migrations using the migration script in `scripts/database/*.sh` (after verifying `mailox-postgres` is healthy).

### 2. Owner Seeding (`seed-owner`)
1. Read the owner-seeding runbook under `docs/database/runbooks/*.md`.
2. Ensure required runtime credentials exist in RAM (fetched from OCI Vault via `scripts/authentication/fetch-oci-secrets.py` without printing secret values).
3. Run the `seed-owner` workflow in `scripts/database/*.sh` / `services/mailox-db/` and confirm non-secret status output.

### 3. Backups & Restores
1. Follow the backup/restore runbook in `docs/database/runbooks/*.md`.
2. Execute the backup script in `scripts/database/*.sh` and verify backup file integrity and retention without exposing database passwords in logs or filenames.

## Validation Checklist

Run after database changes:
```bash
# 1. Validate DB secret naming compliance
python3 scripts/authentication/validate-secret-names.py --name "alpha-home-01-mailox-postgres-password"

# 2. Verify mailox-postgres container & schema status via scripts/database/*.sh
ls -1 scripts/database/*.sh

# 3. Confirm no credentials or .env secrets were staged in services/mailox-db/
git diff --check
```
