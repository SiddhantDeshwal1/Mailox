# Mailox Web (`services/mailox-web`)

Next.js (App Router) web frontend for Mailox.

## Prerequisites

- **Node.js**: `>= 22.0.0`
- **pnpm**: enabled via Corepack (`corepack enable pnpm`)

## Local Development

1. Install dependencies:

   ```bash
   cd services/mailox-web
   pnpm install
   ```

2. Create a local environment file from `.env.example`:

   ```bash
   cp .env.example .env.local
   ```

   Update `.env.local` with your local `AUTH_SESSION_SECRET`, `DEMO_LOGIN_EMAIL`, and `DEMO_LOGIN_PASSWORD` values. Keep `AUTH_COOKIE_SECURE=false` when accessing the app over plain HTTP (`http://localhost:3002`).

3. Start the development server (runs on port `3002`):

   ```bash
   pnpm dev
   ```

   Open [http://localhost:3002](http://localhost:3002).

## Testing & Quality Checks

Run the project's test suites and static checks from `services/mailox-web`:

```bash
# Unit tests (Vitest)
pnpm test:unit

# End-to-end tests (Playwright)
pnpm test:e2e

# Linting (ESLint)
pnpm lint

# Formatting check (Prettier)
pnpm format:check

# TypeScript type-checking
pnpm typecheck
```

Additional helper scripts:

- `pnpm format:write` — auto-format files with Prettier
- `pnpm build` — create a production standalone build

## Environment Variables

| Variable                   | Description                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `AUTH_SESSION_SECRET`      | Secret used to sign and verify session cookies. Required in production; generate with `openssl rand -hex 32`. |
| `DEMO_LOGIN_EMAIL`         | Demo account email accepted by the standalone demo auth adapter.                                              |
| `DEMO_LOGIN_PASSWORD`      | Demo account password accepted by the standalone demo auth adapter.                                           |
| `AUTH_COOKIE_SECURE`       | `"true"` to set the `Secure` flag on session cookies (HTTPS); `"false"` for local HTTP.                       |
| `AUTH_SESSION_TTL_SECONDS` | Session expiration duration in seconds (e.g., `86400` for 24 hours).                                          |

## Docker / Container Build & Run

The `Dockerfile` uses a multi-stage `node:22-alpine` build producing Next.js standalone output (`output: "standalone"` in `next.config.ts`) and runs as an unprivileged `nextjs` user (UID/GID `1001`) on container port `3000`.

`.dockerignore` excludes `.env*`, `node_modules`, tests, and local configs so **no secrets or `.env` files are baked into the image**. Always inject secrets at runtime.

### Build the image

```bash
podman build -t mailox-web:local services/mailox-web
# or with docker:
# docker build -t mailox-web:local services/mailox-web
```

### Run the container

Bind the container's internal `PORT=3000` to `127.0.0.1:3002` on the host and supply environment variables at runtime:

```bash
podman run --rm \
  -p 127.0.0.1:3002:3000 \
  --env-file services/mailox-web/.env.local \
  -e PORT=3000 \
  mailox-web:local
```

The container exposes `3000` and includes a `HEALTHCHECK` polling `http://127.0.0.1:3000/api/health`.

## Production Deployment

Production deploys use a pull-based workflow so GitHub Actions never needs SSH access or VPS secrets:

```text
push to main
  -> mailox-web-ci.yml (checks + linux/arm64 build verification on ubuntu-24.04-arm)
  -> mailox-web-release.yml (builds linux/arm64 on ubuntu-24.04-arm, pushes ghcr.io/siddhantdeshwal1/mailox-web:production)
  -> Oracle VPS podman-auto-update.timer (polls GHCR every 2 minutes)
  -> Health-gated rollout (Notify=healthy on /api/health, automatic --rollback on failure)
  -> Caddy reverse proxy (mailox.me -> 127.0.0.1:3002)
```

- **GitHub Actions (`mailox-web-ci.yml` -> `mailox-web-release.yml`)**:
  - `mailox-web-ci.yml` runs formatting, lint, type-check, unit tests, E2E tests, `pnpm build`, and a `linux/arm64` image build check on `ubuntu-24.04-arm`.
  - After CI passes on `main`, `mailox-web-release.yml` builds the `linux/arm64` image on `ubuntu-24.04-arm` and pushes `ghcr.io/siddhantdeshwal1/mailox-web:production` to GHCR (zero VPS SSH secrets required in GitHub).
- **Oracle VPS (one-time bootstrap + auto-update)**:
  - Run `deploy/ansible/bootstrap.yml` once to configure the host, Caddy (`mailox.me` -> `127.0.0.1:3002`), rootless Podman Quadlet units, and `podman-auto-update.timer`.
  - `podman-auto-update.timer` polls GHCR every 2 minutes and rolls out new `:production` digests health-gated (`Notify=healthy` on `/api/health`), triggering automatic rollback (`--rollback`) if health checks fail.

## `AuthAdapter` Design (`mailox-backend` Integration)

Authentication is isolated behind an `AuthAdapter` abstraction so the UI, route guards, and cookie session lifecycle remain decoupled from where credentials are verified:

1. **Current standalone mode (Demo `AuthAdapter`)**:
   - Validates credentials against `DEMO_LOGIN_EMAIL` and `DEMO_LOGIN_PASSWORD`.
   - Issues and verifies signed, `HttpOnly` session cookies using `AUTH_SESSION_SECRET`, `AUTH_COOKIE_SECURE`, and `AUTH_SESSION_TTL_SECONDS`.
   - Enables standalone deployment and full UI/E2E verification before `services/mailox-backend` is live.

2. **Future `mailox-backend` integration**:
   - Implement a backend-backed `AuthAdapter` that forwards login/logout/session-validation requests to `services/mailox-backend` (using a server-side backend base URL configured at runtime).
   - Swap the active adapter implementation in the auth factory/configuration without modifying login forms, protected routes, or client components.
