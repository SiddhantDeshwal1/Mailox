---
name: deploy-service
description: Deploys and operates Mailox services on Oracle VPS using Caddy reverse proxy, rootless Podman Quadlets (mailox-net, mailox-postgres), Ansible bootstrap, 2-minute pull-deploy.sh, health-gated deploy.sh, and rollbacks. Activates for deployment, reverse proxy, Quadlet, Ansible, rollout, healthcheck, or rollback tasks.
---

# Deploy Service

Handles Mailox infrastructure provisioning, pull-based and health-gated deployments, Caddy routing, Podman Quadlets, and service rollbacks.

## When to Use

Trigger this skill when tasks involve:
- Configuring or updating the Caddy reverse proxy (`deploy/caddy/`).
- Managing rootless Podman Quadlet units (`deploy/quadlet/`, including `mailox-net` and `mailox-postgres`).
- Running or updating Ansible bootstrap/deploy playbooks (`deploy/ansible/`).
- Operating the 2-minute pull deployment (`scripts/deployment/pull-deploy.sh`), health-gated deploys (`scripts/deployment/deploy.sh`), health verification (`scripts/deployment/healthcheck.sh`), or rollbacks.

If a deployment change requires adding or rotating OCI Vault credentials, activate `manage-secrets` first.

## References & Tooling

- **Docs:**
  - [docs/deployment/README.md](../../../docs/deployment/README.md)
  - Runbooks: `docs/deployment/runbooks/*.md`
- **Deployment Assets:** [deploy/](../../../deploy/) (`deploy/caddy/`, `deploy/quadlet/`, `deploy/ansible/`, `deploy/systemd/`, `deploy/config/`)
- **Scripts:**
  - `scripts/deployment/pull-deploy.sh` — 2-minute pull-based rollout runner
  - `scripts/deployment/deploy.sh` — health-gated deployment script
  - `scripts/deployment/healthcheck.sh` — service health verification
  - `scripts/authentication/check-vault-health.sh` — pre-deploy OCI Vault health gate

## Deployment Security & Naming Rules

1. **Secret-Free `mailox-web`:** Never mount OCI Vault secrets, PostgreSQL passwords, JWT secrets, or OAuth secrets into `mailox-web`.
2. **RAM-Only Secrets:** Backend and database Quadlets source secrets solely from runtime RAM (`/dev/shm` or `$XDG_RUNTIME_DIR`), never from git-tracked files or baked image layers.
3. **Network Isolation:** Only Caddy (`mailox.me` / `www.mailox.me`) is publicly exposed; `mailox-postgres` and internal backend ports remain bound to `127.0.0.1` or `mailox-net`.
4. **Host Naming:** Cloud display name equals Linux hostname (`alpha-home-01`); all Mailox resources stay lowercase with hyphens `-` and two-digit indexes (`01`, `02`).

## Step-by-Step Workflow

### 1. Pre-Deploy Checks
1. Read `docs/deployment/README.md` and the relevant runbook in `docs/deployment/runbooks/*.md`.
2. Verify OCI Vault health before deploying services that depend on runtime secrets:
   ```bash
   bash scripts/authentication/check-vault-health.sh
   ```
3. Confirm Quadlet, Caddy, and Ansible edits contain zero plaintext secrets.

### 2. Bootstrap & Configuration (Ansible / Quadlets / Caddy)
1. Update unit files in `deploy/quadlet/` (`mailox-net`, `mailox-postgres`, app containers) or `deploy/caddy/`.
2. Provision or reconcile host configuration via `deploy/ansible/` (e.g., `bootstrap.yml`).
3. Reload user systemd daemon on the host (`systemctl --user daemon-reload`) when Quadlets change.

### 3. Rollout (`pull-deploy.sh` / `deploy.sh`)
- **2-Minute Pull Rollout:** Use `scripts/deployment/pull-deploy.sh` (triggered by `mailox-auto-deploy.timer` every 2 minutes) for coordinated GHCR digest & OCI Vault version polling.
- **Health-Gated Deploy:** Run `scripts/deployment/deploy.sh` for explicit health-gated rollouts with candidate verification and automatic rollback.

### 4. Verification & Rollback
1. Verify service health immediately after deploy:
   ```bash
   bash scripts/deployment/healthcheck.sh
   ```
2. If health checks fail, follow the rollback runbook in `docs/deployment/runbooks/rollback-service.md` and re-run `scripts/deployment/healthcheck.sh`.

## Validation Checklist

Run after deployment changes:
```bash
# 1. Check Vault readiness (for secret-backed services)
bash scripts/authentication/check-vault-health.sh

# 2. Run deployment healthcheck
bash scripts/deployment/healthcheck.sh

# 3. Ensure no accidental secrets or malformed whitespace in deploy files
git diff --check
```
