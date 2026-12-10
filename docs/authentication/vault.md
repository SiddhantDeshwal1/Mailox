# Mailox OCI Vault & Instance Principal Architecture

This guide documents the Oracle Cloud Infrastructure (OCI) Vault, IAM Dynamic Group, IAM Policy, and runtime secret materialization architecture for Mailox on `alpha-home-01`.

For the overarching governance rules and naming specification, see [README.md](README.md).

---

## 1. OCI Resource Inventory & Naming

All OCI resources supporting Mailox follow the Alpha Infrastructure resource pattern `<namespace>-<resource-type>-<purpose>-<index>` (lowercase, hyphens only, two-digit zero-padded indexes):

| OCI Resource Type | Canonical Name | Purpose |
|---|---|---|
| Compute Instance | `alpha-home-01` | Primary Mailox host; OCI display name must equal Linux hostname (`/etc/hostname`) |
| VCN | `alpha-vcn-01` | Virtual Cloud Network hosting `alpha-home-01` |
| Vault | `alpha-vault-01` | OCI KMS Vault storing Mailox secrets |
| Master Encryption Key | `alpha-key-01` | AES-256 KMS key inside `alpha-vault-01` encrypting secret contents |
| Dynamic Group | `alpha-dg-instances-01` | Matches authorized compute instances (including `alpha-home-01`) for Instance Principal auth |
| IAM Policy | `alpha-policy-vault-read-01` | Grants `alpha-dg-instances-01` read-only access to Mailox Vault secret bundles |

---

## 2. IAM Dynamic Group & Least-Privilege Policy

Mailox uses **OCI Instance Principal** (`oci.auth.signers.InstancePrincipalsSecurityTokenSigner`). No static OCI user API keys, PEM files, or `~/.oci/config` profiles are placed on `alpha-home-01` or baked into container images.

### Dynamic Group (`alpha-dg-instances-01`)

Scope the dynamic group strictly to the authorized compute instance(s) or compartment:

```text
All {instance.id = 'ocid1.instance.oc1..<alpha-home-01-ocid>'}
```

*(If multiple hosts in a dedicated Mailox compartment are authorized, use `instance.compartment.id` only when that compartment contains no untrusted workloads.)*

### IAM Policy (`alpha-policy-vault-read-01`)

Grant `alpha-dg-instances-01` read-only access to Vault secret bundles and metadata, scoped to the compartment and Vault OCID:

```text
Allow dynamic-group alpha-dg-instances-01 to read secret-family in compartment <mailox-compartment> where target.vault.id = '<alpha-vault-01-ocid>'
Allow dynamic-group alpha-dg-instances-01 to read vaults in compartment <mailox-compartment> where target.vault.id = '<alpha-vault-01-ocid>'
```

**Do not** grant `manage secret-family`, `use keys`, or tenancy-wide `read all-resources` to the compute instance dynamic group. Secret creation, rotation, and deletion are performed only by authorized human operators from their workstations (see [runbooks/add-secret.md](runbooks/add-secret.md) and [runbooks/rotate-secret.md](runbooks/rotate-secret.md)).

---

## 3. Secret Manifest (`deploy/config/oci-secrets.json`)

The declarative manifest at [../../deploy/config/oci-secrets.json](../../deploy/config/oci-secrets.json) maps OCI Vault secret names in `alpha-vault-01` to target environment variables and service-specific `.env` files.

### Fetch Conditions

