# Mailox Authentication & Key Governance Specification

This document is the authoritative specification for Mailox authentication, secret governance, OCI Vault integration, and Alpha Infrastructure naming standards.

- **OCI Vault & IAM Architecture:** [vault.md](vault.md)
- **SSH & Host Access Governance:** [ssh.md](ssh.md)
- **Operational Runbooks:**
  - [Add a Secret](runbooks/add-secret.md)
  - [Rotate a Secret](runbooks/rotate-secret.md)
  - [Remove a Secret](runbooks/remove-secret.md)
  - [Manage OCI & SSH Access](runbooks/manage-access.md)

---

## 1. Hybrid Stateful + Stateless Auth Architecture

Mailox serves all user traffic on a single origin (`https://mailox.me`) fronted by Caddy ([../../deploy/caddy/mailox.caddy](../../deploy/caddy/mailox.caddy)) on host `alpha-home-01`:

| Origin / Path | Upstream | Bind Address | Secret Posture |
|---|---|---|---|
| `mailox.me/healthz` | `mailox-backend` | `127.0.0.1:8200` | Backend runtime secrets via RAM-only `backend.env` |
| `mailox.me/api/v1/*` | `mailox-backend` | `127.0.0.1:8200` | Backend runtime secrets via RAM-only `backend.env` |
| `mailox.me/*` (UI) | `mailox-web` | `127.0.0.1:3002` | **Zero secrets** (`web.env` is 100% secret-free) |
| Background worker | `mailox-outbox-worker` | Internal only | Outbox/DB secrets via RAM-only `worker.env` |

Same-origin routing eliminates cross-origin credential leakage, removes CORS wildcard complexity, and allows `mailox-web` to remain completely secret-free at build time and runtime.

### Two-Token & Flow Model

| Mechanism | Format / Cryptography | Storage & Transport | TTL & Scope | Security Controls |
|---|---|---|---|---|
| **Access Token (JWT)** | HS256 JWT signed with `alpha-home-01-mailox-jwt-secret` | Client **Zustand in-memory store only** (never `localStorage` / `sessionStorage`); sent as `Authorization: Bearer <token>` with `X-Workspace-Id` / `X-Org-Id` | `15m` | Short-lived; verified per request against DB-backed `_require_authenticated_user` |
| **Refresh Token** | 48-byte URL-safe random opaque token (`secrets.token_urlsafe(48)`) | SHA-256 hex digest in Postgres `refresh_sessions`; client cookie `mailox_refresh` (`HttpOnly`, `Secure`, `SameSite=Lax`) | `14d`; cookie scoped to `Path=/api/v1/auth` | **Family rotation & reuse detection**: presenting an already-rotated or revoked token revokes the entire token family |
| **OAuth State Binding** | Random state + PKCE `S256` (`code_challenge` / `code_verifier`) | `mailox_oauth_state` cookie (`HttpOnly`, `Secure`, `SameSite=Lax`) containing SHA-256 `browser_binding_hash` | `10m` | Binds the OAuth callback strictly to the initiating browser session; prevents login CSRF and state fixation |
| **OAuth Exchange Code** | High-entropy random opaque code | Postgres `auth_exchange_codes` table; exchanged via `POST` after callback redirect | `60s`, single-use | Consumed atomically on exchange; JWTs and refresh cookies are never placed in URL query strings or fragments |
| **Email Signup OTP & Outbox** | 6-digit numeric OTP stored as HMAC-SHA256 digest | Transactional enqueue to Postgres `email_outbox`; sent asynchronously by `mailox-outbox-worker` via Resend | Short-lived OTP; durable outbox retries | Serialized with `pg_advisory_xact_lock`; Resend API key isolated to `backend.env` / `worker.env` |

### Unified `/login` UI & Resend Transactional Email Streams

- **`/login` Authentication Tabs:** `mailox-web` renders unified **Sign in** and **Sign up** tabs on `/login` alongside **Google OAuth** (`GOOGLE_OAUTH_ENABLED`).
- **Resend Outbound Senders (`alpha-home-01-mailox-resend-api-key`):**
  - **OTP signup codes:** Sent from `Mailox <no-reply@mailox.me>` (`RESEND_FROM_EMAIL`).
  - **Welcome emails:** Formatted welcome email with product feature highlights sent from `Mailox <welcome-no-reply@mailox.me>` (`RESEND_WELCOME_FROM_EMAIL`).

