# Runbook: Migrate Mailox PostgreSQL to Neon (PG 16.16 -> PG 18.7)

This runbook defines the end-to-end procedure for rehearsing, cutting over, rolling back, and protecting the Mailox PostgreSQL database migration from the local `mailox-postgres` Quadlet (**PostgreSQL 16.16** / `postgres:16-alpine` on `alpha-home-01`) to **Neon PostgreSQL 18.7** (`alpha-home-01-mailox-postgres`).

> [!CAUTION]
> **Vault & RAM Only:** Never write passwords or connection URIs containing credentials to persistent disk, `.env` files, or shell history. Fetch secrets into RAM (`/dev/shm` or `$XDG_RUNTIME_DIR` / `%t`) with `0600` permissions (e.g., transient `PGPASSFILE` or `PGPASSWORD` in memory) and clean them up immediately after each step.

---

## 1. Target Neon Details & Vault Mapping

| Attribute | Value |
| --- | --- |
| **Neon Project Name** | `alpha-home-01-mailox-postgres` |
| **Neon Project ID** | `tiny-shadow-23142660` |
| **Cloud Region** | `aws-ap-southeast-1` |
| **Target Engine** | PostgreSQL `18.7` (`sslmode=require` enforced on all connections) |
| **Required Extension** | `pgcrypto` `1.4` |
| **Database Name** | `mailox` |
| **Pooled Endpoint (`-pooler`)** | `ep-weathered-bread-bipga2jv-pooler.c-5.ap-southeast-1.aws.neon.tech` |
| **Direct Endpoint** | `ep-weathered-bread-bipga2jv.c-5.ap-southeast-1.aws.neon.tech` |
| **Auto-Suspend Settings** | `DB_POOL_MIN_SIZE=0`, `DB_POOL_MAX_IDLE_SECONDS=60`, `OUTBOX_WORKER_MAX_IDLE_SECONDS=360` |
| **Probe Separation** | Container `HEALTHCHECK` -> `GET /livez` (no DB queries); readiness -> `GET /healthz` (`SELECT 1`) |

### Least-Privilege Roles & OCI Vault (`alpha-vault-01`) Secrets

| Neon Role | Endpoint Type | Purpose | OCI Vault Secret Name | Runtime Container Scope |
| --- | --- | --- | --- | --- |
| `mailox_owner` | Direct | Schema/database ownership & bootstrap | `alpha-home-01-mailox-neon-owner-postgres-password` | Never injected into containers |
| `mailox_migrate` | Direct | `mailox-db-migrate` (`pg_advisory_lock`, DDL) & `pg_restore` | `alpha-home-01-mailox-neon-migrate-postgres-password` | `mailox-db-migrate` (`migrate.env` in RAM) |
| `mailox_app` | Pooled (`-pooler`) | Runtime read/write application queries | `alpha-home-01-mailox-neon-app-postgres-password` | `mailox-backend`, `mailox-outbox-worker` (`backend.env`, `worker.env` in RAM) |
| `mailox_backup` | Direct | DataOps read-only logical dumps & audits | `alpha-home-01-mailox-neon-backup-postgres-password` | Never injected into Mailox containers |

> [!NOTE]
> The local Quadlet credential `alpha-home-01-mailox-postgres-password` and the `mailox-postgres-data` Podman volume are retained during the Phase 4 hold period to preserve instant local rollback (`POSTGRES_CLOUD_ENABLED=false`). `mailox-web` remains 100% secret-free at all times.

---

## 2. Preconditions (Before Any Stage)

1. Confirm all Neon role secrets (`alpha-home-01-mailox-neon-owner-postgres-password`, `alpha-home-01-mailox-neon-migrate-postgres-password`, `alpha-home-01-mailox-neon-app-postgres-password`, `alpha-home-01-mailox-neon-backup-postgres-password`) exist in `alpha-vault-01`, and run the non-secret-exposing checks:

   ```bash
   python3 scripts/authentication/validate-secret-names.py --manifest deploy/config/oci-secrets.json
   bash scripts/authentication/check-vault-health.sh
   ```

