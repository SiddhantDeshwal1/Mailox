# Server & OCI Resource Naming Standards

Every host, OCI cloud resource, and secret in the Alpha Infrastructure and Mailox ecosystem MUST adhere strictly to these naming standards. Consistent naming enables deterministic automation, clear IAM policy scoping, and unambiguous operational runbooks.

## 1. Server Naming Convention

Format: **`<namespace>-<role>-<index>`**

| Hostname | Namespace | Role | Index | Purpose |
| --- | --- | --- | --- | --- |
| `alpha-home-01` | `alpha` | `home` | `01` | Primary Mailox application host (Caddy, `mailox-web`, `mailox-backend`, `mailox-outbox-worker`, `mailox-mail-worker`, `mailox-postgres`, external `mongod.service`) |
| `alpha-home-02` | `alpha` | `home` | `02` | Secondary / standby application host |
| `alpha-infra-01` | `alpha` | `infra` | `01` | Primary shared infrastructure & automation host |
| `alpha-infra-02` | `alpha` | `infra` | `02` | Secondary supporting infrastructure host |
| `alpha-db-01` | `alpha` | `db` | `01` | Dedicated PostgreSQL host (future DB scale-out in `alpha-subnet-private-01`) |
| `alpha-monitor-01` | `alpha` | `monitor` | `01` | Dedicated observability, metrics, and log aggregation host |
| `alpha-worker-01` | `alpha` | `worker` | `01` | Dedicated background worker / batch & AI processing host |
| `alpha-gateway-01` | `alpha` | `gateway` | `01` | Dedicated ingress / edge gateway host |

---

## 2. OCI Resource Naming Convention

Format: **`<namespace>-<resource-type>-<purpose>-<index>`** (omitting `<purpose>` only when the resource type itself is singular in scope, such as `vcn`, `igw`, `nat`, `vault`, or `key`).

| Resource Name | Resource Type | Purpose | Scope / Description |
| --- | --- | --- | --- |
| `alpha-vcn-01` | Virtual Cloud Network | Primary VCN | Top-level network for all `alpha` workloads |
| `alpha-subnet-public-01` | Subnet | Public tier | Internet-facing hosts (`alpha-home-01`) |
| `alpha-subnet-private-01` | Subnet | Private tier | Internal workloads and future `alpha-db-01` |
| `alpha-igw-01` | Internet Gateway | Public ingress/egress | Attached to `alpha-vcn-01` |
| `alpha-nat-01` | NAT Gateway | Private outbound egress | Outbound-only internet access for `alpha-subnet-private-01` |
| `alpha-rt-public-01` | Route Table | Public routing | Routes `0.0.0.0/0` to `alpha-igw-01` |
| `alpha-rt-private-01` | Route Table | Private routing | Routes `0.0.0.0/0` to `alpha-nat-01` |
| `alpha-sl-public-01` | Security List | Public tier rules | Ingress/egress controls for `alpha-subnet-public-01` |
| `alpha-sl-private-01` | Security List | Private tier rules | Ingress/egress controls for `alpha-subnet-private-01` |
| `alpha-nsg-web-01` | Network Security Group | Edge web traffic | Permits `80`/`443` ingress to edge proxies |
| `alpha-nsg-db-01` | Network Security Group | Database traffic | Permits `5432` ingress only from authorized app instances |
| `alpha-vault-01` | OCI Vault | Secret storage | Stores Mailox runtime secrets and `versions.json` |
| `alpha-key-01` | KMS Key | Master encryption key | Encrypts secrets inside `alpha-vault-01` |
| `alpha-dg-instances-01` | Dynamic Group | Compute identity | Groups authorized compute instances for Instance Principal auth |
| `alpha-policy-vault-read-01` | IAM Policy | Vault secret read | Grants `alpha-dg-instances-01` read access to `alpha-vault-01` |
| `alpha-bucket-backup-01` | Object Storage Bucket | Encrypted backups | Stores database and configuration backups |

### Secret Naming Convention (Mailox-Scoped)

Mailox secrets in `alpha-vault-01` follow `<host>-<service>-<component>-<purpose>`:

- **Required prefix**: `alpha-home-01-mailox-*` (scoped strictly to Mailox on `alpha-home-01`).
- **Explicit DB technology**: `alpha-home-01-mailox-postgres-password` and `alpha-home-01-mailox-mongodb-password` (**never** `*-database-password` or `*-pass`).
- **Deployment manifest**: `versions.json` secret stored in `alpha-vault-01` for `pull-deploy.sh`.

---

## 3. Seven Strict Naming Rules

All servers, OCI resources, and secrets MUST obey all 7 rules without exception:

1. **Lowercase only**: Use only lowercase ASCII letters (`a-z`) and digits (`0-9`). Uppercase characters are forbidden.
2. **Hyphens only**: Use `-` as the sole word separator. Never use underscores (`_`), spaces, or periods in OCI resource names, hostnames, or secret names.
3. **Two-digit zero-padded index**: Every server and indexed OCI resource must end with a two-digit index (`01`, `02`, ..., `99`), never single-digit (`-1`) or unindexed names.
4. **Name by purpose, not hardware**: Describe functional role (`home`, `infra`, `db`, `worker`, `gateway`), never hardware specs, CPU architectures, or provider shapes (never `alpha-arm-01` or `alpha-24gb-01`).
5. **Avoid generic `server`**: Never include the word `server` in any host or resource name (use `alpha-db-01`, never `alpha-db-server-01`).
6. **Display name == Linux hostname**: The OCI Compute Instance display name must match the Linux OS hostname (`/etc/hostname` / `hostnamectl`) character-for-character (for example, `alpha-home-01`).
7. **No encoded secret versions in names**: Never embed version numbers or dates into OCI Vault secret names (never `*-v1`, `*-v2`, or `*-2026`). Rely on OCI Vault's native secret versioning.

---

## 4. Related Documentation

- [Architecture Overview](./overview.md)
- [Network Architecture](./network.md)
- [Database Documentation](../database/README.md)
- [Deployment Documentation](../deployment/README.md)