### Mandatory Security Invariants

1. **Fail-fast startup validation (`validate_runtime_settings()`):** `mailox-backend` and `mailox-outbox-worker` validate required environment variables at boot and abort immediately if any secret is missing, empty, contains newlines, or matches a placeholder string.
2. **DB-backed `_require_authenticated_user`:** Protected API handlers do not rely solely on JWT signature validity; they confirm the user record and session/account state in PostgreSQL so disabled or revoked accounts lose access immediately.
3. **Constant-time dummy Argon2id login + lockout:** Invalid email login attempts execute a dummy Argon2id verification pass to match real verification timing and prevent account enumeration. Failed logins are rate-limited and locked out after **`5` failed attempts within `15m`**.
4. **Fail-closed `/api/v1/auth/capabilities`:** The capabilities endpoint exposes only authentication providers that are both explicitly enabled and backed by valid runtime configuration. Missing/invalid provider credentials default to disabled (`false`).
5. **Atomic `pg_advisory_xact_lock` OTP flow:** Signup OTP issuance and verification acquire a transaction-scoped PostgreSQL advisory lock (`pg_advisory_xact_lock`) keyed to the normalized email, preventing concurrent brute-force races and duplicate issuance.
6. **No silent OAuth email-collision takeover:** An OAuth callback whose email matches an existing account using a different sign-in method is never silently merged. Account linking requires explicit authenticated verification.
7. **`LAST_SIGN_IN_METHOD` unlink guard:** Users cannot unlink their final remaining authentication factor (password or sole OAuth provider); the backend rejects the request with `LAST_SIGN_IN_METHOD` to prevent self-lockout.

---

## 2. Strict Naming Conventions (Mailox-Scoped & Alpha Infrastructure)

All Mailox infrastructure, OCI resources, and Vault secrets follow the Alpha Infrastructure naming convention.

### Patterns

| Entity | Pattern | Examples |
|---|---|---|
| **Server / Host** | `<namespace>-<role>-<index>` | `alpha-home-01`, `alpha-prod-01`, `alpha-dev-01` |
| **OCI Resources** | `<namespace>-<resource-type>-<purpose>-<index>` | `alpha-vcn-01`, `alpha-vault-01`, `alpha-key-01`, `alpha-dg-instances-01`, `alpha-policy-vault-read-01` |
| **Secrets (General)** | `<namespace>-<scope>-<application>-<credential>` | `alpha-home-01-mailox-jwt-secret`, `alpha-home-01-mailox-hf-token` |
| **Secrets (DB / Service)** | `<server-name>-<app-name>-<service>-<credential-type>` | `alpha-home-01-mailox-postgres-password`, `alpha-home-01-mailox-resend-api-key` |

### Non-Negotiable Rules

1. **Lowercase only:** Only `a-z`, `0-9`, and `-` are allowed.
2. **Hyphens only:** Never use underscores (`_`), spaces, or uppercase characters in server, OCI, or secret names.
3. **Two-digit indexes:** Always zero-pad indexes (`01`, `02`, `03` — never `1`).
4. **Purpose, not hardware specs:** Name servers by role (`alpha-home-01`), never by CPU/RAM (`alpha-arm-4c24g-01`).
5. **No redundant `server`:** Use `alpha-home-01`, never `alpha-home-server-01`.
6. **Display name == Linux hostname:** The OCI compute display name must exactly match `/etc/hostname` (`alpha-home-01`).
7. **Never encode versions in secret names:** Never append `-v1`, `-v2`, or dates to secret names. OCI Vault tracks secret versions natively.
8. **Explicit DB technology & `password` (NEVER generic or abbreviated):**
   - **FORBIDDEN:** `*-database-password` and `*-pass` (e.g., `alpha-home-01-mailox-database-password` or `alpha-home-01-mailox-postgres-pass` are invalid).
   - **REQUIRED:** Always specify the database technology (`postgres`, `mongodb`, `cassandra`, `qdrant`, `redis`, `elasticsearch`) and spell out `password`.

