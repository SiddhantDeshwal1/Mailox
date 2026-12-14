# Active Sprint

## UI Overhaul, Multi-Route Workspace, In-Memory Caching & Gmail Sync Reliability (`V1_011`)

- **Author/Assignee:** @siddhantdeshwal1
- **Task:** V1_011 — UI Overhaul, Multi-Route Workspace, In-Memory Caching & Gmail Sync Reliability
- **Started:** 2026-12-14 22:00:00
- **Finished:** 2026-12-14 22:47:00
- [x] Register `V1_011` in `docs/PROGRESS.md` and `SPRINT.md`
- [x] Backend reliability & caching: `TtlLruCache` (`app/cache.py`), `MONGODB_DB` fallback, OAuth token refresh on mail API calls, incoming attachment/`cid:` endpoint, `starred`/Gmail remote search, label counts, and SSE `account_id` filtering
- [x] Frontend shared UI primitives (`@base-ui/react`, `react-resizable-panels`, `sidebar`, `sign-in-3`, `paper-plane-drawer-footer`) with curvy `strokeWidth={2}` icons and liquid 60fps CSS transitions
- [x] Redesigned home page (`/`) with alternating feature sections + generated visuals + `PaperPlaneDrawerFooter`, and split-screen `/login` (`sign-in-3`) wired to live capabilities & OTP
- [x] Multi-route workspace (`/inbox`, `/chat`, `/phone`, `/status`) with `EmailApplication01` 3-pane layout, live backend + preview wiring, and client in-memory TTL caching
- [x] Full backend & frontend unit, lint, typecheck, build, and Playwright E2E test pass

Validation: 66 backend tests passed (7 skipped without `NEON_TEST_DATABASE_URL`), Ruff lint passed, `validate-secret-names.py` passed, Prettier/ESLint/`tsc --noEmit` passed, 66 frontend unit tests (11 files) passed, Next.js production build succeeded across 18 routes, and 35 Playwright E2E tests passed (1 desktop-only test skipped on `mobile-chrome`).

## Neon PostgreSQL 18 Readiness, Auto-Suspend & Cloud Migration (`V1_010`)

- **Author/Assignee:** @siddhantdeshwal1
- **Task:** V1_010 — Neon PostgreSQL 18 Readiness, Auto-Suspend & Cloud Migration
- **Started:** 2026-12-11 17:48:00
- [x] Register `V1_010` in `docs/PROGRESS.md` and `SPRINT.md`, and update `services/mailox-backend/README.md` + `docs/architecture/overview.md`
- [x] Phase 1 (Liveness Probe): Add `GET /livez` endpoint and switch container `HEALTHCHECK` away from `/healthz` so liveness checks do not wake auto-suspended Neon compute
- [x] Phase 1 (Auto-Suspend Readiness): Support `DB_POOL_MIN_SIZE=0`, `DB_POOL_MAX_IDLE_SECONDS` (`max_idle`), `OUTBOX_WORKER_MAX_IDLE_SECONDS` adaptive idle backoff in `app/auth/worker.py`, `docker-compose.yml` `/livez` healthcheck, and short-lived SSE DB checkout in `app/mail/router.py` (59 backend tests + 18 OCI secrets tests + `ruff` passed; 16 Mongo integration tests skipped locally without `MAILOX_TEST_MONGODB_URL`)
- [x] Phase 2 (OCI Vault & Deploy Split): `alpha-home-01-mailox-neon-*-postgres-password` Vault alignment, `oci-secrets.json` / `fetch-oci-secrets.py` split (`mailox_app` pooled vs `mailox_migrate` direct + `sslmode=require`), Ansible/deploy `POSTGRES_CLOUD_ENABLED` support, and updated docs preserving the MongoDB + GridFS design for future Atlas enablement (`validate-secret-names.py`, 20 OCI secrets tests, 17 DB tests + 9 subtests, `bash -n`, and YAML/J2 checks passed)
- [x] Phase 3 (Neon Rehearsal & Runbook): Disposable Neon branch (`rehearsal-migration`) PG 18.7 migrations `0001`–`0005` + `mailox_app`/`mailox_backup` `pg_dump`/`pg_restore` parity drill, `docs/database/runbooks/migrate-to-neon.md`, and updated `services/mailox-db/README.md` + `docs/database/runbooks/run-migrations.md`
- [x] Phase 4a (Production Cutover): Switched `alpha-home-01` production to Neon `alpha-home-01-mailox-postgres` (`tiny-shadow-23142660`, PG 18.7, `2026-12-11T12:44:54Z`) with exact 13-table + `0001`–`0005` + sequence parity, live `https://mailox.me` auth/OTP/outbox (`delivered`) checks, guarded `mailox-auto-deploy.service` (`mailox-postgres.service` stopped, `mailox-postgres-data` + `pre-cutover-20261211124306` retained for rollback), and verified Neon auto-suspend (`idle`) -> `/healthz` auto-wake (`1.76s`). Note: with `OUTBOX_WORKER_MAX_IDLE_SECONDS=360` and `DB_POOL_MAX_IDLE_SECONDS=60`, idle connections leave 0s margin before Neon's `300s` auto-suspend when the worker is active.
- [ ] Phase 4b (DataOps & Hold Closure): Register `alpha-home-01-mailox-postgres` (`mailox_backup`) in `/home/opc/services/dataops`, verify encrypted backup to `alpha-database-backups` + isolated restore drill, then close local `mailox-postgres-data` and `pre-cutover-*` hold (pending DataOps Phases 0–4 implementation and OCI Object Storage IAM/bucket setup).

The existing V1_006 production-enablement task remains pending below.

## Approved correctness improvements

- **Author/Assignee:** @siddhantdeshwal1
- **Task:** V1_007–V1_009 — Approved low-level design implementation
- **Started:** 2026-12-10 15:35:26
- **Finished:** 2026-12-11 08:09:36
- [x] V1_007: Immutable sending and reconciliation
- [x] V1_008: Mailbox coordination and checkpoint catch-up
- [x] V1_009: Inbox request lifecycle
- [x] Dependency-complete backend, MongoDB integration, and frontend verification

Validation: 62 backend tests (including real MongoDB), 17 database tests plus 9 subtests, 60 frontend unit tests, and 33 browser tests passed; one desktop-only browser case is intentionally skipped on mobile. Ruff, ESLint, type checking, formatting checks, secret-name validation, CI YAML parsing, and the production build passed. See [implementation and rollout notes](docs/architecture/mail-correctness.md).

The existing V1_006 production-enablement task remains pending below.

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
