# Runbook: Deploy Mailox Service

This runbook covers how Mailox deployments execute automatically via the 2-minute `pull-deploy.sh` poller and how an operator runs or monitors `/opt/mailox/bin/deploy.sh` (`scripts/deployment/deploy.sh`) on `alpha-home-01`.

> [!NOTE]
> Ansible syncs runtime deployment and database scripts to **`/opt/mailox/bin/`** on `alpha-home-01`. Always invoke `/opt/mailox/bin/*.sh` in production so host-synced wrappers and unit conventions are used.

## 1. Preconditions

1. All 3 release-coupled container images (`mailox-web`, `mailox-backend`, `mailox-db-migrate`) have been built and pushed to GHCR with matching **`org.opencontainers.image.revision`** labels.
2. `versions.json` in `alpha-vault-01` has been updated with the target revision (for automated `pull-deploy.sh` rollouts).
3. `alpha-home-01` has valid Instance Principal access (`alpha-dg-instances-01` + `alpha-policy-vault-read-01`) to `alpha-vault-01`.
4. `mailox-postgres` is healthy on `mailox-net` (port `5432`, internal-only).

## 2. Automated Rollout (`pull-deploy.sh`, Every 2 Minutes)

In normal operation, no SSH or manual trigger is required:

1. Every 2 minutes, the systemd timer executes `/opt/mailox/bin/pull-deploy.sh` (`scripts/deployment/pull-deploy.sh`).
2. `pull-deploy.sh` reads `versions.json` from `alpha-vault-01`.
3. If the target revision differs from the active revision, `pull-deploy.sh` pulls the 3 images and verifies **3-image `org.opencontainers.image.revision` parity**.
4. Once parity is confirmed, `pull-deploy.sh` invokes `/opt/mailox/bin/deploy.sh`.

To inspect recent automated poll/deploy activity on `alpha-home-01`:

```bash
journalctl --user -u mailox-pull-deploy.service -n 100 --no-pager
```

## 3. Manual Deployment Procedure (`deploy.sh`)

Use this procedure when triggering or re-running a deployment manually on `alpha-home-01`:

### Step 1: Verify Current Production State

```bash
/opt/mailox/bin/healthcheck.sh
podman ps --format "table {{.Names}}\t{{.Image}}\t{{.Status}}"
```

### Step 2: Run `deploy.sh`

Execute the Ansible-synced deployment script (corresponding to `scripts/deployment/deploy.sh`):

```bash
/opt/mailox/bin/deploy.sh
```

`deploy.sh` performs these gated phases in order:

1. **RAM-only secret retrieval**: Fetches `alpha-home-01-mailox-*` secrets from `alpha-vault-01` (including `alpha-home-01-mailox-postgres-password`) into memory/tmpfs. **`mailox-web` receives zero secrets.**
2. **3-image `org.opencontainers.image.revision` parity check**: Confirms `mailox-web`, `mailox-backend`, and `mailox-db-migrate` all match the exact target revision SHA.
3. **Live role password rotation**: Synchronizes PostgreSQL role credentials in `mailox-postgres` with `alpha-vault-01` live without disrupting active service.
4. **Forward-only migrations**: Executes `mailox-db-migrate` (`services/mailox-db/main.py`) under PostgreSQL advisory lock (`0001..0003`+).
5. **Candidate deployment (`18200` / `13002`)**: Starts candidate `mailox-backend` on `127.0.0.1:18200` and candidate `mailox-web` on `127.0.0.1:13002`.
6. **Health gate & synthetic probe**: Runs `/opt/mailox/bin/healthcheck.sh` against candidate ports `18200` and `13002`, including the synthetic end-to-end probe.
7. **Production cutover**: Promotes the validated build to `127.0.0.1:8200` (`mailox-backend`) and `127.0.0.1:3002` (`mailox-web`) behind Caddy (`mailox.me`).

## 4. Verification

After `deploy.sh` exits `0`:

1. Verify `healthcheck.sh` passes against local production ports and public same-origin Caddy endpoints:

```bash
/opt/mailox/bin/healthcheck.sh
curl -fsS https://mailox.me/healthz
```

2. Verify `org.opencontainers.image.revision` parity across running containers:

```bash
podman inspect mailox-web mailox-backend \
  --format '{{.Name}} -> {{index .Config.Labels "org.opencontainers.image.revision"}}'
```

3. Verify `mailox-postgres` port `5432` remains internal-only (`mailox-net`) and is **not** host-published:

```bash
podman port mailox-postgres
```

(Expected output: empty.)

## 5. Failure Handling

- If candidate startup, live role rotation, migrations, or `healthcheck.sh` synthetic probe fails **before cutover**, `deploy.sh` tears down candidate containers on `18200`/`13002` and leaves production traffic on `8200`/`3002` unaffected.
- If post-cutover verification fails, `deploy.sh` triggers automatic rollback to the previous known-good revision.
- If a post-deploy issue requires manual intervention, follow the [Rollback Service Runbook](./rollback-service.md).

## 6. Related Documentation

- [Deployment Architecture](../README.md)
- [Rollback Service Runbook](./rollback-service.md)
- [Run Migrations Runbook](../../database/runbooks/run-migrations.md)
- [Network Architecture](../../architecture/network.md)