| Condition | Behavior | Used For |
|---|---|---|
| `always` | Required on every fetch; missing or invalid value aborts startup/deploy | `alpha-home-01-mailox-postgres-password`, `alpha-home-01-mailox-jwt-secret` |
| `when:` | Fetched only when the specified feature toggle equals the target value | `alpha-home-01-mailox-resend-api-key` (`when:RESEND_ENABLED=true`), `alpha-home-01-mailox-web-login-client-secret` (`when:GOOGLE_OAUTH_ENABLED=true`), `alpha-home-01-mailox-github-client-secret` (`when:GITHUB_OAUTH_ENABLED=true`), `alpha-home-01-mailox-hf-token` (`when:MAILOX_AI_ENABLED=true`), `alpha-home-01-mailox-mongodb-password` (`when:GMAIL_SYNC_ENABLED=true`), `alpha-home-01-mailox-oauth-encryption-key` (`when:GMAIL_SYNC_ENABLED=true`), `alpha-home-01-mailox-nvidia-api-key` (`when:NVIDIA_AI_ENABLED=true`) |
| `when_nonempty:` | Fetched only when a paired non-secret environment variable is non-empty | `alpha-home-01-mailox-owner-password-hash` (`when_nonempty:OWNER_EMAIL`) |

### Non-Secret Config & Deploy-Time `POSTGRES_URL` / `MONGODB_URL` Construction

- Database host (`default_host`: `mailox-postgres`), port (`default_port`: `5432`), database name (`default_db`: `mailox`), and application username (`default_user`: `mailox`) are defined as **non-secret** metadata in [../../deploy/config/oci-secrets.json](../../deploy/config/oci-secrets.json), never as Vault secrets.
- Similarly, external MongoDB non-secret metadata (`MONGODB_SCHEME=mongodb`, `MONGODB_HOST=host.containers.internal`, `MONGODB_PORT=27017`, `MONGODB_DB=mailox_mail`, `MONGODB_USER=mailox`, `MONGODB_AUTH_SOURCE=admin`, plus optional `MONGODB_URL_PARAMS` or non-secret `MONGODB_URL_OVERRIDE` for SRV hosts) comes from `/opt/mailox/env/prod.env` and manifest defaults.
- During secret materialization, [../../scripts/authentication/fetch-oci-secrets.py](../../scripts/authentication/fetch-oci-secrets.py) fetches `alpha-home-01-mailox-postgres-password` (always) and `alpha-home-01-mailox-mongodb-password` (when `GMAIL_SYNC_ENABLED=true`), URL-encodes the passwords, and constructs `POSTGRES_URL` and `MONGODB_URL` dynamically. When `GMAIL_SYNC_ENABLED=false`, `MONGODB_URL` derivation is cleanly skipped.
- Never store a full `POSTGRES_URL` or `MONGODB_URL` as a duplicate secret in OCI Vault.

### Encrypted Ansible Vault (`GOOGLE_CLIENT_ID`) vs. OCI Vault (`GOOGLE_CLIENT_SECRET`)

- `GOOGLE_CLIENT_ID` is kept out of public Git via encrypted `deploy/ansible/group_vars/all/vault.yml` (`vault_google_client_id`, excluded by `.gitignore`). Ansible renders `vault_google_client_id` into host `/opt/mailox/env/prod.env` on `alpha-home-01`, which is supplied to `mailox-backend` alongside RAM-only `backend.env` (never `web.env`).
- `GOOGLE_CLIENT_SECRET` lives in OCI Vault `alpha-vault-01` under `alpha-home-01-mailox-web-login-client-secret` (`when:GOOGLE_OAUTH_ENABLED=true`) and is materialized only into RAM-only `backend.env`.

---

## 4. Runtime Fetching & RAM-Only Materialization

### Execution Flow (`scripts/authentication/fetch-oci-secrets.py`)

1. **Authenticate via Instance Principal:** Initializes `InstancePrincipalsSecurityTokenSigner()` against the OCI Instance Metadata Service (`169.254.169.254`).
2. **Validate Manifest & Secret Names:** Confirms every configured secret name passes the rules enforced by [../../scripts/authentication/validate-secret-names.py](../../scripts/authentication/validate-secret-names.py).
3. **Fetch & Decode Bundles:** Calls `SecretsClient.get_secret_bundle_by_name` against `alpha-vault-01` and Base64-decodes each `CURRENT` secret payload in memory.
4. **Reject Unsafe Payloads:** Fails fast if any decoded secret is empty, contains `\r` or `\n`, or matches known placeholder strings (`replace-with-*`, `changeme`, `placeholder`, `TODO`).
5. **Materialize to RAM-Only Files (`0600`):** Writes target env files strictly inside volatile memory (`$XDG_RUNTIME_DIR/mailox/env/`, falling back to `/dev/shm/mailox/env/` if `$XDG_RUNTIME_DIR` is unset), setting `0700` on the directory and `0600` on each `.env` file via atomic write/rename.