### Active Mailox Secrets

Create **only** the secrets Mailox currently requires. Do not pre-create speculative secrets for unprovisioned databases or inactive providers.

#### Always Required

| OCI Vault Secret Name | Runtime Target(s) | Purpose |
|---|---|---|
| `alpha-home-01-mailox-postgres-password` | `postgres.env`, `backend.env`, `worker.env`, `migrate.env` | PostgreSQL role password; assembled into `POSTGRES_URL` at deploy/fetch time |
| `alpha-home-01-mailox-jwt-secret` | `backend.env`, `worker.env` | HS256 signing key for 15-minute access JWTs |
| `alpha-home-01-mailox-owner-password-hash` | `migrate.env` (conditional `when_nonempty:OWNER_EMAIL`) | Argon2id (`$argon2id$...`) password hash for initial owner seeding |
| `alpha-home-01-mailox-resend-api-key` | `backend.env`, `worker.env` (conditional `when:RESEND_ENABLED=true`) | Resend transactional email API key for outbound email delivery |

#### Conditional (Create Only When Enabled)

| OCI Vault Secret Name | Fetch Condition | Runtime Target | Purpose |
|---|---|---|---|
| `alpha-home-01-mailox-owner-password-hash` | `when_nonempty:OWNER_EMAIL` | `migrate.env` | Initial owner seeding password hash (`argon2id` validator) |
| `alpha-home-01-mailox-resend-api-key` | `when:RESEND_ENABLED=true` | `backend.env`, `worker.env` | Resend API key for outbound email delivery |
| `alpha-home-01-mailox-web-login-client-secret` | `when:GOOGLE_OAUTH_ENABLED=true` | `backend.env` | Google OAuth 2.0 client secret |
| `alpha-home-01-mailox-github-client-secret` | `when:GITHUB_OAUTH_ENABLED=true` | `backend.env` | GitHub OAuth client secret |
| `alpha-home-01-mailox-hf-token` | `when:MAILOX_AI_ENABLED=true` | `ai.env` | Hugging Face API token (`mailox-ai`) |

> **Google OAuth ID vs. Secret Boundary:** `GOOGLE_CLIENT_ID` is kept out of public Git via encrypted `deploy/ansible/group_vars/all/vault.yml` (`vault_google_client_id`, ignored via `.gitignore`), which Ansible renders into host `/opt/mailox/env/prod.env` and supplies alongside RAM-only `backend.env` (never `web.env`). `GOOGLE_CLIENT_SECRET` lives strictly in OCI Vault `alpha-vault-01` (`alpha-home-01-mailox-web-login-client-secret`) and is materialized into `backend.env` only when `GOOGLE_OAUTH_ENABLED=true`.

#### Reserved Future DB Naming Pattern (Do Not Create Yet)

When additional data stores are provisioned for Mailox in the future, follow `<server-name>-<app-name>-<db-tech>-password` (or `-api-key` where applicable):

- `alpha-home-01-mailox-redis-password`
- `alpha-home-01-mailox-qdrant-api-key`
- `alpha-home-01-mailox-mongodb-password`
- `alpha-home-01-mailox-elasticsearch-password`
- `alpha-home-01-mailox-cassandra-password`

### Industry Database Credential Practices

- **Dedicated credentials per DB and application:** Never share PostgreSQL credentials between Mailox and any other workload.
- **High-entropy random passwords:** Generate passwords with a CSPRNG (minimum 32 random bytes); never reuse human passwords.
- **Non-secret connection metadata in config, not Vault:** Host, port, database name, and username belong in non-secret config ([../../deploy/config/oci-secrets.json](../../deploy/config/oci-secrets.json)), not inside OCI Vault secrets.
- **Deploy-time URL construction (`POSTGRES_URL`):** `fetch-oci-secrets.py` URL-encodes the fetched password and constructs `POSTGRES_URL` dynamically in RAM-only env files so full connection strings are never duplicated as separate secrets.
- **No superuser sharing:** Application services (`mailox-backend`, `mailox-outbox-worker`) must connect with a least-privilege application role rather than sharing the `postgres` superuser across services.