2. Confirm `neon` CLI is authenticated for project `tiny-shadow-23142660` (`alpha-home-01-mailox-postgres`) and **PostgreSQL 18** client tools (`pg_dump` / `pg_restore` / `psql` v18.x, either host-installed or via a `postgres:18-alpine` container) are available. Always dump PG 16.16 using PG 18 `pg_dump` so the archive matches the target PG 18.7 `pg_restore`.
3. Confirm outbound TCP `5432` TLS connectivity from `alpha-home-01` to Neon (`aws-ap-southeast-1`) is permitted.
4. Prepare a RAM-only working directory under `$XDG_RUNTIME_DIR` (or `/dev/shm`) for transient dump artifacts and `0600` `PGPASSFILE` entries, and remove it immediately on completion or abort:

   ```bash
   RAM_WORK="$(mktemp -d "${XDG_RUNTIME_DIR:-/dev/shm}/mailox-neon-mig.XXXXXX")"
   chmod 0700 "$RAM_WORK"
   ```

---

## 3. Stage A — Disposable Branch Rehearsal

Stage A validates the full PG 16.16 -> PG 18.7 dump, restore, role privileges, 13-table parity, and sequence state against a disposable Neon branch without affecting production traffic.

### Step A1: Create the Disposable Rehearsal Branch

Create `rehearsal-migration` parented from `production`:

```bash
neon branches create \
  --project-id tiny-shadow-23142660 \
  --name rehearsal-migration \
  --parent production
```

Inspect the branch endpoints (direct and `-pooler`) assigned to `rehearsal-migration`:

```bash
neon branches list --project-id tiny-shadow-23142660
neon connection-string rehearsal-migration --project-id tiny-shadow-23142660 --database-name mailox --role-name mailox_migrate
```

Record the `rehearsal-migration` direct host (`REHEARSAL_DIRECT_HOST`) and pooled host (`REHEARSAL_POOLER_HOST`) in shell variables without printing passwords.

### Step A2: Verify Target Extension & Clean Rehearsal State

Connect to `rehearsal-migration` direct endpoint as `mailox_owner` (or `mailox_migrate`) with `sslmode=require` and verify `pgcrypto` `1.4` is installed:

```bash
psql "host=${REHEARSAL_DIRECT_HOST} port=5432 dbname=mailox user=mailox_owner sslmode=require" \
  -c "SELECT extname, extversion FROM pg_extension WHERE extname = 'pgcrypto';"
```

If `rehearsal-migration` inherited existing objects from `production`, reset the `public` schema cleanly before testing a full restore from `mailox-postgres` (only on the disposable `rehearsal-migration` branch—never on `production` during live traffic):

```bash
psql "host=${REHEARSAL_DIRECT_HOST} port=5432 dbname=mailox user=mailox_owner sslmode=require" \
  -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public AUTHORIZATION mailox_owner; GRANT USAGE ON SCHEMA public TO mailox_migrate, mailox_app, mailox_backup;"
```

### Step A3: Dump Live `mailox-postgres` (PG 16.16) Using PG 18 `pg_dump`

Create a custom-format logical dump from the running `mailox-postgres` container on `alpha-home-01` using PG 18 `pg_dump` (`--format=custom --no-owner --no-privileges`), writing into RAM (`$RAM_WORK/mailox_rehearsal.dump`):

```bash
podman run --rm --network container:mailox-postgres \
  -v "${RAM_WORK}:/dump:Z" \
  docker.io/library/postgres:18-alpine \
  pg_dump \
    --host=127.0.0.1 \
    --port=5432 \
    --username=mailox \
    --dbname=mailox \
    --format=custom \
    --no-owner \
    --no-privileges \
    --file=/dump/mailox_rehearsal.dump
```

