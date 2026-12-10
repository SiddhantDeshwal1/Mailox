---
name: git-commit
description: Mailox pre-commit governance and git commit workflow. Verifies docs/PROGRESS.md and SPRINT.md registration, runs secret-name and diff security checks, enforces structured commit formatting, and archives completed notes to docs/history/.
---

# Git Commit Workflow

Standardizes staging, governance verification, security checks, commit formatting, and post-commit documentation archiving for Mailox.

## When to Use

Trigger this skill before staging or creating any git commit in Mailox.

## Pre-Commit Checklist

### 1. Progress & Sprint Verification (`docs/PROGRESS.md` & `SPRINT.md`)
1. Confirm the active task ID (`V1_XXX`) is registered in [docs/PROGRESS.md](../../../docs/PROGRESS.md).
2. Confirm [SPRINT.md](../../../SPRINT.md) reflects the active task metadata:
   - `Author/Assignee` tagged with GitHub handle (for example, `@siddhantdeshwal1`).
   - `Task: V1_XXX - <Task Name>`.
   - `Started: YYYY-MM-DD HH:MM:SS` and, when sprint work concludes prior to commit, `Finished: YYYY-MM-DD HH:MM:SS`.
   - Subtask checkboxes accurately updated (`- [x]` / `- [ ]`).
3. Keep `SPRINT.md` at the repository root — **never** move `SPRINT.md` to `docs/history/`.
4. When a task in `SPRINT.md` is completed, update its checkbox in `docs/PROGRESS.md`.

### 2. Security & Hygiene Checks
Run these non-secret-exposing checks before `git commit`:

```bash
# 1. Validate OCI Vault secret names and manifest rules
python3 scripts/authentication/validate-secret-names.py --manifest deploy/config/oci-secrets.json

# 2. Check staged/unstaged whitespace, conflict markers, and trailing errors
git diff --check

# 3. Inspect staged file list to ensure no .env*, credentials, keys, or scratch files are included
git status --short
git diff --cached --name-only
```

Verify in the staged diff:
- **Zero secrets in Git:** No plaintext passwords, API keys, JWT secrets, OAuth client secrets, encryption keys, `.env*` files, or PEM keys.
- **Secret-free frontend:** `services/mailox-web/` has zero database, JWT, OAuth, or Vault credentials in build args, code, or config.
- **Alpha naming compliance:** Any OCI resource or Vault secret identifiers follow `alpha-home-01-mailox-*` (lowercase ASCII, digits, hyphens only, two-digit indexes, no version suffixes).

### 3. Structured Commit Formatting
Use Conventional Commits matching repository history:

```text
<type>(<scope>): <concise imperative summary>

[optional body explaining why and key architectural/governance notes]
```

Common types and scopes:
- `feat(auth|web|backend|ai|db)`: New product capabilities
- `fix(auth|web|backend|systemd|deploy)`: Bug fixes
- `docs(governance|architecture|auth|deploy)`: Documentation updates
- `chore(deploy|repo|skills)`: Maintenance, skills, manifests, or cleanup
- `refactor(<scope>)`: Code restructuring without behavior change

Never include secret values, internal tokens, or unredacted credentials in commit messages.

### 4. Post-Commit Archiving (`docs/history/`)
- Move any completed temporary implementation notes, analysis reports, or scratchpad markdown files into `docs/history/` (for example, `docs/history/<Topic>-<Name>.md`).
- **Canonical Exceptions (do NOT move to `docs/history/`):**
  - Root `README.md`, `AGENTS.md`, `RULES.md`, `SPRINT.md`
  - `.agents/skills/*/SKILL.md`
  - Service-local `services/*/README.md`
  - Active docs under `docs/` (`docs/PROGRESS.md`, `docs/architecture/`, `docs/authentication/`, `docs/database/`, `docs/deployment/`)
