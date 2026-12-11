# Mailox Architecture Overview

This document describes the production system topology of **Mailox** (`mailox.me`) and its **Alpha Infrastructure** layout on Oracle Cloud Infrastructure (OCI).

## 1. Mailox System Topology

Mailox uses a **same-origin architecture** behind Caddy on `alpha-home-01`, separating the secret-free web frontend from the API, background workers (`mailox-outbox-worker` and `mailox-mail-worker`), AI classifier, internal-only PostgreSQL database, and external native OS MongoDB + GridFS service (`mongod.service` outside Podman).

```mermaid
flowchart LR
    Client["Browser / API Client"] -->|HTTPS 443| Caddy["Caddy (mailox.me)"]
    Caddy -->|"/healthz, /api/v1/*"| Backend["mailox-backend (127.0.0.1:8200)"]
    Caddy -->|"UI routes /*"| Web["mailox-web (127.0.0.1:3002)"]

    subgraph Podman["Rootless Podman Bridge: mailox-net (internal)"]
        Backend -->|"5432 (internal only)"| Postgres["mailox-postgres (Postgres 16 Alpine)"]
        Migrate["mailox-db-migrate"] -->|"advisory lock + SQL"| Postgres
        Outbox["mailox-outbox-worker"] -->|"5432 (internal only)"| Postgres
        MailWorker["mailox-mail-worker"] -->|"5432 (internal only)"| Postgres
        Outbox -->|"private network"| AI["mailox-ai"]
        Backend -->|"private network"| AI
    end

    subgraph HostOS["Host OS Outside Podman (alpha-home-01)"]
        Mongo["mongod.service (MongoDB + GridFS)<br/>127.0.0.1 + Podman gateway :27017"]
    end

    Backend -->|"host.containers.internal:27017<br/>SCRAM-SHA-256"| Mongo
    MailWorker -->|"host.containers.internal:27017<br/>SCRAM-SHA-256"| Mongo
    Migrate -->|"migrate-mongo (host.containers.internal:27017)"| Mongo
```

### Service Responsibilities

| Component | Bind / Network | Role | Secret Posture |
| --- | --- | --- | --- |
| **Caddy** | `0.0.0.0:80, 443` | TLS termination, HTTP->HTTPS and `www.mailox.me` -> `mailox.me` redirect, same-origin reverse proxy with `flush_interval -1` on SSE routes (`/api/v1/mail/events`, `/api/v1/ai/*`) | TLS certs only |
| **`mailox-web`** | `127.0.0.1:3002` (container `3000`) | Next.js App Router web UI | **100% secret-free** (never receives DB, Vault, or signing secrets) |
| **`mailox-backend`** | `127.0.0.1:8200` + `mailox-net` | Core REST API (`/livez` liveness, `/healthz` DB/store readiness, `/api/v1/*`), auth, ingestion, account state | RAM-injected runtime secrets from OCI Vault |
| **`mailox-outbox-worker`** | `mailox-net` (no host port) | Asynchronous outbox processor for auth emails, delivery, and retries (`python -m app.auth.worker`; supports adaptive idle backoff for Neon auto-suspend) | RAM-injected runtime secrets from OCI Vault |
| **`mailox-mail-worker`** | `mailox-net` (no host port) | Asynchronous Gmail sync, watch renewal, and AI triage worker (`python -m app.mail.worker`; idles when `GMAIL_SYNC_ENABLED=false`) | RAM-injected runtime secrets (`mail-worker.env`) from OCI Vault |
| **`mailox-postgres`** | `mailox-net:5432` (**never** host-published) | PostgreSQL 16 Alpine auth/account datastore (migrating under `V1_010` to Neon PostgreSQL 18.7 `alpha-home-01-mailox-postgres` / `tiny-shadow-23142660` in `aws-ap-southeast-1` with auto-suspend readiness and `sslmode=require`) | Password injected via `%t/mailox-pg` tmpfs (`ExecStartPre`/`ExecStartPost`) |
| **`mongod.service`** | Native host OS (`127.0.0.1` + Podman gateway `:27017`, outside Podman) | MongoDB + GridFS mail, threads, and attachment store (`mailox_mail`), gated by `GMAIL_SYNC_ENABLED` | SCRAM-SHA-256 credentials from `alpha-home-01-mailox-mongodb-password` |
| **`mailox-db-migrate`** | `mailox-net` (one-shot) | Advisory-locked forward-only SQL migrator (`0001..0005`), idempotent `$argon2id$` owner seeder, and conditional `migrate-mongo` index initializer | RAM-injected DB credentials |
| **`mailox-ai`** | Private / `mailox-net` | Python NLP spam filter and hierarchical email category classifier (`services/mailox-ai`) | No public exposure |

> [!IMPORTANT]
> `mailox-web` must remain **100% secret-free**. All authenticated browser requests flow same-origin through Caddy (`https://mailox.me/api/v1/*`) directly to `mailox-backend` on `127.0.0.1:8200`.

### Probe Separation & Neon PostgreSQL 18.7 Auto-Suspend Readiness (`V1_010`)

