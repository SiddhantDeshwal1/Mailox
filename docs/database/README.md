# Mailox Database Architecture (`services/mailox-db`)

This document covers the **Neon PostgreSQL 18.7** cloud database architecture (`POSTGRES_CLOUD_ENABLED=true`), the transitional local **PostgreSQL 16 Alpine** Quadlet (`POSTGRES_CLOUD_ENABLED=false`), the **MongoDB + GridFS** mail/attachment design (`mailox_mail`, planned cloud target **MongoDB Atlas** when `GMAIL_SYNC_ENABLED=true`), RAM-backed secret handling, forward-only migrations, and idempotent owner seeding implemented in `services/mailox-db`.

## 1. PostgreSQL Architecture (Neon PostgreSQL 18.7 & Local Transition)

Mailox production (`alpha-home-01`) runs on **Neon PostgreSQL 18.7** (`POSTGRES_CLOUD_ENABLED=true`), while retaining the transitional local rootless Podman Quadlet (`mailox-postgres`, PostgreSQL 16 Alpine, `POSTGRES_CLOUD_ENABLED=false`) stopped on host during the rollback hold window.

### Neon PostgreSQL 18.7 Cloud Target (`POSTGRES_CLOUD_ENABLED=true`)

- **Neon Project & Region**: Project **`alpha-home-01-mailox-postgres`**, Neon project ID **`tiny-shadow-23142660`**, hosted in **`aws-ap-southeast-1`**, running **PostgreSQL 18.7**.
- **Required Extension & Transport Security**:
  - **`pgcrypto`** extension enabled for cryptographic primitives.
  - **`sslmode=require`** enforced on every PostgreSQL connection (TCP `5432` outbound TLS).
- **Least-Privilege Roles & Endpoint Split**:
  - **`mailox_owner`**: Schema and database owner role used strictly for administrative ownership/bootstrap operations (never used by runtime application containers).
  - **`mailox_migrate`** (**direct** endpoint): Used by `mailox-db-migrate` (`services/mailox-db/main.py`) over the unpooled direct Neon endpoint so PostgreSQL session/transaction advisory locks (`pg_advisory_lock`) and DDL statements execute reliably without pooler interference.
  - **`mailox_app`** (**`-pooler`** endpoint): Least-privilege runtime application role used by `mailox-backend` and `mailox-outbox-worker` over Neon's `-pooler` endpoint.
  - **`mailox_backup`** (DataOps **read-only**): Dedicated read-only role for DataOps backups, logical dumps, and audit exports; never injected into `mailox-backend`, `mailox-outbox-worker`, or `mailox-web`.
- **Neon Auto-Suspend & Idle-to-Zero Tuning**:
  - **`DB_POOL_MIN_SIZE=0`**: Allows `psycopg_pool` in `mailox-backend` to drain idle connections to zero so idle pools do not keep Neon compute active.
  - **`DB_POOL_MAX_IDLE_SECONDS=60`**: Expires idle pooled connections after 60 seconds (`max_idle`), allowing compute to auto-suspend promptly.
  - **`OUTBOX_WORKER_MAX_IDLE_SECONDS=360`**: Caps adaptive idle backoff in `app.auth.worker` (`mailox-outbox-worker`) at 360 seconds when no `email_outbox` rows are due so background polling does not prevent Neon auto-suspend.
  - **Probe separation**: Container `HEALTHCHECK` probes target `GET /livez` (no DB queries), while `GET /healthz` performs active DB/store readiness checks (`SELECT 1`).

### Local PostgreSQL 16 Alpine Transition State (`POSTGRES_CLOUD_ENABLED=false`)

During the migration window and rollback hold (until Phase 4 hold closes), Mailox retains support for **PostgreSQL 16 Alpine** (`postgres:16-alpine`) as a rootless Podman Quadlet service (`mailox-postgres`) on `alpha-home-01`:

- **Internal-only networking**: `mailox-postgres` attaches exclusively to the isolated `mailox-net` Podman bridge on port `5432`. Port `5432` is **never** host-published.
- **Persistent data**: Database cluster files reside on the dedicated PostgreSQL data volume/directory on the host, separated from ephemeral container state.
- **Scale-out / fallback path**: When self-hosted database workloads move off `alpha-home-01` (rather than using Neon), PostgreSQL would relocate to dedicated host `alpha-db-01` inside `alpha-subnet-private-01` protected by `alpha-nsg-db-01` (see [Architecture Overview](../architecture/overview.md) and [Network Architecture](../architecture/network.md)).

### Tmpfs Password Injection (`%t/mailox-pg`, Local Quadlet Path)

