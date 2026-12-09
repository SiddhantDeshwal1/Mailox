# Runbook: Manage OCI Vault & Host SSH Access

Use this runbook to audit, grant, or revoke access to `alpha-vault-01`, `alpha-dg-instances-01`, and SSH on `alpha-home-01`.

- **Governance & Naming Rules:** [../README.md](../README.md)
- **Vault & IAM Architecture:** [../vault.md](../vault.md)
- **SSH & Host Access Governance:** [../ssh.md](../ssh.md)

---

## 1. OCI Instance Principal Access (`alpha-dg-instances-01` & `alpha-policy-vault-read-01`)

### Verify Existing Dynamic Group & Policy Scope

Confirm that only authorized Mailox compute instances (`alpha-home-01`) belong to `alpha-dg-instances-01` and that `alpha-policy-vault-read-01` grants read-only secret access scoped to `alpha-vault-01`:

```bash
oci iam dynamic-group get --dynamic-group-id "<alpha-dg-instances-01-ocid>" \
  --query 'data.{name:name,"matching-rule":"matching-rule","lifecycle-state":"lifecycle-state"}'

oci iam policy get --policy-id "<alpha-policy-vault-read-01-ocid>" \
  --query 'data.{name:name,statements:statements}'
```

### Authorizing a Replacement Host (e.g., `alpha-home-02`)

1. Ensure the new OCI Compute instance follows naming standards (`alpha-home-02`, display name == Linux hostname) and lives in `alpha-vcn-01`.
2. Update `alpha-dg-instances-01` matching rule to include the new instance OCID:
   ```text
   Any {instance.id = '<alpha-home-01-ocid>', instance.id = '<alpha-home-02-ocid>'}
   ```
3. Do **not** copy `.env` files or OCI API keys from `alpha-home-01` to `alpha-home-02`. Run [../../../scripts/authentication/fetch-oci-secrets.py](../../../scripts/authentication/fetch-oci-secrets.py) on the new host via Instance Principal.
4. Once `alpha-home-01` is decommissioned, remove its OCID from `alpha-dg-instances-01`.

---

## 2. Operator OCI & SSH Access Management

### Granting Operator SSH Access (`alpha-home-01`)

1. Verify the operator generated an `ed25519` (or `ed25519-sk`) keypair protected with a strong passphrase.
2. Add **only** their `.pub` key to `/home/opc/.ssh/authorized_keys` with a descriptive comment (`operator@workstation`).
   - Never add keys to `root` or the rootless `mailox` service account.
   - Never share private keys or store SSH private keys in GitHub Actions Secrets or Ansible inventories ([../../../deploy/ansible/inventory/production.yml](../../../deploy/ansible/inventory/production.yml)).
3. Ensure the operator's static source IP / bastion CIDR is permitted on port `22/tcp` in the `alpha-vcn-01` NSG/Security List.

### Offboarding / Revoking an Operator

1. Remove the operator's public key line from `/home/opc/.ssh/authorized_keys` on `alpha-home-01`.
2. Remove their source IP CIDR from the `alpha-vcn-01` SSH NSG/Security List rule.
3. Remove the operator from the OCI IAM group granting `manage secret-family` on `alpha-vault-01`.
4. If the operator had access to runtime secrets or Vault secret values, rotate all potentially exposed Mailox secrets immediately per [rotate-secret.md](rotate-secret.md).

---

## 3. Emergency Compromise Response

If an SSH key, host session, or secret is suspected compromised:

1. **Isolate instance Vault access:** Remove the compromised instance OCID from `alpha-dg-instances-01` (or disable `alpha-policy-vault-read-01`).
2. **Lock down SSH:** Remove untrusted keys from `/home/opc/.ssh/authorized_keys` and restrict `22/tcp` NSG ingress on `alpha-vcn-01`.
3. **Purge RAM-only secrets on-host:** Stop Mailox backend/worker services and clear `$XDG_RUNTIME_DIR/mailox/env/` and `/dev/shm/mailox/env/`.
4. **Rotate secrets:** Execute [rotate-secret.md](rotate-secret.md) for `alpha-home-01-mailox-jwt-secret`, `alpha-home-01-mailox-postgres-password`, `alpha-home-01-mailox-owner-password-hash`, `alpha-home-01-mailox-resend-api-key`, and any active conditional secrets.
5. **Revoke active user sessions if JWT/refresh security is impacted:** Truncate or revoke affected rows in PostgreSQL `refresh_sessions` / `auth_exchange_codes`.
6. **Verify recovery:** Re-run [../../../scripts/authentication/fetch-oci-secrets.py](../../../scripts/authentication/fetch-oci-secrets.py) and [../../../scripts/authentication/check-vault-health.sh](../../../scripts/authentication/check-vault-health.sh).

---

## 4. Routine Access & Naming Audit

Run periodically and after every access or secret change:

```bash
# Validate all secret names in manifest
python3 scripts/authentication/validate-secret-names.py --manifest deploy/config/oci-secrets.json

# Verify Instance Principal auth, Vault health, and 0600 RAM-only env files on alpha-home-01
bash scripts/authentication/check-vault-health.sh

# Confirm no secrets exist in mailox-web or git working tree
git status --short
```
