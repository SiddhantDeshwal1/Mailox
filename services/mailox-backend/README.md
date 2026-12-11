# mailox-backend

FastAPI authentication API and PostgreSQL transactional outbox worker for Mailox (served same-origin via Caddy at `https://mailox.me/api/v1/*`).

## Architecture

- **API server**: `uvicorn app.main:app --host 0.0.0.0 --port 8000`
- **Outbox worker**: `python -m app.auth.worker` (shares the same container image)
- **Database**: PostgreSQL via `psycopg` + `psycopg_pool` (`services/mailox-db` schema)
- **Password hashing**: Argon2id (`argon2-cffi`, `Type.ID`) with dummy-hash timing equalization
- **Sessions**: Short-lived HS256 JWT access tokens (`sub`, `email`, `org_id`, `workspace_id`, `role`, `type="access"`, `jti`, `iat`, `exp`) paired with HttpOnly `SameSite=Lax` refresh cookies (`mailox_refresh`, `Path=/api/v1/auth`) and single-use refresh family rotation
- **Signup OTP**: Per-email `pg_advisory_xact_lock`, 6-digit `secrets.randbelow` OTPs hashed via HMAC-SHA256 (`signup-otp:{email_lower}:{otp}`), enumeration-safe `/signup/start` and `/signup/resend`, atomic provisioning of user + credentials + organization + `Personal` workspace + `owner` membership + `welcome:<user_id>` outbox row
- **OAuth**: Google OIDC (RS256 JWKS + `iss`/`aud`/`nonce` + PKCE S256) and GitHub OAuth (`/user` + `/user/emails` primary verified non-noreply email + PKCE S256), browser-bound via `mailox_oauth_state`, aborting cleanly on `error=email_collision` instead of auto-merging
- **Transactional Email**: Resend REST client (`Idempotency-Key` + `GET /emails/{id}` reconciliation polling) backed by `FOR UPDATE SKIP LOCKED` lease claiming in `email_outbox`

## Endpoints

- `GET /livez` — lightweight process liveness check (`{"status": "ok"}`); does not query PostgreSQL or wake auto-suspended Neon compute (used by container `HEALTHCHECK`)
- `GET /healthz` — readiness probe verifying PostgreSQL connectivity (`SELECT 1`) and MongoDB (`mail_store`) health when `GMAIL_SYNC_ENABLED=true` or `MONGODB_URL` is configured
- `GET /api/v1/auth/capabilities` — enabled auth methods (`Cache-Control: no-store`)
- `POST /api/v1/auth/login`
- `POST /api/v1/auth/refresh`
- `POST /api/v1/auth/logout`
- `GET /api/v1/auth/me`
- `POST /api/v1/auth/signup/start`
- `POST /api/v1/auth/signup/resend`
- `POST /api/v1/auth/signup/verify`
- `GET /api/v1/auth/oauth/{provider}/start`
- `GET /api/v1/auth/oauth/{provider}/callback`
- `POST /api/v1/auth/oauth/{provider}/link/start` (and `GET` with Bearer token)
- `GET /api/v1/auth/oauth/{provider}/link/callback`
- `POST /api/v1/auth/oauth/exchange`
- `GET /api/v1/auth/identities`
- `DELETE /api/v1/auth/identities/{provider}`

## Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `APP_ENV` | `development` | Set to `production` to enforce strict boot validation |
| `DATABASE_URL` | `""` | Required in production (non-placeholder Postgres DSN) |
| `DB_POOL_MIN_SIZE` | `2` | Minimum `psycopg_pool` connections; set to `0` for Neon auto-suspend so idle pools drain to zero |
| `DB_POOL_MAX_IDLE_SECONDS` | *(configured in Phase 1)* | Maximum idle connection lifetime (`max_idle` seconds) before pooled connections close to allow Neon compute suspension |
| `OUTBOX_WORKER_MAX_IDLE_SECONDS` | *(configured in Phase 1)* | Maximum adaptive idle backoff interval (seconds) for `app.auth.worker` when no `email_outbox` rows are due |
| `JWT_SECRET` | dev fallback | Must be `>= 32` chars and non-placeholder in production |
| `PUBLIC_WEB_URL` | `http://localhost:3000` | Must start with `https://` in production or when `COOKIE_SECURE=true` |
| `PUBLIC_API_URL` | `http://localhost:8000` | Used to derive default OAuth callback URIs |
| `RESEND_ENABLED` | `false` | Requires non-placeholder `RESEND_API_KEY` when enabled |
| `LOGIN_OTP_REQUIRED` | `true` | Requires 6-digit Email OTP verification on sign-in when enabled |
| `RESEND_FROM_EMAIL` | `Mailox <no-reply@mailox.me>` | Default transactional sender |
| `RESEND_WELCOME_FROM_EMAIL` | `Mailox <welcome-no-reply@mailox.me>` | Default welcome email sender |
| `GOOGLE_OAUTH_ENABLED` | `false` | Requires `GOOGLE_CLIENT_ID` & `GOOGLE_CLIENT_SECRET` when enabled |
| `GITHUB_OAUTH_ENABLED` | `false` | Requires `GITHUB_CLIENT_ID` & `GITHUB_CLIENT_SECRET` when enabled |

## Local Verification & Testing

```bash
python3.12 -m py_compile app/*.py app/auth/*.py tests/*.py
python3.12 -m unittest discover -s tests -v
pytest -v
ruff check app tests
```

## Container Build & Run

```bash
podman build -t mailox-backend .
podman run --rm -p 8000:8000 --env-file .env mailox-backend
podman run --rm --env-file .env mailox-backend python -m app.auth.worker
```