To prevent local PostgreSQL passwords from ever being written to persistent disk or `.env` files when running `mailox-postgres`:

1. **`ExecStartPre`**: Before `mailox-postgres` starts, systemd creates the runtime tmpfs directory `%t/mailox-pg` (`$XDG_RUNTIME_DIR/mailox-pg`, RAM-backed `tmpfs` with `0700` permissions) and populates the transient password file (`0600`) fetched in RAM from `alpha-vault-01`.
2. **Container bootstrap / startup**: `mailox-postgres` reads the password file from the mounted `%t/mailox-pg` tmpfs path via `POSTGRES_PASSWORD_FILE` (or equivalent runtime secret path).
3. **`ExecStartPost`**: Immediately after `mailox-postgres` becomes ready, systemd cleans up and removes the transient password artifact from `%t/mailox-pg` so credentials are not left lingering even in runtime tmpfs.

---

## 2. Explicit Database Password Naming Rule

All Mailox secrets in `alpha-vault-01` follow the [Server & OCI Resource Naming Standards](../architecture/servers.md):

- **Neon PostgreSQL role secrets (`POSTGRES_CLOUD_ENABLED=true`)**:
  - `alpha-home-01-mailox-neon-owner-postgres-password` (`mailox_owner`)
  - `alpha-home-01-mailox-neon-migrate-postgres-password` (`mailox_migrate` direct)
  - `alpha-home-01-mailox-neon-app-postgres-password` (`mailox_app` `-pooler`)
  - `alpha-home-01-mailox-neon-backup-postgres-password` (`mailox_backup` DataOps read-only)
- **Local PostgreSQL password secret (`POSTGRES_CLOUD_ENABLED=false`, retained for local rollback until Phase 4 hold closes)**:
  - `alpha-home-01-mailox-postgres-password`
- **Canonical MongoDB password secret**: `alpha-home-01-mailox-mongodb-password` (conditional on `GMAIL_SYNC_ENABLED=true`)
- **Explicit technology requirement**: The database technology (`postgres`, `mongodb`) **must** be explicitly named. Never use generic names such as `*-database-password` or abbreviated names such as `*-pass`.
- **Mailox-only scope**: All secrets must be prefixed with `alpha-home-01-mailox-*`.
- **No encoded versions**: Never append `-v1`, `-v2`, or timestamps to the secret name.
- **Frontend isolation**: `mailox-web` must never receive `alpha-home-01-mailox-postgres-password`, any `alpha-home-01-mailox-neon-*-postgres-password` secret, or any database credentials.

---

## 3. Forward-Only SQL Migrations (`services/mailox-db/main.py` & `mailox-db-migrate`)

Schema changes are managed by `services/mailox-db/main.py` and executed inside the `mailox-db-migrate` container (`mailox-net`, connecting to the direct Neon `mailox_migrate` endpoint with `sslmode=require` when `POSTGRES_CLOUD_ENABLED=true`, or to `mailox-postgres:5432` when `POSTGRES_CLOUD_ENABLED=false`).

### Design Guarantees

1. **Forward-only numbered SQL files (`0001..0003`+)**:
   - Migrations are ordered SQL files (`0001_*.sql`, `0002_*.sql`, `0003_*.sql`, ...) executed strictly in ascending version order.
   - Downward/rollback SQL scripts are intentionally prohibited; schema fixes always move forward via a new numbered migration.
2. **PostgreSQL advisory locks**:
   - Before inspecting or applying migrations, `services/mailox-db/main.py` acquires a PostgreSQL transaction/session advisory lock (`pg_advisory_lock`).
   - Concurrent migration invocations (e.g., overlapping deploy retries) serialize cleanly instead of racing on DDL statements.
3. **`schema_migrations` SHA-256 checksums**:
   - Every applied migration records its version identifier, SHA-256 checksum, and application timestamp in the `schema_migrations` table.
   - On subsequent runs, `services/mailox-db/main.py` recalculates the SHA-256 checksum of every previously applied file and **aborts immediately** if any applied migration file was altered.

---

## 4. Idempotent Owner Seeding (`seed-owner`)

Initial owner account provisioning is handled by `services/mailox-db/main.py` (`seed-owner`) and `scripts/database/seed-owner.sh`:

- **Argon2id hashing**: Owner passwords are hashed with **`$argon2id$`** before insertion into PostgreSQL; plaintext passwords are never persisted or logged.
- **Non-overwriting guarantee**: If an owner account already exists in the database, `seed-owner` performs a safe no-op and **never overwrites** the existing owner's password hash or account state.

---