> [!NOTE]
> If `mailox-postgres` requires a password over TCP `127.0.0.1`, mount a transient `0600` `.pgpass` inside `${RAM_WORK}` populated in RAM from `alpha-home-01-mailox-postgres-password` (`PGPASSFILE=/dump/.pgpass`) and delete it immediately after `pg_dump`.

### Step A4: Restore into `rehearsal-migration` as `mailox_migrate`

Restore the dump atomically using PG 18 `pg_restore --single-transaction` as `mailox_migrate` against `REHEARSAL_DIRECT_HOST` with `sslmode=require`:

```bash
PGSSLMODE=require pg_restore \
  --host="${REHEARSAL_DIRECT_HOST}" \
  --port=5432 \
  --username=mailox_migrate \
  --dbname=mailox \
  --single-transaction \
  --no-owner \
  --no-privileges \
  --exit-on-error \
  "${RAM_WORK}/mailox_rehearsal.dump"
```

> [!NOTE]
> `mailox_migrate` has `USAGE, CREATE ON SCHEMA public` on the provisioned `mailox` database. When restoring into a **brand-new isolated database** created with `owner_name: mailox_owner` (such as a DataOps isolated restore verification DB), run `pg_restore` as `mailox_owner` (or grant `USAGE, CREATE ON SCHEMA public TO mailox_migrate` beforehand).

After restore, ensure least-privilege grants on all restored tables and sequences are active for `mailox_app` (read/write DML + sequence `USAGE, SELECT`) and `mailox_backup` (read-only `SELECT` on tables/views and sequences) so `--no-owner --no-privileges` does not leave runtime or DataOps roles without table access.

### Step A5: 13-Table Parity & Sequence Check

Verify all **13 tables** exist and compare row counts and `schema_migrations` checksums between source `mailox-postgres` (16.16) and `rehearsal-migration` (18.7):

1. `schema_migrations`
2. `organizations`
3. `workspaces`
4. `users`
5. `workspace_members`
6. `user_credentials`
7. `refresh_sessions`
8. `signup_challenges`
9. `oauth_identities`
10. `oauth_states`
11. `auth_exchange_codes`
12. `email_outbox`
13. `login_challenges`

Run the parity query on both source and `rehearsal-migration`:

```sql
SELECT table_name,
       (xpath('/row/cnt/text()', xml_count))[1]::text::int AS row_count
FROM (
  SELECT table_name,
         query_to_xml(format('SELECT count(*) AS cnt FROM %I.%I', table_schema, table_name), false, true, '') AS xml_count
  FROM information_schema.tables
  WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
) t
ORDER BY table_name;
```

Also verify migration state and sequence positions on both sides:

```sql
SELECT version, checksum, applied_at
FROM schema_migrations
ORDER BY version;

SELECT schemaname, sequencename, last_value
FROM pg_sequences
WHERE schemaname = 'public'
ORDER BY sequencename;
```

Confirm:
- Exactly 13 base tables are present in `public`.
- Row counts match between live `mailox-postgres` and `rehearsal-migration` (accounting only for live writes that occurred after `pg_dump` started).
- Every `schema_migrations` version (`0001`..`0005`+) and SHA-256 `checksum` matches identically.
- Every sequence `last_value` in `pg_sequences` matches (`>=` source `last_value`).

### Step A6: Pooled `mailox_app` & Direct `mailox_backup` Verification

1. **Pooled runtime check (`mailox_app` over `-pooler`)**:
   - Connect to `REHEARSAL_POOLER_HOST:5432` as `mailox_app` (`sslmode=require`).
   - Run `SELECT 1;`, `SELECT count(*) FROM users;`, `SELECT count(*) FROM email_outbox;`.
   - Confirm DDL is rejected (`CREATE TABLE _probe_ddl (id int);` must fail with `permission denied`).
2. **Direct read-only check (`mailox_backup` over direct endpoint)**:
   - Connect to `REHEARSAL_DIRECT_HOST:5432` as `mailox_backup` (`sslmode=require`).
   - Run `SELECT count(*) FROM schema_migrations;` and verify `pg_dump --schema-only` succeeds.
   - Confirm writes fail (`INSERT` / `DELETE` / `CREATE` must fail with `permission denied`).

