# Mailox SSH & Host Access Governance

This document defines SSH authentication, host identity, and operator access rules for `alpha-home-01` and Mailox deployment operations.

For Vault secret governance, see [README.md](README.md) and [vault.md](vault.md). For granting or revoking access, see [runbooks/manage-access.md](runbooks/manage-access.md).

---

## 1. Host Identity & Inventory Alignment

- **Canonical Hostname:** `alpha-home-01` (lowercase, hyphens only, two-digit index, no redundant `server`, named by purpose rather than hardware specs).
- **OCI / Linux Alignment:** The OCI Compute instance display name **must match** the Linux hostname (`hostnamectl` / `/etc/hostname` == `alpha-home-01`).
- **Ansible Inventory:** Host targeting is configured in [../../deploy/ansible/inventory/production.yml](../../deploy/ansible/inventory/production.yml) via environment-injected `MAILOX_VPS_HOST` and `MAILOX_VPS_USER` (defaulting to `opc`), keeping host IPs and credentials out of git.

---

## 2. Zero-SSH-Secret CI/CD Model

Mailox **never** stores VPS SSH private keys, SSH passphrases, or OCI API keys in GitHub Actions Secrets:

- Mailox uses a coordinated pull-based deployment model: GitHub Actions builds and pushes `ghcr.io/siddhantdeshwal1/mailox-web:production`, `mailox-backend:production`, and `mailox-db-migrate:production`, and rootless `mailox-auto-deploy.timer` on `alpha-home-01` polls every 2 minutes via [../../scripts/deployment/pull-deploy.sh](../../scripts/deployment/pull-deploy.sh) to run health-gated rollouts ([../../scripts/deployment/deploy.sh](../../scripts/deployment/deploy.sh)).
- On-host deployment scripts under [../../scripts/deployment/](../../scripts/deployment/) are executed directly over an operator's interactive SSH session or local Ansible (`DEPLOY_LOCAL=true`), authenticated via the operator's personal SSH key.

---

## 3. SSH Key & `sshd` Standards

### Operator Key Requirements

- **Key Algorithm:** `ed25519` (`ssh-ed25519`) required for all new operator keys; legacy RSA keys `< 4096` bits and DSA/ECDSA-NIST keys are prohibited.
- **Passphrase Protection:** Every operator private key must be encrypted with a strong local passphrase (or hardware-backed FIDO2 `ed25519-sk`).
- **No Shared Keys:** Each operator uses an individual keypair tagged with their identifier in the comment field (`operator@workstation`). Shared team keys are prohibited.
- **Agent Forwarding Disabled by Default:** Connect without `-A` (`ForwardAgent no`). Never forward your SSH agent onto untrusted or multi-tenant hosts.

### Host `sshd` Hardening (`/etc/ssh/sshd_config`)

Ensure `alpha-home-01` maintains the following baseline:

```text
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
AuthenticationMethods publickey
AllowUsers opc
AllowAgentForwarding no
X11Forwarding no
```

- **Network Perimeter:** Port `22/tcp` in the `alpha-vcn-01` OCI Security List / Network Security Group (NSG) must be restricted to explicit operator/bastion CIDR allowlists—never `0.0.0.0/0` in steady state.
- **Service Account Isolation:** The rootless `mailox` runtime user runs Podman Quadlet services (`mailox-web`, `mailox-backend`, `mailox-outbox-worker`) and has **no** direct SSH login (`AllowUsers opc`). Administrative elevation into `mailox` uses `runuser -u mailox -- ...` or `sudo` from `opc`.

---

## 4. Handling RAM-Only Secrets During SSH Sessions

When administering `alpha-home-01` over SSH:

1. **Never persist RAM-only env files:** Files materialized by [../../scripts/authentication/fetch-oci-secrets.py](../../scripts/authentication/fetch-oci-secrets.py) live strictly in `$XDG_RUNTIME_DIR/mailox/env/` (or `/dev/shm/mailox/env/`) with mode `0600`. Never copy them into `/home`, `/etc`, `/tmp`, or git working trees.
2. **Never print secret values to terminal logs:** Do not run `cat` on `backend.env`, `worker.env`, `migrate.env`, or `postgres.env` in shared terminal sessions or screen-shared windows. Use [../../scripts/authentication/check-vault-health.sh](../../scripts/authentication/check-vault-health.sh) to verify presence, permissions, and non-empty status safely.
3. **Never inject secrets via SSH `SendEnv` or command-line args:** Secrets are always pulled on-host from `alpha-vault-01` via Instance Principal—never pushed over SSH arguments where `ps` or shell history could capture them.

---

## 5. Verification Checklist

Run the following read-only checks on `alpha-home-01` during host audits:

```bash
# Confirm hostname matches OCI display name
hostnamectl --static

# Confirm sshd hardening settings
sudo sshd -T | grep -E '^(permitrootlogin|passwordauthentication|pubkeyauthentication|allowusers|allowagentforwarding|x11forwarding) '

# Confirm Vault & RAM-only runtime env health without printing secret contents
bash scripts/authentication/check-vault-health.sh
```
