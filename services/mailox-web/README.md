# Mailox Web (`services/mailox-web`)

Next.js (App Router) web frontend for Mailox.

`mailox-web` is **100% secret-free**: it stores zero passwords, JWT signing keys, database URLs, or OAuth client secrets at build time or runtime. All authentication and API requests use same-origin `/api/v1/*` endpoints.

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

   `BACKEND_INTERNAL_URL` defaults to `http://127.0.0.1:8200` so Next.js rewrites forward `/api/v1/*` and `/healthz` to `mailox-backend` during local development and Docker Compose runs.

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

# End-to-end tests (Playwright — intercepts /api/v1/auth/* for standalone frontend CI)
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

| Variable               | Description                                                                                                                   |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `BACKEND_INTERNAL_URL` | Optional internal backend origin (e.g. `http://127.0.0.1:8200`). When set, Next.js rewrites `/api/v1/*` and `/healthz` to it. |

## Hybrid Authentication Architecture

1. **In-memory Access Token (`src/stores/authStore.ts`)**:
   - Short-lived JWT access tokens, user profile, and active workspace live strictly in a Zustand in-memory store.
   - Tokens are never persisted to `localStorage`, `sessionStorage`, or JavaScript-readable cookies.
2. **HttpOnly Refresh Cookie (`mailox_refresh`)**:
   - Issued and rotated by `mailox-backend` with `HttpOnly`, `SameSite=Lax`, and `Path=/api/v1/auth`.
   - On page load or `401` responses, `refreshSession()` in `src/lib/apiClient.ts` coalesces concurrent refresh calls onto a single `POST /api/v1/auth/refresh` request.
3. **Fail-Closed Capabilities & OAuth**:
   - `/api/v1/auth/capabilities` controls visibility of email sign-up and Google/GitHub OAuth buttons, failing closed (`false`) if unreachable.
   - OAuth callbacks exchange one-time codes via `POST /api/v1/auth/oauth/exchange` on `/auth/callback`.

## Docker / Container Build & Run

The `Dockerfile` uses a multi-stage `node:22-alpine` build producing Next.js standalone output (`output: "standalone"` in `next.config.ts`) and runs as an unprivileged `nextjs` user (UID/GID `1001`) on container port `3000`.

`.dockerignore` excludes `.env*`, `node_modules`, tests, and local configs. No secrets are ever baked into or injected into the `mailox-web` container image.

### Build the image

```bash
podman build -t mailox-web:local services/mailox-web
```

### Run the container

Bind the container's internal `PORT=3000` to `127.0.0.1:3002` on the host:

```bash
podman run --rm \
  -p 127.0.0.1:3002:3000 \
  -e PORT=3000 \
  mailox-web:local
```

The container exposes `3000` and includes a `HEALTHCHECK` polling `http://127.0.0.1:3000/api/health`.
