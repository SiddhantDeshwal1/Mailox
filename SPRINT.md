# Active Sprint

- **Author/Assignee:** @siddhantdeshwal1
- **Task:** V1_001..V1_006 - Audit Remediation & Full Gmail/MongoDB/AI Product Implementation
- **Started:** 2026-12-10 09:06:00
- **Finished:** 2026-12-10 09:42:00

## Phase 1 Checklist (`V1_001`)

- [x] Reconcile `RULES.md` with `AGENTS.md` (Mailox scope, `deploy/` & `scripts/`, `AGENTS.md` authoritative on conflicts)
- [x] Document approved security exception (AES-256-GCM Gmail OAuth tokens with per-record AAD & `key_version` in external MongoDB; `alpha-home-01-mailox-oauth-encryption-key` strictly in OCI Vault + host RAM)
- [x] Document canonical documentation exceptions (`README.md`, `AGENTS.md`, `RULES.md`, `SPRINT.md`, `.agents/skills/*/SKILL.md`) and `when:` rule allowance
- [x] Align `--config` references to `--manifest` across `AGENTS.md`, `manage-secrets/SKILL.md`, and secret runbooks
- [x] Create `.agents/skills/git-commit/SKILL.md`
- [x] Register `V1_001`–`V1_006` in `docs/PROGRESS.md` and initialize `SPRINT.md`
- [x] Rewrite root `README.md` (and refresh service READMEs where needed) to reflect full Mailox architecture
- [x] Archive `HelpingNotes/Main.md` and `HelpingNotes/report.md` to `docs/history/` and remove `HelpingNotes/`
- [x] Remove `load_dotenv()` / `dotenv` imports from `mailox-ai` classification service modules
- [x] Consolidate `generate_emails.py` and `update_emails.py` into `services/mailox-ai/tests/features/email_classification/generate_dataset.py` with argparse CLI and delete root duplicates

## Sprint Progress Summary (`V1_001`–`V1_006`)

- [x] `V1_001` — Phase 1: Governance, Documentation, Skills & AI-Script Cleanup
- [x] `V1_002` — Phase 2: Gmail OAuth Token Encryption & External MongoDB + GridFS Wiring
- [x] `V1_003` — Phase 3: Gmail Account Linking, Backfill, Pub/Sub Push & Incremental Sync Engine
- [x] `V1_004` — Phase 4: Compose, Drafts, Scheduling, Undo Send & NVIDIA AI Consent Adapter
- [x] `V1_005` — Phase 5: Secret-Free Full Mail UI, Legal Pages & Multi-Viewport Suites (`mailox-web`)
- [ ] `V1_006` — Phase 6: Infra/Deployment code ready; awaiting operator Vault keys & Google public verification to flip production flags live
