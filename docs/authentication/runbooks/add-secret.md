# Runbook: Add a Secret to OCI Vault (`alpha-vault-01`)

Use this runbook when provisioning a required or newly enabled Mailox secret (for example, enabling Google/GitHub OAuth or Hugging Face model access).

- **Governance & Naming Rules:** [../README.md](../README.md)
- **Vault Architecture:** [../vault.md](../vault.md)

> **NEVER** ask a user to paste secrets into chat, tickets, or git. Always run secret-creation commands locally on an authorized workstation with OCI CLI configured.

---

## Step 1: Confirm Scope & Choose a Compliant Name

1. Verify the secret is **needed right now** by Mailox (do not pre-create secrets for unused databases or services).
2. Construct the name using `<server-name>-<app-name>-<service>-<credential-type>` or `<namespace>-<scope>-<application>-<credential>`:
   - Lowercase `a-z`, `0-9`, and hyphens `-` only (no `_`, spaces, or uppercase).
   - No version suffixes (`-v1`, `-v2`).
   - Explicit DB technology if database-related (`postgres`, `mongodb`, `cassandra`, `qdrant`, `redis`, `elasticsearch`) and `password` spelled out — **never** `*-database-password` or `*-pass`.

Validate the exact name before touching OCI Vault:

```bash
python3 scripts/authentication/validate-secret-names.py --name alpha-home-01-mailox-web-login-client-secret
```

*(Command must exit `0` before proceeding.)*

---

## Step 2: Create the Secret in `alpha-vault-01`

### Option A: `oci-secret-add` Helper

```bash
# Example: adding a conditional OAuth or API secret
oci-secret-add alpha-vault-01 alpha-home-01 mailox-web-login-client-secret
```

### Option B: Raw `oci vault secret create-base64`

Export target OCI identifiers once in your local shell:

```bash
export OCI_COMPARTMENT_ID="ocid1.compartment.oc1..replace-me"
export OCI_VAULT_ID="ocid1.vault.oc1..replace-me"
export OCI_KEY_ID="ocid1.key.oc1..replace-me"
```

Choose the template matching the secret type:

**1. Random generated secret (e.g., JWT secret, DB password):**

```bash
SECRET_B64="$(openssl rand -base64 32 | tr -d '\n' | base64 -w0)"
oci vault secret create-base64 \
  --compartment-id "$OCI_COMPARTMENT_ID" \
  --vault-id "$OCI_VAULT_ID" \
  --key-id "$OCI_KEY_ID" \
  --secret-name "alpha-home-01-mailox-jwt-secret" \
  --secret-content-content "$SECRET_B64"
unset SECRET_B64
```

**2. Interactive provider key (e.g., Resend API key, Google/GitHub client secret, HF token):**

```bash
IFS= read -rs -p "Enter secret value (hidden): " SECRET_VAL; printf '\n'
SECRET_B64="$(printf '%s' "$SECRET_VAL" | base64 -w0)"
unset SECRET_VAL
oci vault secret create-base64 \
  --compartment-id "$OCI_COMPARTMENT_ID" \
  --vault-id "$OCI_VAULT_ID" \
  --key-id "$OCI_KEY_ID" \
  --secret-name "alpha-home-01-mailox-web-login-client-secret" \
  --secret-content-content "$SECRET_B64"
unset SECRET_B64
```

**3. Local Argon2id hash (`alpha-home-01-mailox-owner-password-hash`):**

```bash
SECRET_B64="$(python3 -c '
import base64, getpass
from argon2 import PasswordHasher
pw = getpass.getpass("Owner password: ")
assert pw == getpass.getpass("Confirm password: ") and len(pw) >= 16
print(base64.b64encode(PasswordHasher().hash(pw).encode("utf-8")).decode("ascii"), end="")
')"
oci vault secret create-base64 \
  --compartment-id "$OCI_COMPARTMENT_ID" \
  --vault-id "$OCI_VAULT_ID" \
  --key-id "$OCI_KEY_ID" \
  --secret-name "alpha-home-01-mailox-owner-password-hash" \
  --secret-content-content "$SECRET_B64"
unset SECRET_B64
```

---

## Step 3: Register in `deploy/config/oci-secrets.json`

1. Add or verify the mapping in [../../../deploy/config/oci-secrets.json](../../../deploy/config/oci-secrets.json):
   - Set the fetch condition (`always`, `when:`, or `when_nonempty:`).
   - Assign only the minimum required target `.env` split (`backend.env`, `worker.env`, `migrate.env`, `postgres.env`). Never add secrets to `web.env`.
2. Run the manifest validator to ensure all configured names pass policy:

```bash
python3 scripts/authentication/validate-secret-names.py --manifest deploy/config/oci-secrets.json
```

---

## Step 4: Materialize on `alpha-home-01` & Verify

1. SSH to `alpha-home-01` as `opc` (see [../ssh.md](../ssh.md)) and pull secrets into RAM-only `$XDG_RUNTIME_DIR` / `/dev/shm` (`0600`):

```bash
python3 scripts/authentication/fetch-oci-secrets.py --manifest deploy/config/oci-secrets.json
```

2. Restart the affected service(s) via [../../../scripts/deployment/](../../../scripts/deployment/) (or `systemctl --user restart mailox-backend.service`) so `validate_runtime_settings()` loads the updated `.env` file.
3. Verify Vault health, permissions, and capabilities:

```bash
bash scripts/authentication/check-vault-health.sh
curl -fsS https://mailox.me/healthz
curl -fsS https://mailox.me/api/v1/auth/capabilities
```