- **`GET /livez` (Container Liveness) vs `GET /healthz` (DB & Store Readiness):** `mailox-backend` exposes `GET /livez` for container `HEALTHCHECK` probes without querying PostgreSQL or MongoDB, preventing periodic liveness checks from waking an auto-suspended Neon compute. `GET /healthz` performs active dependency readiness checks (`SELECT 1` against PostgreSQL, plus MongoDB `mailox_mail` connectivity when `GMAIL_SYNC_ENABLED=true` or `MONGODB_URL` is configured).
- **Neon Auto-Suspend & Connection Split:** Under `V1_010`, backend pooling supports `DB_POOL_MIN_SIZE=0`, idle connection expiration (`DB_POOL_MAX_IDLE_SECONDS` / `max_idle`), and adaptive idle backoff in `app.auth.worker` (`OUTBOX_WORKER_MAX_IDLE_SECONDS`), alongside split PostgreSQL endpoints (`mailox_app` pooled, `mailox_migrate` direct, `mailox_backup` DataOps with `sslmode=require`).
- **MongoDB + GridFS Mail Store Preservation:** The external MongoDB + GridFS design (`mongod.service` / future MongoDB Atlas enablement) remains unchanged and active whenever `GMAIL_SYNC_ENABLED=true` for Gmail messages, threads, and attachments.

---

## 2. Alpha Infrastructure Layout (OCI)

All Mailox cloud infrastructure resides inside the `alpha` namespace on OCI, organized strictly according to the [Server & OCI Resource Naming Standard](./servers.md).

### Compute Tier

| Hostname | Role | Status | Primary Workload |
| --- | --- | --- | --- |
| `alpha-home-01` | Primary Mailox application host | Active | Caddy, `mailox-web`, `mailox-backend`, `mailox-outbox-worker`, `mailox-mail-worker`, `mailox-postgres`, `mailox-db-migrate`, external native OS `mongod.service` |
| `alpha-infra-02` | Supporting infrastructure host | Active | Shared infrastructure / operational tooling |
| `alpha-db-01` | Dedicated PostgreSQL host | Future | Isolated database host in `alpha-subnet-private-01` when DB scales out from `alpha-home-01` |

### Networking Tier (`alpha-vcn-01`)

- **`alpha-vcn-01`**: Primary Virtual Cloud Network hosting all `alpha` subnets and gateways.
- **`alpha-subnet-public-01`**: Public subnet for internet-facing ingress hosts (`alpha-home-01`).
- **`alpha-subnet-private-01`**: Private subnet for internal workloads and future `alpha-db-01`.
- **`alpha-igw-01`**: Internet Gateway attached to `alpha-vcn-01` providing public routing for `alpha-subnet-public-01`.

See [Network Architecture](./network.md) for route tables, security lists, NSGs, Caddy routing, and `mailox-net` bridge details.

### Security & Secret Management Tier

| OCI Resource | Purpose |
| --- | --- |
| `alpha-vault-01` | OCI Vault storing encrypted Mailox secrets and the `versions.json` deployment manifest |
| `alpha-key-01` | KMS master encryption key protecting secrets in `alpha-vault-01` |
| `alpha-dg-instances-01` | OCI Dynamic Group matching authorized compute instances (including `alpha-home-01`) |
| `alpha-policy-vault-read-01` | IAM policy granting `alpha-dg-instances-01` read-only access to secret bundles in `alpha-vault-01` |

### Mailox Secret Scoping & Naming Rules

All secrets provisioned for Mailox on `alpha-home-01` use the host-and-service prefix `alpha-home-01-mailox-*`:

- **Lowercase and hyphens only** (no underscores, spaces, or uppercase characters).
- **Mailox-only scope**: every Mailox secret is prefixed with `alpha-home-01-mailox-*` so permissions and rotation remain isolated to Mailox.
- **Explicit database technology**: PostgreSQL secrets MUST spell out `postgres` (for example, `alpha-home-01-mailox-postgres-password`) — **never** `*-database-password` or `*-pass`.
- **No encoded secret versions in names**: do not append `-v1` or `-v2` to secret names; OCI Vault tracks secret versions natively.
- **RAM-only runtime delivery**: secrets are fetched via Instance Principals and injected in memory (systemd `%t/mailox-pg` tmpfs or `deploy.sh` RAM injection) and are never committed to Git or exposed to `mailox-web`.

---

## 3. Related Documentation

- [Network Architecture](./network.md) — OCI VCN topology, Caddy same-origin routing, and `mailox-net` bridge isolation.
- [Server & OCI Resource Naming](./servers.md) — Canonical naming tables and all 7 strict naming rules.
- [Database Architecture & Operations](../database/README.md) — `services/mailox-db`, advisory-locked migrations, and owner seeding.
- [Deployment Architecture & Rollouts](../deployment/README.md) — 2-minute `versions.json` polling, candidate-port health gates, and rollbacks.
- [deploy/caddy/mailox.caddy](../../deploy/caddy/mailox.caddy) — Caddy reverse proxy configuration.
- [services/mailox-web/README.md](../../services/mailox-web/README.md) — Frontend service documentation.
- [services/mailox-backend/README.md](../../services/mailox-backend/README.md) — Core API service documentation.
- [services/mailox-db/README.md](../../services/mailox-db/README.md) — Database service documentation.