## 5. External MongoDB + GridFS Store (Outside Podman Scope; Planned Cloud Target: MongoDB Atlas)

Mail payloads, normalized threads, Gmail sync watermarks, encrypted Gmail OAuth credentials, and GridFS attachments reside in **MongoDB** (`mailox_mail` database, GridFS bucket `mail_attachment_blobs`), designed to run outside Podman—either as a native OS service (`mongod.service`) on `alpha-home-01` or on an external `mongodb+srv://` cluster via `MONGODB_URL_OVERRIDE`:

> [!NOTE]
> **Current Status (`C1` Audit) & Planned Cloud Target:** `C1` confirmed MongoDB/GridFS is **inactive on `alpha-home-01` today** (`GMAIL_SYNC_ENABLED=false`, `mongodb_host_install_enabled: "false"`). The complete MongoDB + GridFS design is retained intact, and its planned cloud target is **MongoDB Atlas** (`mongodb+srv://` via `MONGODB_URL_OVERRIDE`) when `GMAIL_SYNC_ENABLED=true` is enabled.

- **Provisioning (host-local option)**: Managed via the Ansible `mongodb` role (`deploy/ansible/roles/mongodb/`, gated by `mongodb_host_install_enabled: "false"` by default).
- **Host-local security**: `SCRAM-SHA-256` authentication is enforced (`security.authorization: enabled`), `mongod` binds strictly to `127.0.0.1` + the Podman bridge/private gateway IP (never `0.0.0.0`), and `firewalld` limits TCP `27017` strictly to Podman/trusted CIDRs.
- **Container connectivity**: `mailox-backend`, `mailox-mail-worker`, and `mailox-db-migrate` support host-local access via `--add-host=host.containers.internal:host-gateway` or cloud access to **MongoDB Atlas** via `MONGODB_URL_OVERRIDE` (`mongodb+srv://`), using the `MONGODB_URL` derived at deploy time by `scripts/authentication/fetch-oci-secrets.py` (with `alpha-home-01-mailox-mongodb-password` when `GMAIL_SYNC_ENABLED=true`).
- **Index migrations (`migrate-mongo` / `mongo_indexes.py`)**: Collection and GridFS (`mail_attachment_blobs.files`) indexes are defined idempotently in `services/mailox-db/mongo_indexes.py`. When `GMAIL_SYNC_ENABLED=true`, `scripts/deployment/deploy.sh` runs `mailox-db-migrate migrate-mongo` to ensure all `mailox_mail` and `mail_attachment_blobs` indexes exist.
- **OAuth token encryption (`AesGcmTokenCipher`)**: End-user Gmail OAuth access/refresh tokens stored in MongoDB are encrypted at the application layer with `AesGcmTokenCipher` (AES-256-GCM with per-record AAD and `key_version`), wrapped by `GMAIL_OAUTH_ENCRYPTION_KEY` (`alpha-home-01-mailox-oauth-encryption-key` in `alpha-vault-01`).

---

## 6. Operational Scripts & Runbooks

Ansible syncs runtime scripts from `scripts/database/` onto `alpha-home-01` under `/opt/mailox/bin/`.

| Task | Repo Script / Entrypoint | Host Path (`alpha-home-01`) | Runbook |
| --- | --- | --- | --- |
| Apply forward-only migrations | `scripts/database/run-migrations.sh` -> `services/mailox-db/main.py` | `/opt/mailox/bin/run-migrations.sh` | [Run Migrations Runbook](./runbooks/run-migrations.md) |
| Seed initial owner (`$argon2id$`) | `scripts/database/seed-owner.sh` -> `services/mailox-db/main.py` | `/opt/mailox/bin/seed-owner.sh` | [Seed Owner Runbook](./runbooks/seed-owner.md) |
| Migrate PG 16.16 -> Neon PG 18.7 | `neon` CLI, `pg_dump` / `pg_restore` (v18), `deploy.sh` | `/opt/mailox/bin/deploy.sh` | [Migrate to Neon Runbook](./runbooks/migrate-to-neon.md) |

---

## 7. Related Documentation

- [Run Migrations Runbook](./runbooks/run-migrations.md)
- [Seed Owner Runbook](./runbooks/seed-owner.md)
- [Migrate to Neon Runbook](./runbooks/migrate-to-neon.md)
- [Architecture Overview](../architecture/overview.md)
- [Network Architecture](../architecture/network.md)
- [Server & OCI Resource Naming](../architecture/servers.md)
- [Deployment Architecture](../deployment/README.md)
- [services/mailox-db/README.md](../../services/mailox-db/README.md)
