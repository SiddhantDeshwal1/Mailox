# Runbook: Remove a Secret from Mailox & OCI Vault

Use this runbook to safely decommission a secret when an integration is permanently retired (for example, disabling an OAuth provider or removing an obsolete API token).

- **Governance & Naming Rules:** [../README.md](../README.md)
- **Vault Architecture:** [../vault.md](../vault.md)

> **Warning:** Never delete a secret from OCI Vault before removing all runtime references in [../../../deploy/config/oci-secrets.json](../../../deploy/config/oci-secrets.json) and `validate_runtime_settings()`; otherwise `mailox-backend` or `mailox-outbox-worker` will fail fast on next restart.

---

## Step 1: Audit All References

Confirm the target secret is no longer required by application code, startup checks, or deployment config:

```bash
rg -n "alpha-home-01-mailox-<credential-suffix>|<ENV_VAR_NAME>" deploy/ services/ scripts/
```

If removing an OAuth provider, confirm `/api/v1/auth/capabilities` will fail closed (disabled) once the non-secret client ID / toggle is cleared.

---

## Step 2: Remove Runtime Mapping & Re-Materialize Env Files

1. Edit [../../../deploy/config/oci-secrets.json](../../../deploy/config/oci-secrets.json) (and any non-secret config toggle) so the retired secret is no longer fetched.
2. Validate the updated manifest:

```bash
python3 scripts/authentication/validate-secret-names.py --manifest deploy/config/oci-secrets.json
```

3. On `alpha-home-01`, re-run [../../../scripts/authentication/fetch-oci-secrets.py](../../../scripts/authentication/fetch-oci-secrets.py) to regenerate RAM-only `.env` files (`backend.env`, `worker.env`, `migrate.env`, `postgres.env`, `web.env`) without the retired variable:

```bash
python3 scripts/authentication/fetch-oci-secrets.py --manifest deploy/config/oci-secrets.json
```

4. Restart the affected services via [../../../scripts/deployment/](../../../scripts/deployment/) (or `systemctl --user restart mailox-backend.service mailox-outbox-worker.service`).

---

## Step 3: Verify Service Health Before Vault Deletion

Confirm services pass `validate_runtime_settings()`, `/healthz` is healthy, and `/api/v1/auth/capabilities` reflects the disabled provider:

```bash
bash scripts/authentication/check-vault-health.sh
curl -fsS https://mailox.me/healthz
curl -fsS https://mailox.me/api/v1/auth/capabilities
```

---

## Step 4: Revoke Upstream & Schedule Deletion in OCI Vault

1. If the secret belongs to an external provider (Resend, Google OAuth, GitHub OAuth, Hugging Face), revoke or delete the credential in the provider dashboard first.
2. Look up the secret OCID in `alpha-vault-01`:

```bash
export OCI_COMPARTMENT_ID="ocid1.compartment.oc1..replace-me"
export OCI_VAULT_ID="ocid1.vault.oc1..replace-me"

oci vault secret list \
  --compartment-id "$OCI_COMPARTMENT_ID" \
  --vault-id "$OCI_VAULT_ID" \
  --name "alpha-home-01-mailox-<credential-suffix>" \
  --query 'data[0].id' --raw-output
```

3. Schedule deletion in OCI Vault (OCI enforces a pending-deletion recovery window; use UTC ISO-8601 timestamp at least 7–30 days in the future per OCI limits):

```bash
export OCI_SECRET_ID="ocid1.vaultsecret.oc1..replace-me"
DELETE_AT="$(date -u -d '+7 days' '+%Y-%m-%dT%H:%M:%SZ')"

oci vault secret schedule-secret-deletion \
  --secret-id "$OCI_SECRET_ID" \
  --time-of-deletion "$DELETE_AT"
```

*(If an unexpected dependency surfaces during the pending window, cancel deletion immediately with `oci vault secret cancel-secret-deletion --secret-id "$OCI_SECRET_ID"`.)*

---

## Step 5: Final Verification

Re-run [../../../scripts/authentication/check-vault-health.sh](../../../scripts/authentication/check-vault-health.sh) on `alpha-home-01` after deletion is scheduled to confirm no active config or service still depends on the removed secret.
