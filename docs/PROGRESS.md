# Mailox Master Progress & Roadmap

All Mailox roadmap tasks and Gmail product phases are registered here using structured task IDs (`V1_001`–`V1_011`) prior to sprint loading in [SPRINT.md](../SPRINT.md), per [RULES.md](../RULES.md).

## V1 Gmail Product Phases

V1_007–V1_009 implementation and verification are documented in [Mail correctness](architecture/mail-correctness.md). Production enablement remains tracked separately in V1_006.

- [x] `V1_011` — **UI Overhaul, Multi-Route Workspace, In-Memory Caching & Gmail Sync Reliability**
  - Redesign public landing page with non-technical alternating feature sections, generated visuals, and interactive `PaperPlaneDrawerFooter`.
  - Redesign `/login` with `sign-in-3` split-screen layout wired to Mailox auth capabilities and OTP/OAuth flows.
  - Adopt 3-pane resizable `EmailApplication01` layout in `/inbox`, add `/chat`, `/phone`, and `/status` workspace routes with collapsible `WorkspaceSidebar`, curvy `strokeWidth={2}` icons, and liquid 60fps CSS transitions.
  - Add Redis-free in-memory TTL/LRU caching in `mailox-backend` and `mailox-web`, and fix Gmail token refresh, `MONGODB_DB` alignment, incoming attachment/`cid:` resolution, archive/search/label-count mismatches, and SSE `account_id` filtering.

- [x] `V1_007` — **Immutable send commands and delivery reconciliation**
  - Snapshot validated content and attachments, enforce idempotency, preserve attachment references, and reconcile uncertain sends without automatic redispatch.
- [x] `V1_008` — **Mailbox sync coordination and reliable checkpoints**
  - Renewable mailbox leases, stale-worker guards, durable notification generations, and backfill history catch-up with real MongoDB verification.
- [x] `V1_009` — **Inbox request lifecycle**
  - Extract request lifecycle hook, reject obsolete responses, coordinate pagination/SSE, and test account switching and logout.

- [x] `V1_001` — **Phase 1: Governance, Documentation, Skills & AI-Script Cleanup**
  - Reconcile `RULES.md` with `AGENTS.md` (Mailox naming, `deploy/` & `scripts/` paths, `--manifest` flag alignment, documentation exceptions, conditional `when:` rules, and AES-256-GCM Gmail OAuth token exception for external MongoDB).
  - Add `.agents/skills/git-commit/SKILL.md`, `docs/PROGRESS.md`, and root `SPRINT.md`.
  - Refresh root `README.md` (and service READMEs where outdated), archive `HelpingNotes/` into `docs/history/`, remove `load_dotenv()` from `mailox-ai` classification runtime, and consolidate AI dataset scripts into `services/mailox-ai/tests/features/email_classification/generate_dataset.py`.

- [x] `V1_002` — **Phase 2: Gmail OAuth Token Encryption & External MongoDB + GridFS Wiring**
  - Provision wrapping key rule `alpha-home-01-mailox-oauth-encryption-key` and `alpha-home-01-mailox-mongodb-password` in `deploy/config/oci-secrets.json` + RAM-only `fetch-oci-secrets.py` target materialization (`backend`, `mail-worker`, `migrate`).
  - Configure external MongoDB (outside Podman scope) + GridFS (`mail_attachment_blobs`) indexes in `services/mailox-db/mongo_indexes.py`, Ansible `deploy/ansible/roles/mongodb/`, and `AesGcmTokenCipher` with per-record AAD and `key_version` in `services/mailox-backend/app/mail/crypto.py`.

- [x] `V1_003` — **Phase 3: Gmail Account Linking, Backfill, Pub/Sub Push & Incremental Sync Engine**
  - Add Gmail OAuth mailbox-connect (`gmail.modify`), encrypted token persistence, `users.watch()` registration & renewal, OIDC Pub/Sub webhook (`/api/v1/mail/webhooks/google`), bounded 90-day backfill, `historyId` incremental sync worker, `nh3` HTML sanitization, and authenticated GridFS attachment streaming.

- [x] `V1_004` — **Phase 4: Compose, Drafts, Scheduling, Undo Send & NVIDIA AI Consent Adapter**
  - Implement atomic draft optimistic revision locking (`409 REVISION_CONFLICT`), magic-byte validated GridFS uploads, idempotent sending (`undo_pending` / `scheduled` / `queued`), Sent reconciliation (`in:sent rfc822msgid:...`), and consent-gated NVIDIA NIM adapter (`/api/v1/ai/*`) with prompt-injection delimiter guards.

- [x] `V1_005` — **Phase 5: Secret-Free Full Mail UI, Legal Pages & Multi-Viewport Suites (`mailox-web`)**
  - Build Gmail onboarding & multi-account manager, virtualized keyboard-navigable thread list, sandboxed HTML reader with remote-image blocking, composer drawer/full-screen with autosave conflict & schedule/Undo Send, Settings tabs + AI consent toggle, and unauthenticated `/privacy` + `/terms` routes with unit & Playwright E2E coverage.

- [ ] `V1_006` — **Phase 6: Production Enablement & Google Verification Launch**
  - [x] Ship Ansible host MongoDB role, `mail-worker` deploy/healthcheck integration, Caddy SSE `flush_interval -1`, and CI/CD pipelines.
  - [ ] Operator enablement on `alpha-home-01`: provision `alpha-home-01-mailox-mongodb-password`, `alpha-home-01-mailox-oauth-encryption-key`, flip `gmail_sync_enabled` & `mongodb_host_install_enabled`, run Ansible bootstrap, and complete Google `gmail.modify` + CASA Tier 2 public verification.

## Infrastructure & Cloud Database Migration

- [ ] `V1_010` — **Neon PostgreSQL 18 Readiness, Auto-Suspend & Cloud Migration**
  - [x] Phase 1: Neon auto-suspend backend readiness (`DB_POOL_MIN_SIZE=0`, `max_idle`, `auth/worker.py` adaptive idle backoff, `/livez` container liveness probe).
  - [x] Phase 2: OCI Vault & deploy manifest split — `alpha-home-01-mailox-neon-*-postgres-password` Vault alignment, `oci-secrets.json` / `fetch-oci-secrets.py` split (`mailox_app` pooled vs `mailox_migrate` direct + `sslmode=require`), Ansible/deploy `POSTGRES_CLOUD_ENABLED` support, and updated docs preserving the MongoDB + GridFS design for future Atlas enablement.
  - [x] Phase 3: Disposable Neon branch (`rehearsal-migration`) PG 18.7 rehearsal (migrations `0001`–`0005` + `mailox_app`/`mailox_backup` `pg_dump`/`pg_restore` parity drill), `docs/database/runbooks/migrate-to-neon.md`, and updated `services/mailox-db/README.md` + `docs/database/runbooks/run-migrations.md`.
  - [x] Phase 4a: Approved production cutover to `alpha-home-01-mailox-postgres` (`2026-12-11T12:44:54Z`, PG 18.7, zero-diff 13-table parity, live `mailox.me` + outbox + auto-suspend/wake verified; `mailox-postgres-data` and `pre-cutover-20261211124306` held for rollback).
  - [ ] Phase 4b: DataOps registration in `/home/opc/services/dataops`, encrypted backup to `alpha-database-backups`, isolated restore drill, and hold closure (pending DataOps Phases 0–4 implementation & OCI Object Storage bucket/IAM).
