#!/usr/bin/env bash
set -euo pipefail
set +x

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

ENV_FILE="${MAILOX_MIGRATE_ENV:-/run/mailox/secrets/migrate.env}"
MIGRATIONS_DIR="${REPO_ROOT}/services/mailox-db/migrations"
NETWORK="mailox-internal"
POSTGRES_IMAGE="${MAILOX_POSTGRES_IMAGE:-docker.io/library/postgres:16-alpine}"
BACKEND_IMAGE=""
MIGRATE_CMD=""
DRY_RUN=0

POSTGRES_URL=""

cleanup() {
    unset POSTGRES_URL PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE PGSSLMODE PGSSLROOTCERT PGSSLCERT PGSSLKEY PGCHANNELBINDING PGCONNECT_TIMEOUT PGAPPNAME PGOPTIONS
}
trap cleanup EXIT INT TERM

usage() {
    cat <<'EOF'
Usage:
  run-migrations.sh [options]

Options:
  --env-file <path>         Scoped migrate env file (default: /run/mailox/secrets/migrate.env)
  --migrations-dir <path>   Directory containing sorted *.sql migrations
  --network <name>          Podman network name (default: mailox-internal)
  --postgres-image <image>  Postgres container image for psql runner
  --backend-image <image>   Optional backend container image to run --migrate-cmd
  --migrate-cmd <cmd>       Optional migration command inside --backend-image
  --dry-run                 Validate configuration and list pending/discovered migrations
  -h, --help                Show this help message
EOF
}

