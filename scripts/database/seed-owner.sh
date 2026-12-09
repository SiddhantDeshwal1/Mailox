#!/usr/bin/env bash
set -euo pipefail
set +x

ENV_FILE="${MAILOX_MIGRATE_ENV:-/run/mailox/secrets/migrate.env}"
BASE_ENV="${MAILOX_BASE_ENV:-/opt/mailox/env/prod.env}"
NETWORK="mailox-internal"
POSTGRES_IMAGE="${MAILOX_POSTGRES_IMAGE:-docker.io/library/postgres:16-alpine}"
BACKEND_IMAGE=""
SEED_CMD=""
DRY_RUN=0

POSTGRES_URL=""
OWNER_PASSWORD_HASH=""

cleanup() {
    unset POSTGRES_URL OWNER_PASSWORD_HASH PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE
}
trap cleanup EXIT INT TERM

usage() {
    cat <<'EOF'
Usage:
  seed-owner.sh [options]

Options:
  --env-file <path>         Scoped migrate env file (default: /run/mailox/secrets/migrate.env)
  --base-env <path>         Base prod env file with OWNER_EMAIL (default: /opt/mailox/env/prod.env)
  --network <name>          Podman network name (default: mailox-internal)
  --postgres-image <image>  Postgres container image for psql runner
  --backend-image <image>   Optional backend container image to run --seed-cmd
  --seed-cmd <cmd>          Optional custom seed command inside --backend-image
  --dry-run                 Validate inputs without modifying database
  -h, --help                Show this help message
EOF
}

