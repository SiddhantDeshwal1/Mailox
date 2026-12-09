# Runbook: Rollback Mailox Service

This runbook documents automatic rollback behavior during `scripts/deployment/deploy.sh` and the manual rollback procedure on `alpha-home-01`.

## 1. Automatic Rollback Behavior

During any automated (`pull-deploy.sh`) or manual (`deploy.sh`) rollout:

- **Pre-cutover failure (candidate gate)**: If live role password rotation, advisory-locked migrations, candidate startup (`127.0.0.1:18200` / `127.0.0.1:13002`), or the `healthcheck.sh` synthetic probe fails, `deploy.sh` aborts immediately and cleans up the candidate containers. Active production services on `127.0.0.1:8200` and `127.0.0.1:3002` remain untouched.
- **Post-cutover failure**: If final verification on `8200`/`3002` fails after swapping from candidate slots, `deploy.sh` automatically restores the previously recorded known-good image revisions and re-runs `healthcheck.sh`.

## 2. Critical Caveats Before Manual Rollback

> [!WARNING]
> **Pause the 2-minute `pull-deploy.sh` timer first.** If you roll back locally without pausing the timer or updating `versions.json` in `alpha-vault-01`, `pull-deploy.sh` will detect a mismatch and re-deploy the bad revision within 2 minutes.

> [!CAUTION]
> **Database migrations (`0001..0003`+) are forward-only.** Rolling back `mailox-web` and `mailox-backend` does **not** revert PostgreSQL schema changes. Before rolling back, confirm the target application revision is compatible with the current database schema (or restore a database backup from `alpha-bucket-backup-01` / apply a forward-only corrective migration).

## 3. Manual Rollback Procedure (`alpha-home-01`)

### Step 1: Pause `pull-deploy.sh` Polling

Stop the 2-minute polling timer so automated deployments do not overwrite your manual rollback:

```bash
systemctl --user stop mailox-pull-deploy.timer
```

### Step 2: Identify the Last Known-Good Revision

Check locally cached Podman images and recorded previous deployment state to identify the last known-good `org.opencontainers.image.revision` across the 3 coordinated images (`mailox-web`, `mailox-backend`, `mailox-db-migrate`):

```bash
podman images --format "table {{.Repository}}\t{{.Tag}}\t{{.ID}}\t{{.CreatedAt}}"
```

### Step 3: Align `versions.json` in `alpha-vault-01` (Recommended) or Deploy Previous Revision

1. **Preferred (GitOps / Vault-aligned rollback)**: Update `versions.json` in `alpha-vault-01` to the last known-good revision SHA (keeping 3-image `org.opencontainers.image.revision` parity), then run `/opt/mailox/bin/deploy.sh` (`scripts/deployment/deploy.sh`).
2. **Immediate host rollback**: Run `/opt/mailox/bin/deploy.sh` targeting the previous known-good revision/images so it still executes RAM-only secret injection, live role verification, candidate-port (`18200`/`13002`) startup, and the `healthcheck.sh` synthetic probe before cutting back over to `8200`/`3002`.

Never inject secrets into `mailox-web` and never write secrets to persistent disk during rollback.

## 4. Post-Rollback Verification

1. Run `healthcheck.sh` (synced to `/opt/mailox/bin/healthcheck.sh`) and verify both local ports and Caddy same-origin routes:

```bash
/opt/mailox/bin/healthcheck.sh
curl -fsS https://mailox.me/healthz
```

2. Verify `org.opencontainers.image.revision` parity on active containers:

```bash
podman inspect mailox-web mailox-backend \
  --format '{{.Name}} -> {{index .Config.Labels "org.opencontainers.image.revision"}}'
```

3. Confirm `versions.json` in `alpha-vault-01` matches the rolled-back revision, then re-enable the 2-minute polling timer:

```bash
systemctl --user start mailox-pull-deploy.timer
systemctl --user status mailox-pull-deploy.timer --no-pager
```

## 5. Related Documentation

- [Deployment Architecture](../README.md)
- [Deploy Service Runbook](./deploy-service.md)
- [Run Migrations Runbook](../../database/runbooks/run-migrations.md)
- [Database Architecture](../../database/README.md)