---

## 3. How to Fetch Keys (Instance Principal & RAM-Only Env Splits)

Mailox uses **OCI Instance Principal authentication** (`oci.auth.signers.InstancePrincipalsSecurityTokenSigner`) on `alpha-home-01`. There are **zero** static OCI API keys, PEM private keys, or `.oci/config` credential files stored on the host disk or inside container images.

1. **Manifest & Fetching:**
   - [../../scripts/authentication/fetch-oci-secrets.py](../../scripts/authentication/fetch-oci-secrets.py) reads [../../deploy/config/oci-secrets.json](../../deploy/config/oci-secrets.json).
   - Fetch predicates control which secrets are pulled:
     - `always` — mandatory secret, failure aborts deployment/startup.
     - `when:` — fetched only when a boolean feature toggle is enabled.
     - `when_nonempty:` — fetched only when a paired non-secret configuration variable (e.g., OAuth client ID) is non-empty.
2. **Decoding & Validation:**
   - Secret bundles returned by OCI Vault are Base64-decoded in memory.
   - Any empty value, embedded newline (`\n` / `\r`), or placeholder pattern (e.g., `replace-with-*`, `changeme`, `TODO`) is rejected immediately.
3. **RAM-Only Materialization (`0600`):**
   - Secrets are written exclusively to volatile RAM-backed storage: `$XDG_RUNTIME_DIR/mailox/env/` (e.g., `/run/user/<uid>/mailox/env/`) or `/dev/shm/mailox/env/` if `$XDG_RUNTIME_DIR` is unavailable.
   - Directory mode is `0700` and every generated `.env` file mode is `0600`. Secrets are never written to `/etc`, `/home`, or git-tracked paths.
4. **Least-Privilege Target Splits:**

| File (in RAM-only runtime dir) | Consumed By | Secrets & Derived Values Included |
|---|---|---|
| `backend.env` | `mailox-backend` | Constructed `POSTGRES_URL`, `JWT_SECRET`, conditional `RESEND_API_KEY` and `GOOGLE_CLIENT_SECRET` (paired with `GOOGLE_CLIENT_ID` from `/opt/mailox/env/prod.env`) / GitHub OAuth secret |
| `worker.env` | `mailox-outbox-worker` | Constructed `POSTGRES_URL`, `JWT_SECRET`, conditional `RESEND_API_KEY` (OTP codes via `Mailox <no-reply@mailox.me>`, welcome emails via `Mailox <welcome-no-reply@mailox.me>`) |
| `migrate.env` | `mailox-db` migration job | Constructed `POSTGRES_URL`, conditional `OWNER_PASSWORD_HASH` (`when_nonempty:OWNER_EMAIL`) |
| `postgres.env` | PostgreSQL container | `POSTGRES_PASSWORD` (and non-secret DB user/name) |
| `ai.env` | `mailox-ai` (when enabled) | Conditional `HF_TOKEN` (`when:MAILOX_AI_ENABLED=true`) |
| `web.env` | `mailox-web` | **100% secret-free** (only `web_allowed_keys`: `PORT`, `HOSTNAME`, `NODE_ENV`, `PUBLIC_WEB_URL`, `BACKEND_INTERNAL_URL`, `DOMAIN`, `WEB_HOST_PORT`) |

For full OCI Vault resource definitions and manifest details, see [vault.md](vault.md).

---

## 4. How to Add Keys & Exact Commands to Give Users

> **CRITICAL RULE:** Never ask a user to paste secrets, API keys, passwords, or hashes into chat, tickets, or git commits. Always provide exact commands for the operator to run locally against OCI Vault.

### Step 1: Validate the Secret Name First

Before creating any secret, validate the exact name against the repository naming validator ([../../scripts/authentication/validate-secret-names.py](../../scripts/authentication/validate-secret-names.py)):

```bash
python3 scripts/authentication/validate-secret-names.py --name alpha-home-01-mailox-postgres-password
```

### Step 2: Create or Update Secrets Using Operator Commands

