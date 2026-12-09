# Runbook: Seed Owner Account

This runbook explains how to provision the initial Mailox owner account safely and idempotently using `scripts/database/*.sh` and `services/mailox-db/main.py`.

## 1. Security & Idempotency Guarantees

- **`$argon2id$` password hashing**: `services/mailox-db/main.py` hashes the owner password using Argon2id (`$argon2id$`) before writing to PostgreSQL. Plaintext passwords are never stored or logged.
- **Non-overwriting behavior**: `seed-owner` checks whether an owner account already exists. If present, it logs a skip/no-op message and **never overwrites** existing credentials, roles, or profile data.
- **RAM-only secret handling**: Database credentials (`alpha-home-01-mailox-postgres-password`) and initial owner seed credentials are injected in memory only — never written to `.env` files on disk and never exposed to `mailox-web`.

## 2. Preconditions

1. `mailox-postgres` is running and healthy on `mailox-net`.
2. Forward-only migrations (`0001..0003`) have already been applied ([Run Migrations Runbook](./run-migrations.md)).
3. Host `alpha-home-01` has runtime scripts synced to `/opt/mailox/bin/` via Ansible (or you are executing from `scripts/database/` in a local environment).

## 3. Procedure

### Production (`alpha-home-01`)

Invoke the synced wrapper script from `/opt/mailox/bin/` (corresponding to `scripts/database/seed-owner.sh`):

```bash
/opt/mailox/bin/seed-owner.sh
```

What the wrapper performs:

1. Loads `alpha-home-01-mailox-postgres-password` and owner bootstrap inputs into RAM from `alpha-vault-01` (without echoing secrets to stdout/stderr).
2. Runs `mailox-db-migrate` / `services/mailox-db/main.py` on `mailox-net` in `seed-owner` mode.
3. Checks if an owner user already exists:
   - **If absent**: hashes the initial password with `$argon2id$` and inserts the owner record.
   - **If present**: exits cleanly (`0`) without modifying the existing owner record.

### Local / Repository Checkout

When running from the repository:

```bash
./scripts/database/seed-owner.sh
```

Or invoking `services/mailox-db/main.py` directly with runtime environment variables supplied in memory:

```bash
python3 services/mailox-db/main.py seed-owner
```

## 4. Verification

1. Confirm exit status `0`.
2. Verify in PostgreSQL that an owner record exists and its stored password hash begins with `$argon2id$` (never print or inspect full hashes unnecessarily, and never log credentials):

```bash
podman exec mailox-postgres psql -U postgres -d mailox -c \
  "SELECT id, email, left(password_hash, 10) AS hash_prefix, created_at FROM users WHERE role = 'owner';"
```

Expected `hash_prefix`: `$argon2id$`.

3. Re-running `/opt/mailox/bin/seed-owner.sh` a second time must exit `0` and leave `password_hash` and `updated_at` unchanged.

## 5. Troubleshooting

| Symptom | Cause | Resolution |
| --- | --- | --- |
| Relation/table does not exist | Migrations (`0001..0003`) have not been applied yet | Execute [Run Migrations Runbook](./run-migrations.md) first, then re-run `seed-owner`. |
| Owner login fails after re-running `seed-owner` | `seed-owner` is intentionally non-overwriting and preserved the original owner password | Expected behavior: `seed-owner` never resets existing owner passwords. Use an authenticated password-change flow rather than `seed-owner`. |
| Vault read or DB auth failure | Missing Instance Principal permissions or mismatch with `alpha-home-01-mailox-postgres-password` | Verify `alpha-dg-instances-01` / `alpha-policy-vault-read-01` and confirm `alpha-home-01-mailox-postgres-password` in `alpha-vault-01`. |

## 6. Related Documentation

- [Database Architecture](../README.md)
- [Run Migrations Runbook](./run-migrations.md)
- [Architecture Overview](../../architecture/overview.md)
- [Deployment Architecture](../../deployment/README.md)
