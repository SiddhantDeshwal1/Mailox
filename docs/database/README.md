# Mailox Database Architecture (`services/mailox-db`)

This document covers the PostgreSQL 16 Alpine deployment, external native OS MongoDB + GridFS datastore (`mongod.service`), RAM-backed secret handling, forward-only migrations, and idempotent owner seeding implemented in `services/mailox-db`.

## 1. PostgreSQL 16 Alpine Quadlet Architecture

Mailox runs **PostgreSQL 16 Alpine** (`postgres:16-alpine`) as a rootless Podman Quadlet service (`mailox-postgres`) on `alpha-home-01`.

- **Internal-only networking**: `mailox-postgres` attaches exclusively to the isolated `mailox-net` Podman bridge on port `5432`. Port `5432` is **never** host-published.
- **Persistent data**: Database cluster files reside on the dedicated PostgreSQL data volume/directory on the host, separated from ephemeral container state.
- **Scale-out path**: When database workloads move off `alpha-home-01`, PostgreSQL will relocate to dedicated host `alpha-db-01` inside `alpha-subnet-private-01` protected by `alpha-nsg-db-01` (see [Architecture Overview](../architecture/overview.md) and [Network Architecture](../architecture/network.md)).

### Tmpfs Password Injection (`%t/mailox-pg`)

To prevent database passwords from ever being written to persistent disk or `.env` files:

1. **`ExecStartPre`**: Before `mailox-postgres` starts, systemd creates the runtime tmpfs directory `%t/mailox-pg` (`$XDG_RUNTIME_DIR/mailox-pg`, RAM-backed `tmpfs` with `0700` permissions) and populates the transient password file (`0600`) fetched in RAM from `alpha-vault-01`.
2. **Container bootstrap / startup**: `mailox-postgres` reads the password file from the mounted `%t/mailox-pg` tmpfs path via `POSTGRES_PASSWORD_FILE` (or equivalent runtime secret path).
3. **`ExecStartPost`**: Immediately after `mailox-postgres` becomes ready, systemd cleans up and removes the transient password artifact from `%t/mailox-pg` so credentials are not left lingering even in runtime tmpfs.

---

## 2. Explicit Database Password Naming Rule

All Mailox secrets in `alpha-vault-01` follow the [Server & OCI Resource Naming Standards](../architecture/servers.md):

- **Canonical PostgreSQL password secret**: `alpha-home-01-mailox-postgres-password`
- **Canonical MongoDB password secret**: `alpha-home-01-mailox-mongodb-password` (conditional on `GMAIL_SYNC_ENABLED=true`)
- **Explicit technology requirement**: The database technology (`postgres`, `mongodb`) **must** be explicitly named. Never use generic names such as `*-database-password` or abbreviated names such as `*-pass`.
- **Mailox-only scope**: All secrets must be prefixed with `alpha-home-01-mailox-*`.
- **No encoded versions**: Never append `-v1`, `-v2`, or timestamps to the secret name.
- **Frontend isolation**: `mailox-web` must never receive `alpha-home-01-mailox-postgres-password` or any database credentials.

---

## 3. Forward-Only SQL Migrations (`services/mailox-db/main.py` & `mailox-db-migrate`)

Schema changes are managed by `services/mailox-db/main.py` and executed inside the `mailox-db-migrate` container on `mailox-net`.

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

## 5. External MongoDB + GridFS Store (Outside Podman Scope)

Mail payloads, normalized threads, Gmail sync watermarks, and GridFS attachments reside in **MongoDB** (`mailox_mail` database), operated as a native OS service (`mongod.service`) outside Podman on `alpha-home-01` (or an external `mongodb+srv://` cluster via `MONGODB_URL_OVERRIDE`):

- **Provisioning**: Managed via the Ansible `mongodb` role (`deploy/ansible/roles/mongodb/`, gated by `mongodb_host_install_enabled: "false"` by default).
- **Security**: `SCRAM-SHA-256` authentication is enforced (`security.authorization: enabled`), `mongod` binds strictly to `127.0.0.1` + the Podman bridge/private gateway IP (never `0.0.0.0`), and `firewalld` limits TCP `27017` strictly to Podman/trusted CIDRs.
- **Container connectivity**: `mailox-backend`, `mailox-mail-worker`, and `mailox-db-migrate` connect via `--add-host=host.containers.internal:host-gateway` using the `MONGODB_URL` derived at deploy time by `scripts/authentication/fetch-oci-secrets.py`.
- **Index migrations (`migrate-mongo`)**: When `GMAIL_SYNC_ENABLED=true`, `scripts/deployment/deploy.sh` runs `mailox-db-migrate migrate-mongo` to ensure MongoDB collection schemas and indexes exist idempotently.

---

## 6. Operational Scripts & Runbooks

Ansible syncs runtime scripts from `scripts/database/` onto `alpha-home-01` under `/opt/mailox/bin/`.

| Task | Repo Script / Entrypoint | Host Path (`alpha-home-01`) | Runbook |
| --- | --- | --- | --- |
| Apply forward-only migrations | `scripts/database/run-migrations.sh` -> `services/mailox-db/main.py` | `/opt/mailox/bin/run-migrations.sh` | [Run Migrations Runbook](./runbooks/run-migrations.md) |
| Seed initial owner (`$argon2id$`) | `scripts/database/seed-owner.sh` -> `services/mailox-db/main.py` | `/opt/mailox/bin/seed-owner.sh` | [Seed Owner Runbook](./runbooks/seed-owner.md) |

---

## 7. Related Documentation

- [Run Migrations Runbook](./runbooks/run-migrations.md)
- [Seed Owner Runbook](./runbooks/seed-owner.md)
- [Architecture Overview](../architecture/overview.md)
- [Network Architecture](../architecture/network.md)
- [Server & OCI Resource Naming](../architecture/servers.md)
- [Deployment Architecture](../deployment/README.md)
- [services/mailox-db/README.md](../../services/mailox-db/README.md)