#### Option A: Using the `oci-secret-add` Helper

```bash
oci-secret-add alpha-vault-01 alpha-home-01 mailox-postgres-password
oci-secret-add alpha-vault-01 alpha-home-01 mailox-jwt-secret
oci-secret-add alpha-vault-01 alpha-home-01 mailox-owner-password-hash
oci-secret-add alpha-vault-01 alpha-home-01 mailox-resend-api-key

# Conditional secrets (run ONLY if those features are enabled):
oci-secret-add alpha-vault-01 alpha-home-01 mailox-web-login-client-secret
oci-secret-add alpha-vault-01 alpha-home-01 mailox-github-client-secret
oci-secret-add alpha-vault-01 alpha-home-01 mailox-hf-token
```

#### Option B: Raw `oci vault secret` Templates (Zero History / Zero Chat Exposure)

Set the vault and compartment OCIDs once in your local shell:

```bash
export OCI_COMPARTMENT_ID="ocid1.compartment.oc1..replace-me"
export OCI_VAULT_ID="ocid1.vault.oc1..replace-me"
export OCI_KEY_ID="ocid1.key.oc1..replace-me"
```

**1. Random generated secrets (e.g., Postgres password or JWT secret):**

```bash
# Create new random 32-byte secret without printing to terminal or saving to disk
SECRET_B64="$(openssl rand -base64 32 | tr -d '\n' | base64 -w0)"
oci vault secret create-base64 \
  --compartment-id "$OCI_COMPARTMENT_ID" \
  --vault-id "$OCI_VAULT_ID" \
  --key-id "$OCI_KEY_ID" \
  --secret-name "alpha-home-01-mailox-jwt-secret" \
  --secret-content-content "$SECRET_B64"
unset SECRET_B64

# To rotate an existing secret later (NEVER rename the secret):
SECRET_B64="$(openssl rand -base64 32 | tr -d '\n' | base64 -w0)"
oci vault secret update-base64 \
  --secret-id "$OCI_SECRET_ID" \
  --secret-content-content "$SECRET_B64"
unset SECRET_B64
```

**2. Interactive provider keys (e.g., Resend API key, Google/GitHub OAuth client secret, HF token):**

```bash
IFS= read -rs -p "Enter secret value (input hidden): " SECRET_VAL; printf '\n'
SECRET_B64="$(printf '%s' "$SECRET_VAL" | base64 -w0)"
unset SECRET_VAL
oci vault secret create-base64 \
  --compartment-id "$OCI_COMPARTMENT_ID" \
  --vault-id "$OCI_VAULT_ID" \
  --key-id "$OCI_KEY_ID" \
  --secret-name "alpha-home-01-mailox-resend-api-key" \
  --secret-content-content "$SECRET_B64"
unset SECRET_B64
```

**3. Local Argon2id owner password hash (`alpha-home-01-mailox-owner-password-hash`):**

Generate the `$argon2id$` hash locally via `getpass` (never pass plaintext passwords on the command line):

```bash
SECRET_B64="$(python3 -c '
import base64, getpass
from argon2 import PasswordHasher
pw1 = getpass.getpass("Owner password: ")
pw2 = getpass.getpass("Confirm password: ")
assert pw1 == pw2 and len(pw1) >= 16, "Mismatch or too short (<16 chars)"
hashed = PasswordHasher().hash(pw1)
print(base64.b64encode(hashed.encode("utf-8")).decode("ascii"), end="")
')"
oci vault secret create-base64 \
  --compartment-id "$OCI_COMPARTMENT_ID" \
  --vault-id "$OCI_VAULT_ID" \
  --key-id "$OCI_KEY_ID" \
  --secret-name "alpha-home-01-mailox-owner-password-hash" \
  --secret-content-content "$SECRET_B64"
unset SECRET_B64
```

### Step 3: Verify Vault & Runtime Health

Run [../../scripts/authentication/check-vault-health.sh](../../scripts/authentication/check-vault-health.sh) on `alpha-home-01` to confirm Instance Principal authentication, required secrets, name compliance, and RAM-only env materialization without printing secret values:

```bash
bash scripts/authentication/check-vault-health.sh
```