read_env_var() {
    local file="$1"
    local target_key="$2"
    [[ -f "$file" ]] || return 0
    python3 - "$file" "$target_key" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
target_key = sys.argv[2]
for raw in path.read_text(encoding="utf-8").splitlines():
    line = raw.strip()
    if not line or line.startswith("#"):
        continue
    if line.startswith("export "):
        line = line[7:].lstrip()
    if "=" not in line:
        continue
    k, v = line.split("=", 1)
    k = k.strip()
    v = v.strip()
    if len(v) >= 2 and ((v[0] == '"' and v[-1] == '"') or (v[0] == "'" and v[-1] == "'")):
        v = v[1:-1]
    if k == target_key:
        sys.stdout.write(v)
        sys.exit(0)
sys.exit(0)
PY
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --env-file)
            [[ $# -ge 2 ]] || { echo "ERROR: --env-file requires a path" >&2; exit 1; }
            ENV_FILE="$2"
            shift 2
            ;;
        --base-env)
            [[ $# -ge 2 ]] || { echo "ERROR: --base-env requires a path" >&2; exit 1; }
            BASE_ENV="$2"
            shift 2
            ;;
        --network)
            [[ $# -ge 2 ]] || { echo "ERROR: --network requires a name" >&2; exit 1; }
            NETWORK="$2"
            shift 2
            ;;
        --postgres-image)
            [[ $# -ge 2 ]] || { echo "ERROR: --postgres-image requires an image" >&2; exit 1; }
            POSTGRES_IMAGE="$2"
            shift 2
            ;;
        --backend-image)
            [[ $# -ge 2 ]] || { echo "ERROR: --backend-image requires an image" >&2; exit 1; }
            BACKEND_IMAGE="$2"
            shift 2
            ;;
        --seed-cmd)
            [[ $# -ge 2 ]] || { echo "ERROR: --seed-cmd requires a command" >&2; exit 1; }
            SEED_CMD="$2"
            shift 2
            ;;
        --dry-run)
            DRY_RUN=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "ERROR: Unknown option '$1'" >&2
            usage >&2
            exit 1
            ;;
    esac
done

OWNER_EMAIL="${OWNER_EMAIL:-$(read_env_var "$BASE_ENV" "OWNER_EMAIL")}"
OWNER_NAME="${OWNER_NAME:-$(read_env_var "$BASE_ENV" "OWNER_NAME")}"
OWNER_NAME="${OWNER_NAME:-Mailox Owner}"

if [[ -z "${OWNER_EMAIL// /}" ]]; then
    echo "SKIP: OWNER_EMAIL is empty; skipping owner account seed."
    exit 0
fi

if [[ ! -f "$ENV_FILE" ]]; then
    echo "ERROR: Migrate env file not found: ${ENV_FILE}" >&2
    exit 1
fi

POSTGRES_URL="$(read_env_var "$ENV_FILE" "POSTGRES_URL")"
OWNER_PASSWORD_HASH="$(read_env_var "$ENV_FILE" "OWNER_PASSWORD_HASH")"

if [[ -z "$POSTGRES_URL" ]]; then
    echo "ERROR: POSTGRES_URL is missing or empty in ${ENV_FILE}" >&2
    exit 1
fi

if [[ -z "$OWNER_PASSWORD_HASH" ]]; then
    echo "ERROR: OWNER_PASSWORD_HASH is missing or empty in ${ENV_FILE} while OWNER_EMAIL is set" >&2
    exit 1
fi

if [[ "$OWNER_PASSWORD_HASH" != \$argon2id\$* ]] || [[ "$OWNER_PASSWORD_HASH" =~ [[:space:]] ]]; then
    echo "ERROR: OWNER_PASSWORD_HASH must be a valid whitespace-free \$argon2id\$ hash" >&2
    exit 1
fi

if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "DRY-RUN: validated owner seed configuration for '${OWNER_EMAIL}'"
    exit 0
fi

if [[ -n "$BACKEND_IMAGE" ]]; then
    if [[ -z "$SEED_CMD" ]]; then
        echo "ERROR: --seed-cmd is required when --backend-image is specified" >&2
        exit 1
    fi
    podman run --rm \
        --network "$NETWORK" \
        --env-file "$ENV_FILE" \
        -e OWNER_EMAIL="$OWNER_EMAIL" \
        -e OWNER_NAME="$OWNER_NAME" \
        "$BACKEND_IMAGE" \
        sh -c "$SEED_CMD"
    echo "OK: Owner seed completed via ${BACKEND_IMAGE} for '${OWNER_EMAIL}'."
    exit 0
fi

if command -v psql >/dev/null 2>&1 && [[ -n "${MAILOX_USE_LOCAL_PSQL:-}" ]]; then
    eval "$(
        python3 - "$POSTGRES_URL" <<'PY'
import shlex, sys
from urllib.parse import unquote, urlparse

u = urlparse(sys.argv[1])
print(f"export PGHOST={shlex.quote(u.hostname or 'localhost')}")
print(f"export PGPORT={shlex.quote(str(u.port or 5432))}")
print(f"export PGUSER={shlex.quote(unquote(u.username or ''))}")
print(f"export PGPASSWORD={shlex.quote(unquote(u.password or ''))}")
print(f"export PGDATABASE={shlex.quote(u.path.lstrip('/'))}")
PY
    )"
    unset POSTGRES_URL

    table_exists="$(psql -At -v ON_ERROR_STOP=1 -c "SELECT to_regclass('public.users') IS NOT NULL")"
    if [[ "$table_exists" != "t" ]]; then
        echo "ERROR: Table public.users does not exist; run run-migrations.sh first" >&2
        exit 1
    fi

    psql -v ON_ERROR_STOP=1 \
        -v owner_email="$OWNER_EMAIL" \
        -v owner_password_hash="$OWNER_PASSWORD_HASH" \
        -v owner_name="$OWNER_NAME" <<'SQL'
WITH ensured_org AS (
    INSERT INTO public.organizations (name, slug)
    VALUES ('Mailox', 'mailox')
    ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name
    RETURNING id
),
ensured_ws AS (
    INSERT INTO public.workspaces (org_id, name, slug)
    SELECT id, 'Personal', 'personal' FROM ensured_org
    ON CONFLICT (org_id, slug) DO UPDATE SET name = EXCLUDED.name
    RETURNING id
),
existing_or_new_user AS (
    INSERT INTO public.users (email, display_name, is_active, email_verified_at)
    VALUES (:'owner_email', :'owner_name', TRUE, NOW())
    ON CONFLICT (LOWER(email)) DO NOTHING
    RETURNING id
),
resolved_user AS (
    SELECT id, TRUE AS is_new FROM existing_or_new_user
    UNION ALL
    SELECT id, FALSE AS is_new FROM public.users WHERE LOWER(email) = LOWER(:'owner_email') LIMIT 1
),
seeded_creds AS (
    INSERT INTO public.user_credentials (user_id, password_hash)
    SELECT id, :'owner_password_hash' FROM resolved_user WHERE is_new
    ON CONFLICT (user_id) DO NOTHING
)
INSERT INTO public.workspace_members (workspace_id, user_id, role)
SELECT w.id, u.id, 'owner'
FROM ensured_ws w CROSS JOIN resolved_user u
ON CONFLICT (workspace_id, user_id) DO NOTHING;
SQL
else
    if ! command -v podman >/dev/null 2>&1; then
        echo "ERROR: Neither local psql (with MAILOX_USE_LOCAL_PSQL=1) nor podman is available" >&2
        exit 1
    fi

    runner_cmd='
set -eu
table_exists="$(psql "$POSTGRES_URL" -At -v ON_ERROR_STOP=1 -c "SELECT to_regclass('\''public.users'\'') IS NOT NULL")"
if [ "$table_exists" != "t" ]; then
    echo "ERROR: Table public.users does not exist; run run-migrations.sh first" >&2
    exit 1
fi
psql "$POSTGRES_URL" -v ON_ERROR_STOP=1 \
    -v owner_email="$OWNER_EMAIL" \
    -v owner_password_hash="$OWNER_PASSWORD_HASH" \
    -v owner_name="$OWNER_NAME" <<'\''SQL'\''
WITH ensured_org AS (
    INSERT INTO public.organizations (name, slug)
    VALUES ('\''Mailox'\'', '\''mailox'\'')
    ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name
    RETURNING id
),
ensured_ws AS (
    INSERT INTO public.workspaces (org_id, name, slug)
    SELECT id, '\''Personal'\'', '\''personal'\'' FROM ensured_org
    ON CONFLICT (org_id, slug) DO UPDATE SET name = EXCLUDED.name
    RETURNING id
),
existing_or_new_user AS (
    INSERT INTO public.users (email, display_name, is_active, email_verified_at)
    VALUES (:'\''owner_email'\'', :'\''owner_name'\'', TRUE, NOW())
    ON CONFLICT (LOWER(email)) DO NOTHING
    RETURNING id
),
resolved_user AS (
    SELECT id, TRUE AS is_new FROM existing_or_new_user
    UNION ALL
    SELECT id, FALSE AS is_new FROM public.users WHERE LOWER(email) = LOWER(:'\''owner_email'\'') LIMIT 1
),
seeded_creds AS (
    INSERT INTO public.user_credentials (user_id, password_hash)
    SELECT id, :'\''owner_password_hash'\'' FROM resolved_user WHERE is_new
    ON CONFLICT (user_id) DO NOTHING
)
INSERT INTO public.workspace_members (workspace_id, user_id, role)
SELECT w.id, u.id, '\''owner'\''
FROM ensured_ws w CROSS JOIN resolved_user u
ON CONFLICT (workspace_id, user_id) DO NOTHING;
SQL
'
    podman run --rm \
        --network "$NETWORK" \
        --env-file "$ENV_FILE" \
        -e OWNER_EMAIL="$OWNER_EMAIL" \
        -e OWNER_NAME="$OWNER_NAME" \
        "$POSTGRES_IMAGE" \
        sh -c "$runner_cmd"
fi

echo "OK: Idempotent owner seed completed for '${OWNER_EMAIL}'."
