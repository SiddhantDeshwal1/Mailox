# Network Architecture

This document defines the OCI network layout (`alpha-vcn-01`), host-level Caddy same-origin routing on `alpha-home-01`, and the isolated `mailox-net` Podman bridge.

## 1. OCI VCN & Subnet Architecture (`alpha-vcn-01`)

All network resources follow the `<namespace>-<resource-type>-<purpose>-<index>` naming convention defined in [Server & OCI Resource Naming](./servers.md).

```mermaid
flowchart TB
    Internet(("Internet")) <--> IGW["alpha-igw-01"]
    Internet <-- "Outbound only" --> NAT["alpha-nat-01"]

    subgraph VCN["alpha-vcn-01"]
        IGW <--> RTPub["alpha-rt-public-01"]
        RTPub <--> PubSub["alpha-subnet-public-01<br/>(alpha-home-01)"]

        NAT --> PrivSub["alpha-subnet-private-01<br/>(future alpha-db-01)"]
        PrivSub --- SLPriv["alpha-sl-private-01"]
        PrivSub --- NSGDb["alpha-nsg-db-01 (5432)"]
        PubSub -->|"Internal VCN traffic"| NSGDb
    end
```

### OCI Networking Components

| Resource Name | Type | Purpose |
| --- | --- | --- |
| `alpha-vcn-01` | Virtual Cloud Network | Primary VCN containing public and private tiers |
| `alpha-subnet-public-01` | Public Subnet | Hosts internet-facing edge compute (`alpha-home-01`) |
| `alpha-subnet-private-01` | Private Subnet | Hosts internal services and future dedicated DB (`alpha-db-01`) with no public IPs |
| `alpha-igw-01` | Internet Gateway | Provides bidirectional internet access for `alpha-subnet-public-01` |
| `alpha-nat-01` | NAT Gateway | Provides outbound-only internet egress (OS updates, GHCR pulls, OCI API) for `alpha-subnet-private-01` |
| `alpha-rt-public-01` | Route Table | Routes `0.0.0.0/0` from `alpha-subnet-public-01` to `alpha-igw-01` |
| `alpha-sl-private-01` | Security List | Default ingress/egress guardrails for `alpha-subnet-private-01` (denies public inbound traffic) |
| `alpha-nsg-db-01` | Network Security Group | Restricts PostgreSQL TCP `5432` ingress strictly to authorized Mailox backend/worker instances |

---

## 2. Caddy Same-Origin Routing (`alpha-home-01`)

On `alpha-home-01`, **Caddy** is the sole listener bound to public ports `80` and `443`. All application containers bind strictly to `127.0.0.1` loopback ports or stay internal to `mailox-net`.

### Routing Rules

| Host / Path | Upstream Target | Service | Notes |
| --- | --- | --- | --- |
| `www.mailox.me/*` | `https://mailox.me{uri}` | Redirect | Permanent canonical redirect |
| `mailox.me/healthz` | `127.0.0.1:8200` | `mailox-backend` | Backend liveness/readiness health probe |
| `mailox.me/api/v1/mail/events` | `127.0.0.1:8200` | `mailox-backend` | SSE mail event stream (`flush_interval -1`) |
| `mailox.me/api/v1/ai/*` | `127.0.0.1:8200` | `mailox-backend` | AI endpoints including SSE streaming (`flush_interval -1`) |
| `mailox.me/api/v1/*` | `127.0.0.1:8200` | `mailox-backend` | All authenticated and public v1 API routes |
| `mailox.me/*` (all other paths) | `127.0.0.1:3002` | `mailox-web` | Next.js App Router UI and static assets |

See [deploy/caddy/mailox.caddy](../../deploy/caddy/mailox.caddy) for the Caddy configuration file.

### Why Same-Origin?

1. **Zero CORS complexity**: Browser requests to `/api/v1/*` share the `https://mailox.me` origin with the UI, eliminating CORS preflight requests.
2. **Secure session cookies**: `HttpOnly`, `SameSite=Lax`/`Strict`, `Secure` cookies set by `mailox-backend` work natively without cross-site cookie exceptions.
3. **Secret-free frontend**: `mailox-web` never proxies secrets or connects to PostgreSQL; backend API requests bypass Next.js entirely at the Caddy edge.
4. **Loopback-only upstreams**: Neither `127.0.0.1:3002` nor `127.0.0.1:8200` is reachable from outside `alpha-home-01`.

### Candidate Rollout Ports

During health-gated deployments (`scripts/deployment/deploy.sh`), candidate containers bind to isolated loopback ports before replacing the active slots:

| Service | Active Loopback Port | Candidate Loopback Port |
| --- | --- | --- |
| `mailox-backend` | `127.0.0.1:8200` | `127.0.0.1:18200` |
| `mailox-web` | `127.0.0.1:3002` | `127.0.0.1:13002` |

Candidate ports are probed locally by `healthcheck.sh` and never receive public traffic until all health checks and synthetic probes pass.

---

## 3. Isolated Podman Bridge (`mailox-net`)

Application containers communicate over a dedicated rootless Podman bridge network named **`mailox-net`**.

- **Internal DNS**: Containers on `mailox-net` resolve each other by service/container name (for example, `mailox-postgres`, `mailox-backend`, `mailox-ai`).
- **PostgreSQL `5432` is internal-only**: `mailox-postgres` binds port `5432` **only** inside `mailox-net`. Host port publishing (`-p 5432:5432` or `PublishPort=...:5432`) is strictly prohibited.
- **Least-privilege attachment**:
  - Attached to `mailox-net`: `mailox-postgres`, `mailox-db-migrate`, `mailox-backend`, `mailox-outbox-worker`, `mailox-mail-worker`, `mailox-ai`.
  - Excluded from `mailox-postgres` and MongoDB access: `mailox-web` never connects to PostgreSQL or MongoDB and remains completely decoupled from the database tier.

## 4. External MongoDB Host Access (Outside Podman)

MongoDB (`mongod.service`) runs natively on the `alpha-home-01` host OS outside Podman (never as a Podman container or Docker Compose service):

- **Strict bind addresses**: `mongod` binds exclusively to `127.0.0.1` and the internal Podman/private VCN gateway IP (`net.bindIp`), never `0.0.0.0` or a public IP.
- **Container-to-host routing**: `mailox-backend`, `mailox-mail-worker`, and `mailox-db-migrate` receive `--add-host=host.containers.internal:host-gateway` so they reach MongoDB at `host.containers.internal:27017` without exposing port `27017` publicly.
- **Firewalld isolation**: `firewalld` permits TCP `27017` solely from Podman bridge subnets and trusted host-internal CIDRs via rich rules.

---

## 5. Related Documentation

- [Architecture Overview](./overview.md)
- [Server & OCI Resource Naming](./servers.md)
- [Database Documentation](../database/README.md)
- [Deployment Documentation](../deployment/README.md)
