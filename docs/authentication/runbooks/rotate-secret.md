# Runbook: Rotate a Secret in OCI Vault (`alpha-vault-01`)

Use this runbook for scheduled rotation or immediate incident response rotation.

- **Governance & Naming Rules:** [../README.md](../README.md)
- **Vault Architecture:** [../vault.md](../vault.md)

> **CRITICAL RULES:**
> 1. **Never rename a secret** or append version suffixes (`-v2`, `-2026`). Always create a new OCI Vault version on the existing secret with `oci vault secret update-base64`.
> 2. **Never paste secret values** into chat, tickets, or git.

---

## Rotation Impact Matrix

| Secret Name | Affected Targets | Impact During Rotation |
|---|---|---|
| `alpha-home-01-mailox-jwt-secret` | `backend.env`, `worker.env` | Existing `15m` HS256 access tokens fail signature checks immediately; clients with valid `mailox_refresh` cookies transparently obtain new access tokens |
| `alpha-home-01-mailox-postgres-password` | `postgres.env`, `backend.env`, `worker.env`, `migrate.env` | Requires DB role password update (`ALTER USER`) coordinated with secret update and service restart |
| `alpha-home-01-mailox-owner-password-hash` | `migrate.env` | Updates owner bootstrap/seeding password hash (`when_nonempty:OWNER_EMAIL`); active DB sessions remain valid unless explicitly revoked |
| `alpha-home-01-mailox-resend-api-key` | `backend.env`, `worker.env` | Durable `email_outbox` retries safely if worker pauses briefly; revoke old Resend key only after new key is verified |
| `alpha-home-01-mailox-web-login-client-secret` / `github-client-secret` | `backend.env` | Create overlapping secondary client secret at provider before revoking old secret |
| `alpha-home-01-mailox-hf-token` | `ai.env` | Zero user auth impact; revoke old token after `mailox-ai` service restart |

---

## Step 1: Look Up the Existing Secret OCID

On your authorized operator workstation:

```bash
export OCI_COMPARTMENT_ID="ocid1.compartment.oc1..replace-me"
export OCI_VAULT_ID="ocid1.vault.oc1..replace-me"
export SECRET_NAME="alpha-home-01-mailox-jwt-secret"

export OCI_SECRET_ID="$(oci vault secret list \
  --compartment-id "$OCI_COMPARTMENT_ID" \
  --vault-id "$OCI_VAULT_ID" \
  --name "$SECRET_NAME" \
  --query 'data[0].id' --raw-output)"
```

---

## Step 2: Upload the New Version (`update-base64`)

### A. Rotating a Random Secret (`jwt-secret` or `postgres-password`)

```bash
NEW_SECRET_B64="$(openssl rand -base64 32 | tr -d '\n' | base64 -w0)"
oci vault secret update-base64 \
  --secret-id "$OCI_SECRET_ID" \
  --secret-content-content "$NEW_SECRET_B64"
unset NEW_SECRET_B64
```

*(If rotating `alpha-home-01-mailox-postgres-password`, see **PostgreSQL Coordinated Step** below before restarting services.)*

### B. Rotating an Upstream Provider Key (`resend-api-key`, `web-login-client-secret`, `github-client-secret`, `hf-token`)

1. Generate a **new** key/secret in the upstream provider dashboard while leaving the old one active temporarily.
2. Upload the new secret version to OCI Vault without echo or shell-history leakage:

```bash
IFS= read -rs -p "Enter new secret value (hidden): " NEW_VAL; printf '\n'
NEW_SECRET_B64="$(printf '%s' "$NEW_VAL" | base64 -w0)"
unset NEW_VAL
oci vault secret update-base64 \
  --secret-id "$OCI_SECRET_ID" \
  --secret-content-content "$NEW_SECRET_B64"
unset NEW_SECRET_B64
```

### C. Rotating Owner Password Hash (`alpha-home-01-mailox-owner-password-hash`)

```bash
NEW_SECRET_B64="$(python3 -c '
import base64, getpass
from argon2 import PasswordHasher
pw = getpass.getpass("New owner password: ")
assert pw == getpass.getpass("Confirm password: ") and len(pw) >= 16
print(base64.b64encode(PasswordHasher().hash(pw).encode("utf-8")).decode("ascii"), end="")
')"
oci vault secret update-base64 \
  --secret-id "$OCI_SECRET_ID" \
  --secret-content-content "$NEW_SECRET_B64"
unset NEW_SECRET_B64
```

---

## PostgreSQL Coordinated Step (Only for `alpha-home-01-mailox-postgres-password`)

1. Update the secret in `alpha-vault-01` first (Step 2A).
2. On `alpha-home-01`, re-fetch RAM-only env files via [../../../scripts/authentication/fetch-oci-secrets.py](../../../scripts/authentication/fetch-oci-secrets.py) into `$XDG_RUNTIME_DIR/mailox/env/` (`0600`).
3. Update the PostgreSQL application role password inside the running Postgres instance using the newly materialized `POSTGRES_PASSWORD` (without printing it to stdout), then restart `mailox-backend.service` and `mailox-outbox-worker.service` so they reconnect with the updated `POSTGRES_URL`.

---

## Step 3: Re-Materialize RAM-Only Env Files & Restart Services

On `alpha-home-01`:

```bash
python3 scripts/authentication/fetch-oci-secrets.py --manifest deploy/config/oci-secrets.json
```

Restart the affected services via [../../../scripts/deployment/](../../../scripts/deployment/) (for example `mailox-backend.service`, `mailox-outbox-worker.service`). Note that `mailox-web` (`web.env`) holds **zero secrets** and does not require secret-driven restarts unless non-secret public settings changed.

---

## Step 4: Verify & Revoke Old Upstream Key

```bash
bash scripts/authentication/check-vault-health.sh
curl -fsS https://mailox.me/healthz
curl -fsS https://mailox.me/api/v1/auth/capabilities
```

Once health checks and login/outbox smoke checks pass, revoke the previous key/secret in the upstream provider dashboard (Resend, Google, GitHub, Hugging Face) and confirm no stale `POSTGRES_URL` or secret copies exist on persistent disk.
