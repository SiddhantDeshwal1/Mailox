# Mailox

Intelligent email management and classification platform served at `https://mailox.me` on Oracle Cloud Infrastructure (`alpha-home-01`).

Mailox combines a **100% secret-free Next.js frontend**, a **FastAPI backend and durable worker tier**, **internal PostgreSQL** for identity and transactional outbox state, **external MongoDB + GridFS** for synced mail and attachments, and a **two-stage NLP classifier (`mailox-ai`)** — all deployed behind Caddy using rootless Podman Quadlets, OCI Vault (`alpha-vault-01`), Instance Principals, and RAM-only secret materialization.

---

## Architecture Overview

```text
Browser / Client
   │  HTTPS (443)
   ▼
Caddy Reverse Proxy (mailox.me)
   ├── /*                     ──▶ mailox-web (127.0.0.1:3002, Next.js, 100% secret-free)
   └── /healthz, /api/v1/*    ──▶ mailox-backend (127.0.0.1:8200, FastAPI)
                                     ├── mailox-postgres (mailox-net:5432, internal only)
                                     ├── mailox-outbox-worker / mail workers (mailox-net)
                                     ├── mailox-ai (two-stage spam + category classifier)
                                     └── External MongoDB + GridFS (outside Podman scope)
```

### Core Services & Data Stores

| Component | Path | Responsibility | Secret & Network Posture |
| --- | --- | --- | --- |
| **`mailox-web`** | [services/mailox-web](services/mailox-web/README.md) | Next.js App Router frontend, `/login` (Sign in / Sign up + Google OAuth + OTP), legal pages, Zustand in-memory access tokens | **100% secret-free**; bound to `127.0.0.1:3002` |
| **`mailox-backend`** | [services/mailox-backend](services/mailox-backend/README.md) | FastAPI REST API (`/healthz`, `/api/v1/auth/*`), Argon2id auth, HS256 JWT + `mailox_refresh` cookie rotation, PKCE OAuth, signup/login OTP | RAM-injected `.env` (`0600`) from `alpha-vault-01`; bound to `127.0.0.1:8200` |
| **`mailox-outbox-worker` & Mail Workers** | [services/mailox-backend](services/mailox-backend/README.md) | `FOR UPDATE SKIP LOCKED` transactional outbox worker (Resend OTP & welcome delivery) and async mail sync/classification workers | `mailox-net` internal only; RAM-injected `.env` (`0600`) |
| **`mailox-postgres` & `mailox-db`** | [services/mailox-db](services/mailox-db/README.md) | PostgreSQL 16 Alpine primary auth/session/outbox DB + advisory-locked forward-only SQL migrator (`0001`–`0003`) & `seed-owner` CLI | `mailox-net:5432` only (never host-published); tmpfs `%t/mailox-pg` password injection |
| **External MongoDB + GridFS** | *(External to Podman)* | Synced mail threads/messages, GridFS attachments, and AES-256-GCM encrypted end-user Gmail OAuth tokens (per-record AAD & `key_version`) | Runs outside Podman scope; wrapping key (`alpha-home-01-mailox-oauth-encryption-key`) & credentials stay in `alpha-vault-01` + host RAM |
| **`mailox-ai`** | `services/mailox-ai` | Two-stage Python email classifier: BERT-tiny spam filter (`spam_detection.py`) + Gemma 2 9B Q4_K_M hierarchical classifier (`category_detection.py`) | Reads config purely from process env (RAM-injected, no `.env` files) |

---

## Security & Secret Governance

- **OCI Vault + Instance Principal + RAM Only:** On `alpha-home-01`, `scripts/authentication/fetch-oci-secrets.py` authenticates via OCI Instance Principals (`alpha-dg-instances-01` + `alpha-policy-vault-read-01`) against `alpha-vault-01`, validates `deploy/config/oci-secrets.json` (including conditional `when:` / `when_nonempty:` feature-toggle rules), and atomically writes `0600` target env files into volatile RAM (`$XDG_RUNTIME_DIR` / `/dev/shm`).
- **Zero Secrets in Git or `mailox-web`:** No plaintext passwords, API keys, JWT secrets, OAuth client secrets, or encryption keys exist in Git, container images, or `mailox-web`.
- **Gmail OAuth Token Exception:** End-user Gmail OAuth access/refresh tokens are encrypted with AES-256-GCM (per-record AAD and `key_version`) before storage in the external MongoDB database; the wrapping key (`alpha-home-01-mailox-oauth-encryption-key`) remains strictly in `alpha-vault-01` and host RAM.
- **Authoritative Rules:** See [AGENTS.md](AGENTS.md) (authoritative on security/naming conflicts) and [RULES.md](RULES.md).

---

## Deployment Flow (Oracle VPS `alpha-home-01`)

Mailox uses a pull-based, health-gated rollout flow with zero VPS SSH secrets stored in GitHub CI:

1. **Host Bootstrap (`deploy/ansible/`):** Provisions Caddy ([deploy/caddy/mailox.caddy](deploy/caddy/mailox.caddy)), rootless Podman Quadlets ([deploy/quadlet/](deploy/quadlet/)), `/opt/mailox/bin/` operational scripts, and systemd timers.
2. **2-Minute Pull Poll (`scripts/deployment/pull-deploy.sh`):** Polls `versions.json` in `alpha-vault-01` via Instance Principal and verifies 3-image `org.opencontainers.image.revision` parity (`mailox-web`, `mailox-backend`, `mailox-db-migrate`).
3. **Health-Gated RAM Deploy (`scripts/deployment/deploy.sh`):** Materializes RAM-only env files, syncs PostgreSQL role credentials, runs advisory-locked migrations, boots candidate containers on `127.0.0.1:18200` & `127.0.0.1:13002`, executes synthetic probes via `scripts/deployment/healthcheck.sh`, and promotes to `127.0.0.1:8200` & `127.0.0.1:3002` — automatically rolling back on failure.

---

## Repository Structure

```text
Mailox/
├── AGENTS.md                   # Authoritative security, naming & documentation index
├── RULES.md                    # Project governance, sprint workflow & policy exceptions
├── SPRINT.md                   # Active sprint tracking & phase checklist
├── docker-compose.yml          # Local development stack (Postgres, migrate, backend, worker, web)
├── .agents/skills/             # Agent skills (manage-secrets, manage-database, deploy-service, git-commit)
├── deploy/                     # Caddy config, oci-secrets.json manifest, Quadlets & Ansible
├── docs/                       # Architecture, auth/Vault, database, deployment, PROGRESS.md & history/
├── scripts/                    # Authentication, database & deployment operational scripts
└── services/
    ├── mailox-web/             # Next.js App Router frontend (secret-free)
    ├── mailox-backend/         # FastAPI API & transactional outbox worker
    ├── mailox-db/              # PostgreSQL SQL migrations & owner seeding CLI
    └── mailox-ai/              # Python NLP spam & hierarchical email classification service
```

---

## Quick Verification

```bash
# Validate OCI secret naming and manifest rules
python3 scripts/authentication/validate-secret-names.py --manifest deploy/config/oci-secrets.json

# Verify Vault & RAM env health (on alpha-home-01)
bash scripts/authentication/check-vault-health.sh

# Verify service health (on alpha-home-01)
bash scripts/deployment/healthcheck.sh
```
