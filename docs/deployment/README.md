# Mailox Deployment Architecture

Mailox uses a **pull-based, health-gated, same-origin rollout lifecycle** on `alpha-home-01` with zero VPS SSH secrets stored in GitHub CI.

> [!NOTE]
> Ansible provisions the host systemd/Podman units and syncs runtime operational scripts from `scripts/deployment/` and `scripts/database/` onto `alpha-home-01` under **`/opt/mailox/bin/`**.

## 1. Rollout Lifecycle Overview

```mermaid
flowchart TD
    Timer["systemd 2m Timer"] --> PullDeploy["scripts/deployment/pull-deploy.sh<br/>(/opt/mailox/bin/pull-deploy.sh)"]
    PullDeploy -->|"Instance Principal read"| Vault["alpha-vault-01: versions.json"]
    Vault --> Parity{"3-image org.opencontainers.image.revision<br/>parity & new revision?"}
    Parity -->|"No / Already active"| Done["No-op exit 0"]
    Parity -->|"Yes"| Deploy["scripts/deployment/deploy.sh<br/>(/opt/mailox/bin/deploy.sh)"]

    Deploy --> Secrets["RAM-only secret fetch from alpha-vault-01<br/>(POSTGRES_CLOUD_ENABLED split; mailox-web secret-free)"]
    Secrets --> RoleRot["Local PG role sync (when POSTGRES_CLOUD_ENABLED=false)"]
    RoleRot --> Migrate["Advisory-locked forward-only migrations (0001..0003+)<br/>(mailox_migrate direct TLS :5432 when cloud enabled)"]
    Migrate --> Candidate["Start candidate containers<br/>mailox-backend: 127.0.0.1:18200<br/>mailox-web: 127.0.0.1:13002"]
    Candidate --> Probe["healthcheck.sh synthetic probe (/healthz DB check)"]
    Probe -->|"Pass"| Cutover["Cut over to 127.0.0.1:8200 & 127.0.0.1:3002<br/>Verify Caddy same-origin mailox.me"]
    Probe -->|"Fail"| AutoRollback["Automatic rollback / abort candidate<br/>Active 8200 & 3002 remain healthy"]
```

---

## 2. OCI Vault `versions.json` Polling & 3-Image Parity (`pull-deploy.sh`)

Every **2 minutes**, a systemd timer on `alpha-home-01` invokes `/opt/mailox/bin/pull-deploy.sh` (`scripts/deployment/pull-deploy.sh`):

1. **Vault manifest fetch**: Authenticates via OCI Instance Principals (`alpha-dg-instances-01` + `alpha-policy-vault-read-01`) to read the `versions.json` secret from `alpha-vault-01`.
2. **Revision check**: Compares the target revision declared in `versions.json` against the currently deployed active revision.
3. **3-image `org.opencontainers.image.revision` parity**: Pulls/inspects the 3 release-coupled Mailox container images (`mailox-web`, `mailox-backend`, `mailox-db-migrate`) and verifies that all 3 carry the **exact same `org.opencontainers.image.revision` OCI label** (matching the target Git commit SHA). If any image is missing or mismatched, `pull-deploy.sh` refuses to roll out a skewed release.

---

## 3. Health-Gated RAM-Injected Deployment (`deploy.sh`)

Once `pull-deploy.sh` validates parity (or when an operator triggers deployment manually), `/opt/mailox/bin/deploy.sh` (`scripts/deployment/deploy.sh`) executes the following phases:

1. **RAM-only secret injection & encrypted Ansible host config (`POSTGRES_CLOUD_ENABLED` split)**:
   - Ansible renders non-secret host config and encrypted `deploy/ansible/group_vars/all/vault.yml` values (such as `vault_google_client_id` for `GOOGLE_CLIENT_ID`, kept out of public Git via `.gitignore`) into `/opt/mailox/env/prod.env` on `alpha-home-01`.
   - When **`POSTGRES_CLOUD_ENABLED=true`**, `fetch-oci-secrets.py` injects Neon PostgreSQL 18.7 (`alpha-home-01-mailox-postgres` / `tiny-shadow-23142660` in `aws-ap-southeast-1`) least-privilege credentials over outbound TLS (`:5432`, `sslmode=require`): `alpha-home-01-mailox-neon-app-postgres-password` (`mailox_app` `-pooler` endpoint) into RAM-only `backend.env` and `worker.env`, and `alpha-home-01-mailox-neon-migrate-postgres-password` (`mailox_migrate` direct endpoint) into RAM-only `migrate.env`. `alpha-home-01-mailox-neon-owner-postgres-password` (`mailox_owner`) and DataOps read-only `alpha-home-01-mailox-neon-backup-postgres-password` (`mailox_backup`) are never injected into runtime application containers.
   - When **`POSTGRES_CLOUD_ENABLED=false`** (local transition / rollback path, retained until the Phase 4 hold closes), `fetch-oci-secrets.py` injects `alpha-home-01-mailox-postgres-password` into `%t/mailox-pg` and `backend.env` / `worker.env` / `migrate.env` targeting local `mailox-postgres:5432`.
   - Additional Vault secrets (`alpha-home-01-mailox-web-login-client-secret`, `alpha-home-01-mailox-resend-api-key`, conditional `alpha-home-01-mailox-mongodb-password` / `alpha-home-01-mailox-oauth-encryption-key`) are likewise written strictly into RAM-backed env files alongside `/opt/mailox/env/prod.env`.
   - **Never** writes OCI Vault secrets to persistent `.env` files on disk.
   - **`mailox-web` stays 100% secret-free**: no Vault, database, OAuth, or signing secrets are ever injected into `mailox-web`.
