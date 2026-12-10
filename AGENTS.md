# Mailox Agent Instructions

Operational rules, security boundaries, and documentation map for AI agents working in `Mailox`.

## Global Security Rules

- **Vault & RAM Only:** All passwords, API keys, JWT secrets, OAuth client secrets, encryption wrapping keys, and database credentials live strictly in OCI Vault (`alpha-vault-01`) and runtime RAM (`/dev/shm` or `$XDG_RUNTIME_DIR`).
- **Approved Security Policy Exception (Gmail OAuth Tokens in External MongoDB):** Encrypted end-user Gmail OAuth access/refresh tokens (AES-256-GCM with per-record AAD and `key_version`) may be stored in the external MongoDB database outside Podman scope, while the wrapping key (`alpha-home-01-mailox-oauth-encryption-key`) and all application credentials remain strictly in OCI Vault `alpha-vault-01` and host RAM.
- **Conditional Vault Manifest Rules:** Conditional `when:` (and `when_nonempty:`) rules in `deploy/config/oci-secrets.json` are allowed for active feature toggles.
- **Zero Secrets in Files or Git:** Never commit secrets, never write real secrets into `.env*`, Dockerfiles, Podman Quadlets, Ansible vars, or git history.
- **No Secret Output:** Never print, echo, or log secret values in terminal commands, CI output, or application logs.
- **Secret-Free Frontend:** Keep `mailox-web` 100% secret-free. Never inject database, JWT, OAuth, or Vault credentials into `mailox-web` build args, container images, or runtime environments.

## Strict Naming Rules

All infrastructure, Vault secret, host, and service identifiers follow Alpha Infrastructure naming rules:

- **Allowed Characters:** Lowercase ASCII letters, digits, and hyphens `-` only (no underscores `_`, no uppercase letters, no spaces).
- **Two-Digit Indexes:** Always use two-digit indexes (`01`, `02`, `03`), never single digits.
- **No Secret Versions in Names:** Never encode secret versions or dates in secret names (never `-v1`, `-v2`).
- **Host Alignment:** Cloud instance display name must equal the Linux hostname (e.g., `alpha-home-01`).
- **Mailox-Only Scope:** Scope all Mailox secrets on the host to `alpha-home-01-mailox-*`.
- **Per-DB Explicit Credentials:** Always follow `<server-name>-<app-name>-<service>-<credential-type>`. Spell out `password` in full (never `pass` or generic `*-database-password`), for example:
  - `alpha-home-01-mailox-postgres-password`

## Rules for Agents Handling Keys

Whenever a task involves API keys, passwords, JWT/OAuth secrets, SSH access, or OCI Vault mappings:

1. Activate the [manage-secrets](.agents/skills/manage-secrets/SKILL.md) skill before making changes.
2. Validate every proposed or configured secret name using `scripts/authentication/validate-secret-names.py`.
3. Provide safe, interactive prompt-based commands (`scripts/authentication/oci-secret-add`, `scripts/authentication/print-add-secret-cmd.sh`, or `oci vault secret create-base64`) so operators enter secrets without shell-history exposure.
4. **Never fabricate secrets**, invent realistic-looking tokens, or place hardcoded fallback credentials in code or config.

## Documentation & Scripts Index

### Architecture
- [docs/architecture/overview.md](docs/architecture/overview.md) — system topology, service boundaries, and data flow
- [docs/architecture/network.md](docs/architecture/network.md) — Caddy ingress, `mailox-net`, and internal-only ports
- [docs/architecture/servers.md](docs/architecture/servers.md) — server conventions (`alpha-home-01`) and runtime layout

### Authentication & OCI Vault
- [docs/authentication/README.md](docs/authentication/README.md) — secret lifecycle and RAM-backed injection
- [docs/authentication/vault.md](docs/authentication/vault.md) — `alpha-vault-01`, `deploy/config/oci-secrets.json`, and naming rules
- [docs/authentication/ssh.md](docs/authentication/ssh.md) — SSH key management and operator access rules
- Runbooks:
  - [docs/authentication/runbooks/add-secret.md](docs/authentication/runbooks/add-secret.md)
  - [docs/authentication/runbooks/remove-secret.md](docs/authentication/runbooks/remove-secret.md)
  - [docs/authentication/runbooks/rotate-secret.md](docs/authentication/runbooks/rotate-secret.md)
  - [docs/authentication/runbooks/manage-access.md](docs/authentication/runbooks/manage-access.md)
- Scripts (`scripts/authentication/`):
  - `scripts/authentication/fetch-oci-secrets.py`
  - `scripts/authentication/validate-secret-names.py`
  - `scripts/authentication/oci-secret-add`
  - `scripts/authentication/print-add-secret-cmd.sh`
  - `scripts/authentication/check-vault-health.sh`

### Database
- [docs/database/](docs/database/) — PostgreSQL topology (`mailox-postgres`), schema/migrations (`services/mailox-db/`), owner seeding, backups, and DB credential rules
- Scripts (`scripts/database/`): migration, seeding, backup, and status helpers

### Deployment
- [docs/deployment/](docs/deployment/) — Caddy (`deploy/caddy/`), rootless Podman Quadlets (`deploy/quadlet/`), Ansible (`deploy/ansible/`), pull deploys, health gates, and rollbacks
- Scripts (`scripts/deployment/`):
  - `scripts/deployment/pull-deploy.sh`
  - `scripts/deployment/deploy.sh`
  - `scripts/deployment/healthcheck.sh`

### Documentation Governance & Exceptions
- Root `README.md`, `AGENTS.md`, `RULES.md`, `SPRINT.md`, and `.agents/skills/*/SKILL.md` (alongside service-local `services/*/README.md`) stay at their canonical paths; all other documentation lives under `docs/`, and completed/historical notes move to `docs/history/`.
- [RULES.md](RULES.md) — project governance, sprint workflow (`docs/PROGRESS.md` & `SPRINT.md`), and archiving policy (`AGENTS.md` is authoritative on conflicts).

### Skills
- [.agents/skills/manage-secrets/SKILL.md](.agents/skills/manage-secrets/SKILL.md) — OCI Vault secrets, API keys, JWT/OAuth credentials, and SSH access
- [.agents/skills/manage-database/SKILL.md](.agents/skills/manage-database/SKILL.md) — PostgreSQL schema, migrations (`services/mailox-db`), owner seeding (`seed-owner`), backups, and DB credentials
- [.agents/skills/deploy-service/SKILL.md](.agents/skills/deploy-service/SKILL.md) — Caddy, Podman Quadlets (`mailox-net`, `mailox-postgres`), Ansible bootstrap, `pull-deploy.sh`, `deploy.sh`, and rollbacks
- [.agents/skills/git-commit/SKILL.md](.agents/skills/git-commit/SKILL.md) — Pre-commit progress/sprint verification, security checks, commit formatting, and `docs/history/` archiving

## Quick Verification

Run these non-secret-exposing checks after infrastructure, Vault, or deployment edits:

```bash
python3 scripts/authentication/validate-secret-names.py --manifest deploy/config/oci-secrets.json
bash scripts/authentication/check-vault-health.sh
bash scripts/deployment/healthcheck.sh
```