read_env_var() {
    local file="$1"
    local target_key="$2"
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
        --migrations-dir)
            [[ $# -ge 2 ]] || { echo "ERROR: --migrations-dir requires a path" >&2; exit 1; }
            MIGRATIONS_DIR="$2"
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
        --migrate-cmd)
            [[ $# -ge 2 ]] || { echo "ERROR: --migrate-cmd requires a command" >&2; exit 1; }
            MIGRATE_CMD="$2"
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

if [[ ! -f "$ENV_FILE" ]]; then
    echo "ERROR: Migrate env file not found: ${ENV_FILE}" >&2
    exit 1
fi

POSTGRES_URL="$(read_env_var "$ENV_FILE" "POSTGRES_URL")"
if [[ -z "$POSTGRES_URL" ]]; then
    echo "ERROR: POSTGRES_URL is missing or empty in ${ENV_FILE}" >&2
    exit 1
fi

if [[ -n "$BACKEND_IMAGE" ]]; then
    if [[ -z "$MIGRATE_CMD" ]]; then
        echo "ERROR: --migrate-cmd is required when --backend-image is specified" >&2
        exit 1
    fi
    if [[ "$DRY_RUN" -eq 1 ]]; then
        echo "DRY-RUN: would run '${MIGRATE_CMD}' in '${BACKEND_IMAGE}' on network '${NETWORK}'"
        exit 0
    fi
    podman run --rm \
        --network "$NETWORK" \
        --env-file "$ENV_FILE" \
        "$BACKEND_IMAGE" \
        sh -c "$MIGRATE_CMD"
    echo "OK: Database migrations completed via ${BACKEND_IMAGE}."
    exit 0
fi

if [[ ! -d "$MIGRATIONS_DIR" ]]; then
    echo "ERROR: Migrations directory not found: ${MIGRATIONS_DIR}" >&2
    exit 1
fi

mapfile -t SQL_FILES < <(find "$MIGRATIONS_DIR" -maxdepth 1 -type f -name '*.sql' | sort)
if [[ ${#SQL_FILES[@]} -eq 0 ]]; then
    echo "OK: No *.sql migration files found in ${MIGRATIONS_DIR}; nothing to apply."
    exit 0
fi

if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "DRY-RUN: discovered ${#SQL_FILES[@]} migration file(s) in ${MIGRATIONS_DIR}:"
    for f in "${SQL_FILES[@]}"; do
        echo "  - $(basename "$f")"
    done
    exit 0
fi

run_sql_migrations_inside_runner() {
    local runner_cmd='
set -eu
psql "$POSTGRES_URL" -v ON_ERROR_STOP=1 <<'\''SQL'\''
CREATE TABLE IF NOT EXISTS public.schema_migrations (
    version TEXT PRIMARY KEY,
    checksum TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
SQL

for file in /migrations/*.sql; do
    [ -f "$file" ] || continue
    name="$(basename "$file")"
    checksum="$(sha256sum "$file" | awk '\''{print $1}'\'')"
    existing="$(psql "$POSTGRES_URL" -At -v ON_ERROR_STOP=1 -v fname="$name" -c "SELECT checksum FROM public.schema_migrations WHERE version = :'\''fname'\''")"
    if [ -n "$existing" ]; then
        if [ "$existing" != "$checksum" ]; then
            echo "ERROR: Checksum mismatch for already-applied migration $name" >&2
            exit 1
        fi
        echo "SKIP: $name (already applied)"
        continue
    fi
    echo "APPLY: $name"
    psql "$POSTGRES_URL" -v ON_ERROR_STOP=1 --single-transaction -f "$file"
    psql "$POSTGRES_URL" -v ON_ERROR_STOP=1 -v fname="$name" -v csum="$checksum" -c \
        "INSERT INTO public.schema_migrations (version, checksum) VALUES (:'\''fname'\'', :'\''csum'\'')" >/dev/null
done
'
    podman run --rm \
        --network "$NETWORK" \
        --env-file "$ENV_FILE" \
        -v "${MIGRATIONS_DIR}:/migrations:ro,Z" \
        "$POSTGRES_IMAGE" \
        sh -c "$runner_cmd"
}

if command -v psql >/dev/null 2>&1 && [[ -n "${MAILOX_USE_LOCAL_PSQL:-}" ]]; then
    eval "$(
        python3 - "$POSTGRES_URL" <<'PY'
import shlex, sys
from urllib.parse import parse_qs, unquote, urlparse

u = urlparse(sys.argv[1])
print(f"export PGHOST={shlex.quote(u.hostname or 'localhost')}")
print(f"export PGPORT={shlex.quote(str(u.port or 5432))}")
print(f"export PGUSER={shlex.quote(unquote(u.username or ''))}")
print(f"export PGPASSWORD={shlex.quote(unquote(u.password or ''))}")
print(f"export PGDATABASE={shlex.quote(u.path.lstrip('/'))}")

qs = parse_qs(u.query)
query_env_map = {
    "sslmode": "PGSSLMODE",
    "sslrootcert": "PGSSLROOTCERT",
    "sslcert": "PGSSLCERT",
    "sslkey": "PGSSLKEY",
    "channel_binding": "PGCHANNELBINDING",
    "connect_timeout": "PGCONNECT_TIMEOUT",
    "application_name": "PGAPPNAME",
    "options": "PGOPTIONS",
}
for param, env_var in query_env_map.items():
    values = qs.get(param)
    if values and values[0]:
        print(f"export {env_var}={shlex.quote(values[0])}")
PY
    )"
    unset POSTGRES_URL
    psql -v ON_ERROR_STOP=1 <<'SQL'
CREATE TABLE IF NOT EXISTS public.schema_migrations (
    version TEXT PRIMARY KEY,
    checksum TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
SQL
    for file in "${SQL_FILES[@]}"; do
        name="$(basename "$file")"
        checksum="$(sha256sum "$file" | awk '{print $1}')"
        existing="$(psql -At -v ON_ERROR_STOP=1 -v fname="$name" -c "SELECT checksum FROM public.schema_migrations WHERE version = :'fname'")"
        if [[ -n "$existing" ]]; then
            if [[ "$existing" != "$checksum" ]]; then
                echo "ERROR: Checksum mismatch for already-applied migration ${name}" >&2
                exit 1
            fi
            echo "SKIP: ${name} (already applied)"
            continue
        fi
        echo "APPLY: ${name}"
        psql -v ON_ERROR_STOP=1 --single-transaction -f "$file"
        psql -v ON_ERROR_STOP=1 -v fname="$name" -v csum="$checksum" -c \
            "INSERT INTO public.schema_migrations (version, checksum) VALUES (:'fname', :'csum')" >/dev/null
    done
else
    if ! command -v podman >/dev/null 2>&1; then
        echo "ERROR: Neither local psql (with MAILOX_USE_LOCAL_PSQL=1) nor podman is available" >&2
        exit 1
    fi
    run_sql_migrations_inside_runner
fi

echo "OK: Database migrations completed."