2. **Local PostgreSQL role password rotation (`POSTGRES_CLOUD_ENABLED=false` only)**:
   - When running the local `mailox-postgres` Quadlet, synchronizes/rotates PostgreSQL role credentials inside `mailox-postgres` to match `alpha-vault-01` without restarting `mailox-postgres` or dropping active sessions unnecessarily. When `POSTGRES_CLOUD_ENABLED=true`, Neon manages role credentials (`mailox_owner`, `mailox_migrate`, `mailox_app`, `mailox_backup`) externally over TLS (`:5432`, `sslmode=require`).
3. **Advisory-locked forward-only migrations & DataOps backup posture**:
   - Runs `mailox-db-migrate` (`services/mailox-db/main.py`) on `mailox-net` under a PostgreSQL advisory lock to apply any pending `0001..0003`+ SQL migrations (using the direct `mailox_migrate` endpoint with `sslmode=require` when `POSTGRES_CLOUD_ENABLED=true`).
   - External DataOps backup tooling connects separately over TLS (`:5432`, `sslmode=require`) using the read-only **`mailox_backup`** role (`alpha-home-01-mailox-neon-backup-postgres-password`).
   - **MongoDB / Atlas future design preserved**: Conditional `migrate-mongo` (`services/mailox-db/mongo_indexes.py` for `mailox_mail` and GridFS `mail_attachment_blobs`, paired with `AesGcmTokenCipher`) remains inactive on `alpha-home-01` today (`GMAIL_SYNC_ENABLED=false`) and will target **MongoDB Atlas** (`mongodb+srv://` via `MONGODB_URL_OVERRIDE`) when `GMAIL_SYNC_ENABLED=true` is enabled.
4. **Candidate ports (`18200` / `13002`)**:
   - Launches candidate instances on loopback ports **`127.0.0.1:18200`** (`mailox-backend`) and **`127.0.0.1:13002`** (`mailox-web`) while active production containers continue serving **`127.0.0.1:8200`** and **`127.0.0.1:3002`**.
5. **Probe separation (`/livez` vs `/healthz`) & synthetic probe (`healthcheck.sh`)**:
   - **Container liveness (`GET /livez`)**: Container `HEALTHCHECK` probes target `/livez`, which returns HTTP `200` without querying PostgreSQL or MongoDB so periodic container liveness checks never wake an auto-suspended Neon compute (paired with `DB_POOL_MIN_SIZE=0`, `DB_POOL_MAX_IDLE_SECONDS=60`, and `OUTBOX_WORKER_MAX_IDLE_SECONDS=360`).
   - **Readiness & deploy gate (`GET /healthz` + `healthcheck.sh`)**: Runs `/opt/mailox/bin/healthcheck.sh` (`scripts/deployment/healthcheck.sh`) against candidate ports `18200` and `13002`, querying `/healthz` (`SELECT 1` against PostgreSQL, plus MongoDB `mailox_mail` when `GMAIL_SYNC_ENABLED=true`) and executing a **synthetic probe** verifying API + UI + database readiness.
6. **Same-origin cutover & automatic rollback**:
   - Only after `healthcheck.sh` passes does `deploy.sh` promote the new revision onto production ports `127.0.0.1:8200` and `127.0.0.1:3002` behind Caddy (`mailox.me/healthz`, `mailox.me/api/v1/*`, UI).
   - If any phase fails (candidate health check, synthetic probe, role rotation, or post-cutover verification), `deploy.sh` aborts/cleans up candidate containers and automatically rolls back to the previous known-good revision.

### Authentication & Transactional Email Runtime

- **`/login` Experience:** Serves unified **Sign in** and **Sign up** tabs alongside **Google OAuth** (`GOOGLE_CLIENT_ID` via `/opt/mailox/env/prod.env` from encrypted `deploy/ansible/group_vars/all/vault.yml`, paired with `GOOGLE_CLIENT_SECRET` from `alpha-vault-01`).
- **Resend Emails:** `mailox-outbox-worker` sends OTP signup codes from `Mailox <no-reply@mailox.me>` and formatted welcome emails with product feature highlights from `Mailox <welcome-no-reply@mailox.me>`.

---

## 4. Runbooks & Related Documentation

- [Deploy Service Runbook](./runbooks/deploy-service.md) — Automated 2-minute polling and manual deployment procedure.
- [Rollback Service Runbook](./runbooks/rollback-service.md) — Automatic rollback behavior and manual rollback steps.
- [Architecture Overview](../architecture/overview.md) — System topology and Alpha Infrastructure layout.
- [Network Architecture](../architecture/network.md) — Caddy same-origin routing and `mailox-net` isolation.
- [Database Documentation](../database/README.md) — PostgreSQL Quadlet, `%t/mailox-pg` tmpfs, and forward-only migrations.
