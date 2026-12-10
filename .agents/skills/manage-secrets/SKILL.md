---
name: manage-secrets
description: Manages Mailox secrets in OCI Vault (alpha-vault-01) and RAM-backed runtime files. Activates only when adding, fetching, rotating, deleting, checking, or configuring API keys, passwords, JWT/OAuth secrets, SSH access, or OCI Vault secret mappings.
---

# Manage Secrets

Handles all Mailox credential, SSH access, and OCI Vault (`alpha-vault-01`) operations while enforcing zero-secrets-in-repo and RAM-only runtime materialization.

## When to Use

Trigger this skill **only** for tasks involving:
- Adding, fetching, rotating, deleting, or checking API keys, database passwords, JWT secrets, or OAuth client secrets.
- Updating OCI Vault secret mappings in `deploy/config/oci-secrets.json`.
- Configuring or auditing SSH access (`docs/authentication/ssh.md`).
- Verifying Vault connectivity or secret naming compliance.

Do **not** trigger for general frontend UI work (`mailox-web` must remain 100% secret-free), database schema migrations (`manage-database`), or routine service rollouts (`deploy-service`).

## References & Tooling

- **Docs:**
  - [docs/authentication/README.md](../../../docs/authentication/README.md)
  - [docs/authentication/vault.md](../../../docs/authentication/vault.md)
  - [docs/authentication/ssh.md](../../../docs/authentication/ssh.md)
- **Runbooks (`docs/authentication/runbooks/*.md`):**
  - [docs/authentication/runbooks/add-secret.md](../../../docs/authentication/runbooks/add-secret.md)
  - [docs/authentication/runbooks/remove-secret.md](../../../docs/authentication/runbooks/remove-secret.md)
  - [docs/authentication/runbooks/rotate-secret.md](../../../docs/authentication/runbooks/rotate-secret.md)
  - [docs/authentication/runbooks/manage-access.md](../../../docs/authentication/runbooks/manage-access.md)
- **Config:** [deploy/config/oci-secrets.json](../../../deploy/config/oci-secrets.json)
- **Scripts:**
  - `scripts/authentication/validate-secret-names.py` — validates secret names against Alpha Infrastructure rules
  - `scripts/authentication/fetch-oci-secrets.py` — fetches Vault secrets into RAM (`/dev/shm` or `$XDG_RUNTIME_DIR`)
  - `scripts/authentication/oci-secret-add` — interactive prompt-based helper to add/update a secret in `alpha-vault-01`
  - `scripts/authentication/print-add-secret-cmd.sh` — prints safe interactive `oci vault secret create-base64` / `oci-secret-add` commands
  - `scripts/authentication/check-vault-health.sh` — verifies OCI Vault reachability and secret presence

## Strict Security & Naming Rules

1. **RAM & Vault Only:** Secrets reside solely in `alpha-vault-01` and runtime RAM (`/dev/shm` or `$XDG_RUNTIME_DIR`). Never write real secrets to `.env*`, Dockerfiles, Quadlets, or git.
2. **Never Echo or Fabricate:** Never print secret values to stdout/logs, never inline secret literals in commands, and never fabricate placeholder secrets.
3. **Secret-Free Frontend:** Never map any secret into `mailox-web`.
4. **Naming Convention:** Lowercase ASCII and hyphens `-` only; two-digit indexes (`01`, `02`); no version suffixes; host-aligned Mailox scope (`alpha-home-01-mailox-*`); explicit credential type (always `password`, never `pass` or `*-database-password`, e.g., `alpha-home-01-mailox-postgres-password`).

## Step-by-Step Workflow

### 1. Adding or Configuring a Secret
1. Read `docs/authentication/runbooks/add-secret.md` and `docs/authentication/vault.md`.
2. Choose a compliant secret name (e.g., `alpha-home-01-mailox-<service>-<credential-type>`).
3. Validate the name before touching OCI Vault or `deploy/config/oci-secrets.json`:
   ```bash
   python3 scripts/authentication/validate-secret-names.py --name "<secret-name>"
   ```
4. Update `deploy/config/oci-secrets.json` with the non-secret mapping (secret name, target env var, target service — never `mailox-web`, and never the secret value).
5. Generate or provide a safe prompt-based command for the operator (never pass secret plaintext on the CLI):
   ```bash
   bash scripts/authentication/print-add-secret-cmd.sh "<secret-name>"
   # or interactively on the operator workstation:
   scripts/authentication/oci-secret-add "<secret-name>"
   ```
   If using the raw OCI CLI, prompt safely via `read -rs` into base64 rather than literal arguments to `oci vault secret create-base64`.

### 2. Fetching Secrets to Runtime RAM
1. Read `docs/authentication/README.md` for target RAM paths (`/dev/shm` or `$XDG_RUNTIME_DIR`).
2. Run the fetch script on the target host:
   ```bash
   python3 scripts/authentication/fetch-oci-secrets.py --manifest deploy/config/oci-secrets.json
   ```
3. Confirm output files exist in RAM with `0600` permissions without printing their contents.

### 3. Rotating, Removing, or Managing Access
- **Rotate:** Follow `docs/authentication/runbooks/rotate-secret.md` (create new secret version via prompt-based command, re-run `fetch-oci-secrets.py`, restart dependent backend/db services, verify health).
- **Remove:** Follow `docs/authentication/runbooks/remove-secret.md` (update `deploy/config/oci-secrets.json`, schedule secret deletion in `alpha-vault-01`).
- **SSH / IAM Access:** Follow `docs/authentication/ssh.md` and `docs/authentication/runbooks/manage-access.md`.

## Validation Checklist

Run these checks after every change (none expose secret values):
```bash
# 1. Validate all configured secret names
python3 scripts/authentication/validate-secret-names.py --manifest deploy/config/oci-secrets.json

# 2. Check OCI Vault health & secret availability (when OCI auth is configured)
bash scripts/authentication/check-vault-health.sh

# 3. Verify mailox-web remains secret-free and no secrets exist in git diff
git diff --check
```
