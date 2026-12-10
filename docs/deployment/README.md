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

    Deploy --> Secrets["RAM-only secret fetch from alpha-vault-01<br/>(mailox-web stays 100% secret-free)"]
    Secrets --> RoleRot["Live PostgreSQL role password rotation"]
    RoleRot --> Migrate["Advisory-locked forward-only migrations (0001..0003)"]
    Migrate --> Candidate["Start candidate containers<br/>mailox-backend: 127.0.0.1:18200<br/>mailox-web: 127.0.0.1:13002"]
    Candidate --> Probe["healthcheck.sh synthetic probe"]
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

1. **RAM-only secret injection & encrypted Ansible host config**:
   - Ansible renders non-secret host config and encrypted `deploy/ansible/group_vars/all/vault.yml` values (such as `vault_google_client_id` for `GOOGLE_CLIENT_ID`, kept out of public Git via `.gitignore`) into `/opt/mailox/env/prod.env` on `alpha-home-01`.
   - `deploy.sh` / `fetch-oci-secrets.py` reads `alpha-home-01-mailox-*` secrets (including `alpha-home-01-mailox-postgres-password`, `alpha-home-01-mailox-web-login-client-secret` for `GOOGLE_CLIENT_SECRET`, and `alpha-home-01-mailox-resend-api-key`) from `alpha-vault-01` strictly into RAM/tmpfs (`%t/mailox-pg` or RAM-backed `backend.env` / `worker.env` / `migrate.env`), combined with `/opt/mailox/env/prod.env` for `mailox-backend` and `mailox-outbox-worker`.
   - **Never** writes OCI Vault secrets to persistent `.env` files on disk.
   - **`mailox-web` stays 100% secret-free**: no Vault, database, OAuth, or signing secrets are ever injected into `mailox-web`.
2. **Live PostgreSQL role password rotation**:
   - Synchronizes/rotates PostgreSQL role credentials inside `mailox-postgres` to match `alpha-vault-01` without restarting `mailox-postgres` or dropping active sessions unnecessarily.
3. **Advisory-locked forward-only migrations**:
   - Runs `mailox-db-migrate` (`services/mailox-db/main.py`) on `mailox-net` under a PostgreSQL advisory lock to apply any pending `0001..0003`+ SQL migrations.
4. **Candidate ports (`18200` / `13002`)**:
   - Launches candidate instances on loopback ports **`127.0.0.1:18200`** (`mailox-backend`) and **`127.0.0.1:13002`** (`mailox-web`) while active production containers continue serving **`127.0.0.1:8200`** and **`127.0.0.1:3002`**.
5. **Synthetic probe (`healthcheck.sh`)**:
   - Runs `/opt/mailox/bin/healthcheck.sh` (`scripts/deployment/healthcheck.sh`) against candidate ports `18200` and `13002`, executing health endpoints plus a **synthetic probe** verifying API + UI + database readiness.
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