### Least-Privilege Target Splits

| Target File | Consuming Unit / Job | Contents |
|---|---|---|
| `backend.env` | `mailox-backend` (`127.0.0.1:8200`) | `POSTGRES_URL`, `JWT_SECRET`, conditional `RESEND_API_KEY`, `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_SECRET`, `MONGODB_PASSWORD`, `MONGODB_URL`, `GMAIL_OAUTH_ENCRYPTION_KEY`, and `NVIDIA_API_KEY`, paired with `GOOGLE_CLIENT_ID` and GCP Pub/Sub config from `/opt/mailox/env/prod.env` |
| `worker.env` | `mailox-outbox-worker` | `POSTGRES_URL`, `JWT_SECRET`, conditional `RESEND_API_KEY` (OTP signup codes and welcome emails), outbox worker config |
| `mail-worker.env` | `mailox-mail-worker` | Conditional `MONGODB_PASSWORD`, `MONGODB_URL`, `GMAIL_OAUTH_ENCRYPTION_KEY`, and `NVIDIA_API_KEY` (empty file when `GMAIL_SYNC_ENABLED=false` and `NVIDIA_AI_ENABLED=false`) |
| `migrate.env` | `mailox-db` migration runner | `POSTGRES_URL`, conditional `OWNER_PASSWORD_HASH`, conditional `MONGODB_PASSWORD` and `MONGODB_URL` |
| `postgres.env` | PostgreSQL container | `POSTGRES_PASSWORD`, non-secret DB init variables |
| `ai.env` | `mailox-ai` (when enabled) | Conditional `HF_TOKEN` |
| `web.env` | `mailox-web` (`127.0.0.1:3002`) | **Zero secrets** (`web_allowed_keys` only: `PORT`, `HOSTNAME`, `NODE_ENV`, `PUBLIC_WEB_URL`, `BACKEND_INTERNAL_URL`, `DOMAIN`, `WEB_HOST_PORT`) |

> **Security Boundary:** `mailox-web` must never mount or read `backend.env`, `worker.env`, `mail-worker.env`, `migrate.env`, or `postgres.env`.

---

## 5. Verification & Troubleshooting

Run the repository health check script on `alpha-home-01` to verify Instance Principal connectivity, Vault reachability, secret presence, and RAM-only env file permissions without leaking secret contents:

```bash
bash scripts/authentication/check-vault-health.sh
```

To validate existing or proposed secret names locally or in CI:

```bash
python3 scripts/authentication/validate-secret-names.py --manifest deploy/config/oci-secrets.json
```

### Common Failure Modes

| Symptom | Cause | Resolution |
|---|---|---|
| `401/404` from OCI Vault via Instance Principal | `alpha-home-01` not matched by `alpha-dg-instances-01` or missing `alpha-policy-vault-read-01` | Inspect Dynamic Group matching rule & IAM policy scope; see [runbooks/manage-access.md](runbooks/manage-access.md) |
| `Placeholder value rejected` | Secret in Vault still holds template value | Replace via [runbooks/rotate-secret.md](runbooks/rotate-secret.md) |
| `Unexpected newline in secret` | Secret was Base64-encoded with a trailing `\n` (`echo` instead of `printf '%s'`) | Re-upload with `printf '%s' ... \| base64 -w0` or `tr -d '\n'` |
| `mailox-backend` fails at boot in `validate_runtime_settings()` | `fetch-oci-secrets.py` not executed after reboot or conditional secret missing | Re-run [../../scripts/authentication/fetch-oci-secrets.py](../../scripts/authentication/fetch-oci-secrets.py) or [../../scripts/deployment/](../../scripts/deployment/) pre-start hook |