### Step A7: Clean Up Disposable Branch & RAM Dump

Once all Stage A checks pass:

```bash
neon branches delete rehearsal-migration --project-id tiny-shadow-23142660
rm -rf "$RAM_WORK"
```

---

## 4. Stage B — Approved Production Cutover

Stage B switches production on `alpha-home-01` from local `mailox-postgres` (`16.16`) to Neon `production` (`18.7`) with a zero-split-brain write boundary and zero duplicate outbox sends.

### Step B1: Pause Automated Deployments & Quiesce Writers

1. Pause the 2-minute auto-deploy timer so `pull-deploy.sh` does not restart containers mid-cutover:

   ```bash
   systemctl --user stop mailox-auto-deploy.timer
   ```

2. Stop `mailox-outbox-worker` and `mailox-backend` to establish a clean write boundary (no concurrent OTP, login, OAuth, or `email_outbox` mutations during dump/restore):

   ```bash
   podman stop mailox-outbox-worker mailox-backend
   ```

   Confirm neither container is running (`podman ps --format '{{.Names}} {{.Status}}'`).

### Step B2: Create Pre-Cutover Snapshot

Create a Neon pre-cutover branch on `production` before writing production data:

```bash
neon branches create \
  --project-id tiny-shadow-23142660 \
  --name "pre-cutover-$(date -u +%Y%m%d%H%M%S)" \
  --parent production
```

Keep the local `mailox-postgres-data` volume completely untouched.

### Step B3: Dump Quiesced `mailox-postgres` & Restore into Neon `production`

1. Prepare a fresh RAM workspace (`$RAM_WORK` under `$XDG_RUNTIME_DIR` or `/dev/shm`, `0700`) and verify `pgcrypto` `1.4` exists on Neon `production` (`ep-weathered-bread-bipga2jv.c-5.ap-southeast-1.aws.neon.tech`).
2. Take the authoritative PG 18 custom dump from quiesced `mailox-postgres`:

   ```bash
   podman run --rm --network container:mailox-postgres \
     -v "${RAM_WORK}:/dump:Z" \
     docker.io/library/postgres:18-alpine \
     pg_dump \
       --host=127.0.0.1 \
       --port=5432 \
       --username=mailox \
       --dbname=mailox \
       --format=custom \
       --no-owner \
       --no-privileges \
       --file=/dump/mailox_cutover.dump
   ```

3. Restore atomically into Neon `production` direct endpoint as `mailox_migrate` (filtering out pre-installed `EXTENSION pgcrypto` / `COMMENT ON EXTENSION pgcrypto` entries from the `pg_restore -l` list because `pgcrypto` `1.4` is already installed and owned by `mailox_owner`):

   ```bash
   pg_restore -l "${RAM_WORK}/mailox_cutover.dump" \
     | grep -v -E '^[0-9]+; [0-9]+ [0-9]+ (EXTENSION|COMMENT) - (EXTENSION )?pgcrypto' \
     > "${RAM_WORK}/restore.list"

   PGSSLMODE=require pg_restore \
     --host=ep-weathered-bread-bipga2jv.c-5.ap-southeast-1.aws.neon.tech \
     --port=5432 \
     --username=mailox_migrate \
     --dbname=mailox \
     --use-list="${RAM_WORK}/restore.list" \
     --single-transaction \
     --no-owner \
     --no-privileges \
     --exit-on-error \
     "${RAM_WORK}/mailox_cutover.dump"
   ```

4. Re-verify grants for `mailox_app` and `mailox_backup` on all restored tables and sequences.

### Step B4: Production Parity Verification

