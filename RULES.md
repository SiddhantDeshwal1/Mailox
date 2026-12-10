# Project Rules

These rules apply to both developers and AI agents working on **Mailox**. On any security, naming, or operational conflict, [AGENTS.md](AGENTS.md) is authoritative.

## 1. Documentation Organization & Exceptions

All project documentation files must reside in the `docs/` directory (`docs/architecture/`, `docs/authentication/`, `docs/database/`, `docs/deployment/`). This includes, but is not limited to:

- Architecture specifications
- File structure overviews
- Core fundamentals and requirements
- Design docs and technical guides

**Explicit Documentation Exceptions (Canonical Paths):**
- Root `README.md`, `AGENTS.md`, `RULES.md`, `SPRINT.md`, and `.agents/skills/*/SKILL.md` stay at their canonical repository paths (and service-scoped `services/*/README.md` files stay beside their services).
- All other documentation lives under `docs/`.
- Completed, superseded, or historical notes move to `docs/history/`.

## 2. Implementation Notes & Markdown Archiving

Any intermediate markdown files, task notes, or scratchpads created during implementation (e.g., `notes.md`, task checklists, temporary scratch notes, etc.) must be moved to the `docs/history/` directory once they have served their purpose or implementation has concluded.

## 3. Progress Tracking & Sprint Workflow (`docs/PROGRESS.md` & `SPRINT.md`)

### A. Master Progress (`docs/PROGRESS.md`)

- All project roadmap items, ideas, and feature tasks must be maintained in `docs/PROGRESS.md` using checkbox format (`- [ ]`) with structured task IDs (e.g., `V1_001`, `V1_002`).
- **Strict Registration Policy:** Every task or feature must exist in `docs/PROGRESS.md` _before_ it can ever be loaded into `SPRINT.md` or implemented.
  - If a user requests a feature that is not present in `docs/PROGRESS.md`, the agent must **strictly pause and ask the user** to define and register the task into `docs/PROGRESS.md` first.

### B. Task Intake & Assignment Conflicts

1. **Intake & Matching:**
   - Always search `docs/PROGRESS.md` first.
   - If a similar task exists, ask the user: _"Found task `V1_005` similar to your request, should I load it into SPRINT.md?"_
2. **Handling Existing / Assigned Tasks in `SPRINT.md`:**
   - If `SPRINT.md` already contains an active task assigned to a user:
     - The agent **must ask the user**: _"Task [ID: Name] is already active and assigned to @<user>. Should I add another task to the sprint, replace the current task, or finish the existing task first?"_
   - **Paused/Replaced Tasks:** If an unfinished task is replaced:
     - It must be moved back / marked paused in `docs/PROGRESS.md`.
     - Append a mandatory `NOTE:` under that task in `docs/PROGRESS.md` detailing:
       - What was completed so far.
       - Why it was paused / replaced.
     - The agent must explicitly ask the user for both pieces of information before updating `docs/PROGRESS.md`.

### C. Active Sprint Tracking (`SPRINT.md`)

- Maintained at the root of the project to actively track the current sprint.
- **Mandatory Task Metadata:**
  - **Assignee / Author:** Tagged with GitHub username (e.g., `Author/Assignee: @siddhantdeshwal1`).
  - **Task ID & Name:** (e.g., `Task: V1_001 - Phase 1: Governance, Documentation, Skills & AI-Script Cleanup`).
  - **Timestamps:**
    - `Started: YYYY-MM-DD HH:MM:SS` (recorded when sprint begins).
    - `Finished: YYYY-MM-DD HH:MM:SS` (recorded when sprint work concludes, prior to commit).
  - **Checklists:** Actionable checklist of subtasks (`- [ ]`).
- **Retention Rule:** `SPRINT.md` is **never** moved to `docs/history/`. It remains actively tracked in the root directory.

## 4. Git Commits

All staging, pre-commit task verification against `docs/PROGRESS.md` and `SPRINT.md`, security checks (`validate-secret-names.py` and `git diff --check`), structured commit message formatting, and post-commit archiving to `docs/history/` are delegated to the [git-commit](.agents/skills/git-commit/SKILL.md) skill.

## 5. Secrets, Vault & Naming Governance

- **Vault & RAM Only:** Production secrets live exclusively in OCI Vault `alpha-vault-01` and runtime RAM (`/dev/shm` or `$XDG_RUNTIME_DIR`). Never store plaintext passwords, API keys, JWT secrets, OAuth client secrets, password hashes, or private keys in git, `.env*` files, Dockerfiles, Podman Quadlets, Ansible vars, docs, or logs.
- **Secret-Free Frontend:** Keep `mailox-web` 100% secret-free at build time and runtime.
- **Approved Security Policy Exception (Gmail OAuth Tokens in External MongoDB):** Encrypted end-user Gmail OAuth access and refresh tokens (encrypted with AES-256-GCM using per-record AAD and `key_version`) may be stored in the external MongoDB database outside Podman scope, while the wrapping key (`alpha-home-01-mailox-oauth-encryption-key`) and all application credentials remain strictly in OCI Vault `alpha-vault-01` and host RAM.
- **`deploy/config/oci-secrets.json` Active-Keys & Conditional Rules:** `deploy/config/oci-secrets.json` must declare only secrets actively consumed by Mailox. Conditional `when:` (and `when_nonempty:`) rules in `deploy/config/oci-secrets.json` are allowed for active feature toggles.
- **Strict Server & Secret Naming (`alpha-home-01`):** The host server name is strictly `alpha-home-01` (never `alpha-home-server`). All Mailox secrets on the host must follow `alpha-home-01-mailox-<service>-<credential-type>` using lowercase ASCII, digits, and hyphens `-` only, two-digit indexes (`01`, `02`), no version suffixes (`-v1`, `-v2`), and explicit database technology + `password` spelled out (e.g., `alpha-home-01-mailox-postgres-password`). Refer to [AGENTS.md](AGENTS.md) as the authoritative reference.
- **Canonical Repository Organization:**
  - `docs/`: Root architecture (`docs/architecture/`), authentication/Vault/SSH (`docs/authentication/` and `docs/authentication/runbooks/`), database (`docs/database/`), and deployment (`docs/deployment/`) documentation alongside `docs/PROGRESS.md` and `docs/history/`.
  - `deploy/`: Caddy configuration (`deploy/caddy/`), OCI secrets manifest (`deploy/config/oci-secrets.json`), rootless Podman Quadlets (`deploy/quadlet/`), and Ansible playbooks (`deploy/ansible/`).
  - `scripts/`: Authentication and OCI Vault mapping/naming validation scripts (`scripts/authentication/`), database helpers (`scripts/database/`), and deployment/healthcheck scripts (`scripts/deployment/`).
  - `.agents/skills/`: Single canonical directory for progressive agent skills (`manage-secrets`, `manage-database`, `deploy-service`, `git-commit`).