Run the exact 13-table row count query, `schema_migrations` SHA-256 check, and `pg_sequences` check (from [Step A5](#step-a5-13-table-parity--sequence-check)) against both quiesced `mailox-postgres` and Neon `production`:

- All 13 table counts must match **exact zero-diff** (since writers are stopped).
- `schema_migrations` versions and SHA-256 checksums must match identically.
- Sequence `last_value` values must match.
- Inspect `email_outbox` status distribution on Neon `production` (`SELECT status, count(*) FROM email_outbox GROUP BY status;`) to confirm no orphaned/in-flight duplicates exist.

Remove temporary dump files and transient `.pgpass` from RAM (`rm -rf "$RAM_WORK"`).

### Step B5: Flip `POSTGRES_CLOUD_ENABLED=true` & Deploy

1. Update Ansible configuration (`deploy/ansible/group_vars/all/main.yml`) so `postgres_cloud_enabled: "true"` is persistent across playbooks and templates, and apply/sync `/opt/mailox/env/prod.env` so `POSTGRES_CLOUD_ENABLED=true` is set on `alpha-home-01` (alongside `POSTGRES_POOLER_HOST`, `POSTGRES_DIRECT_HOST`, `POSTGRES_APP_USER=mailox_app`, `POSTGRES_MIGRATE_USER=mailox_migrate`, `POSTGRES_URL_PARAMS=sslmode=require`, `DB_POOL_MIN_SIZE=0`, `DB_POOL_MAX_IDLE_SECONDS=60`, `OUTBOX_WORKER_MAX_IDLE_SECONDS=360`).
2. Run the health-gated deployment script:

   ```bash
   POSTGRES_CLOUD_ENABLED=true /opt/mailox/bin/deploy.sh
   ```

   Verify `deploy.sh` logs:
   - Skipping `mailox-postgres.service` start and local password rotation (`local mailox-postgres-data is preserved`).
   - Fetching `alpha-home-01-mailox-neon-app-postgres-password` and `alpha-home-01-mailox-neon-migrate-postgres-password` in RAM only.
   - Running `mailox-db-migrate` against `ep-weathered-bread-bipga2jv.c-5.ap-southeast-1.aws.neon.tech` (`mailox_migrate`, `sslmode=require`).
   - Starting `mailox-backend` and `mailox-outbox-worker` against `ep-weathered-bread-bipga2jv-pooler.c-5.ap-southeast-1.aws.neon.tech` (`mailox_app`, `sslmode=require`).

3. Stop the local `mailox-postgres.service` cleanly so only Neon serves traffic while the local volume remains preserved:

   ```bash
   systemctl --user stop mailox-postgres.service
   ```

### Step B6: Verify `https://mailox.me`, Outbox Integrity & Auto-Suspend

1. Run the host healthcheck and public ingress checks:

   ```bash
   /opt/mailox/bin/healthcheck.sh
   curl -fsS http://127.0.0.1:8200/livez
   curl -fsS https://mailox.me/healthz
   ```

2. Perform live smoke verification on `https://mailox.me`:
   - **Login & OTP**: Trigger login/signup OTP and confirm challenge persistence and delivery.
   - **OAuth**: Verify OAuth login/exchange route behavior (if enabled).
   - **Outbox (zero duplicate sends)**: Confirm `mailox-outbox-worker` picks up the test `email_outbox` row, sends **exactly once** via Resend, and transitions the row cleanly to `accepted` / `delivered` without duplicate dispatches.
3. **Monitor Neon auto-suspend**: During an idle window (> 6 minutes, beyond `DB_POOL_MAX_IDLE_SECONDS=60` and `OUTBOX_WORKER_MAX_IDLE_SECONDS=360`), verify in Neon Console / `neon branches list` that compute transitions to `idle` (auto-suspended) and wakes cleanly on the next request to `https://mailox.me/healthz`.
4. **Re-enable automated deployments**:

   ```bash
   systemctl --user start mailox-auto-deploy.timer
   systemctl --user status mailox-auto-deploy.timer --no-pager
   ```

5. **Hold `mailox-postgres-data` local volume**: Leave the `mailox-postgres-data` Podman volume and `alpha-home-01-mailox-postgres-password` intact until Stage D verification passes and the Phase 4 hold window closes. Never run `podman volume rm mailox-postgres-data` during the hold period.

---

## 5. Stage C — Rollback During Hold Period

Execute Stage C if a critical regression requires reverting to local `mailox-postgres` (`16.16`) while the Phase 4 hold is still open.

> [!WARNING]
> **Write-Delta Consideration:** Any writes committed exclusively to Neon `production` after Stage B cutover will not exist in the preserved local `mailox-postgres-data` volume. Stop traffic/writers first and capture or reconcile any required delta rows before reopening `https://mailox.me`.

1. **Pause automated deployments & stop writers**:

   ```bash
   systemctl --user stop mailox-auto-deploy.timer
   podman stop mailox-outbox-worker mailox-backend
   ```

2. **Revert the cloud toggle**:
   - Set `postgres_cloud_enabled: "false"` in `deploy/ansible/group_vars/all/main.yml` and update `POSTGRES_CLOUD_ENABLED=false` in `/opt/mailox/env/prod.env`.
3. **Start local `mailox-postgres.service`**:

   ```bash
   systemctl --user start mailox-postgres.service
   systemctl --user status mailox-postgres.service --no-pager
   ```

   This mounts the preserved `mailox-postgres-data` volume and injects `alpha-home-01-mailox-postgres-password` strictly via `%t/mailox-pg` tmpfs.
4. **Deploy against local PostgreSQL & verify**:

   ```bash
   POSTGRES_CLOUD_ENABLED=false /opt/mailox/bin/deploy.sh
   /opt/mailox/bin/healthcheck.sh
   curl -fsS https://mailox.me/healthz
   ```

5. **Re-enable `mailox-auto-deploy.timer`** once local health and login/OTP/outbox checks pass:

   ```bash
   systemctl --user start mailox-auto-deploy.timer
   ```

---

## 6. Stage D — DataOps Registration & Future MongoDB Atlas Gate

### Neon DataOps Registration & Protected Status Gate

1. Register the read-only `mailox_backup` role (`ep-weathered-bread-bipga2jv.c-5.ap-southeast-1.aws.neon.tech:5432`, `dbname=mailox`, `sslmode=require`, Vault secret `alpha-home-01-mailox-neon-backup-postgres-password`) in **`/home/opc/services/dataops`**.
2. Trigger and verify the **first encrypted backup** run of `alpha-home-01-mailox-postgres` via DataOps.
3. Execute an **isolated restore test** from that encrypted DataOps artifact (into an isolated sandbox database or disposable Neon branch) and verify 13-table parity and `schema_migrations` checksums.
4. **Only after** both the first encrypted backup and isolated restore succeed:
   - Mark `alpha-home-01-mailox-postgres` as **DataOps-protected**.
   - Close the Phase 4 hold window on `mailox-postgres-data` (and remove any temporary `pre-cutover-*` Neon branch once no longer needed).

### Future MongoDB Atlas Gate (`GMAIL_SYNC_ENABLED`)

- **MongoDB + GridFS remains deferred**: Keep `GMAIL_SYNC_ENABLED=false` and `mongodb_host_install_enabled: "false"` until Gmail sync production enablement (`V1_006`) is explicitly approved.
- **Atlas enablement prerequisite**: Do **not** flip `GMAIL_SYNC_ENABLED=true` against **MongoDB Atlas** (`mongodb+srv://` via `MONGODB_URL_OVERRIDE`, using `alpha-home-01-mailox-mongodb-password` and `alpha-home-01-mailox-oauth-encryption-key`) until Atlas cluster DataOps backup and isolated restore verification passes.

---

## 7. Related Documentation

- [Database Architecture](../README.md)
- [Run Migrations Runbook](./run-migrations.md)
- [Seed Owner Runbook](./seed-owner.md)
- [Deploy Service Runbook](../../deployment/runbooks/deploy-service.md)
- [Rollback Service Runbook](../../deployment/runbooks/rollback-service.md)
- [Deployment Architecture](../../deployment/README.md)
