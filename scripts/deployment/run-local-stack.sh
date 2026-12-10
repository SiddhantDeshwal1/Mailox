#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
COMPOSE_FILE="${REPO_ROOT}/docker-compose.yml"

if [[ ! -f "$COMPOSE_FILE" ]]; then
    echo "ERROR: docker-compose.yml not found at ${COMPOSE_FILE}" >&2
    exit 1
fi

select_ram_base() {
    local candidate=""
    if [[ -n "${XDG_RUNTIME_DIR:-}" && -d "$XDG_RUNTIME_DIR" && -w "$XDG_RUNTIME_DIR" ]]; then
        candidate="$XDG_RUNTIME_DIR"
    elif [[ -d /dev/shm && -w /dev/shm ]]; then
        candidate="/dev/shm"
    else
        echo "ERROR: No writable RAM-backed temp directory (\$XDG_RUNTIME_DIR or /dev/shm)." >&2
        exit 1
    fi

    local fs_type=""
    fs_type="$(stat -f -c %T "$candidate" 2>/dev/null || true)"
    if [[ -n "$fs_type" && "$fs_type" != "tmpfs" && "$fs_type" != "ramfs" ]]; then
        echo "ERROR: Directory '${candidate}' is '${fs_type}', expected tmpfs or ramfs." >&2
        exit 1
    fi

    printf '%s\n' "$candidate"
}

detect_compose_cmd() {
    if command -v podman >/dev/null 2>&1 && podman compose version >/dev/null 2>&1; then
        COMPOSE_CMD=(podman compose)
    elif command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
        COMPOSE_CMD=(docker compose)
    elif command -v podman-compose >/dev/null 2>&1; then
        COMPOSE_CMD=(podman-compose)
    elif command -v docker-compose >/dev/null 2>&1; then
        COMPOSE_CMD=(docker-compose)
    else
        echo "ERROR: Neither 'podman compose' nor 'docker compose' is available." >&2
        exit 1
    fi
}

RAM_BASE="$(select_ram_base)"
RAM_STATE_DIR="${RAM_BASE}/mailox-local-$(id -u)"
RAM_CREDS_FILE="${RAM_STATE_DIR}/local.env"

mkdir -p "$RAM_STATE_DIR"
chmod 0700 "$RAM_STATE_DIR"

if [[ ! -f "$RAM_CREDS_FILE" ]]; then
    python3 - "$RAM_CREDS_FILE" <<'PY'
import base64
import os
import secrets
import sys
from pathlib import Path

target = Path(sys.argv[1])
pg_pw = secrets.token_urlsafe(24)
jwt_secret = secrets.token_hex(32)
oauth_key = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii")

tmp_fd = os.open(
    str(target), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600
)
with os.fdopen(tmp_fd, "w", encoding="utf-8") as fh:
    fh.write(f"POSTGRES_PASSWORD={pg_pw}\n")
    fh.write(f"JWT_SECRET={jwt_secret}\n")
    fh.write(f"GMAIL_OAUTH_ENCRYPTION_KEY={oauth_key}\n")
os.chmod(target, 0o600)
PY
fi

# Preserve any caller-provided environment overrides while loading RAM defaults.
load_ram_defaults() {
    local raw_line key val
    while IFS= read -r raw_line || [[ -n "$raw_line" ]]; do
        [[ -z "$raw_line" || "$raw_line" == \#* || "$raw_line" != *=* ]] && continue
        key="${raw_line%%=*}"
        val="${raw_line#*=}"
        if [[ -z "${!key:-}" ]]; then
            printf -v "$key" '%s' "$val"
            export "${key?}"
        fi
    done < "$RAM_CREDS_FILE"
}

load_ram_defaults

if [[ "${GMAIL_SYNC_ENABLED:-false}" == "true" && -z "${MONGODB_URL:-}" ]]; then
    if [[ -n "${MONGODB_PASSWORD:-}" ]]; then
        MONGODB_URL="$(python3 -c '
import os
from urllib.parse import quote
user = quote(os.environ.get("MONGODB_USER", "mailox"), safe="")
pw = quote(os.environ["MONGODB_PASSWORD"], safe="")
host = os.environ.get("MONGODB_HOST", "host.containers.internal")
port = os.environ.get("MONGODB_PORT", "27017")
db = os.environ.get("MONGODB_DB", "mailox_mail")
auth_src = quote(os.environ.get("MONGODB_AUTH_SOURCE", "admin"), safe="")
print(f"mongodb://{user}:{pw}@{host}:{port}/{db}?authSource={auth_src}")
')"
    else
        MONGODB_URL="mongodb://${MONGODB_HOST:-host.containers.internal}:${MONGODB_PORT:-27017}/${MONGODB_DB:-mailox_mail}"
    fi
    export MONGODB_URL
fi

detect_compose_cmd

compose_args=(-f "$COMPOSE_FILE")
has_profile=0
has_down_volumes=0
for arg in "$@"; do
    case "$arg" in
        --profile|--profile=*) has_profile=1 ;;
        -v|--volumes) has_down_volumes=1 ;;
    esac
done

if [[ "${GMAIL_SYNC_ENABLED:-false}" == "true" && "$has_profile" -eq 0 ]]; then
    compose_args+=(--profile mail)
fi

if [[ $# -eq 0 ]]; then
    set -- up -d
fi

echo "[local-stack] Using ${COMPOSE_CMD[*]} with ephemeral RAM credentials in ${RAM_STATE_DIR}..."
"${COMPOSE_CMD[@]}" "${compose_args[@]}" "$@"

if [[ "${1:-}" == "down" && "$has_down_volumes" -eq 1 ]]; then
    if command -v shred >/dev/null 2>&1; then
        shred -u "$RAM_CREDS_FILE" 2>/dev/null || true
    fi
    rm -rf "$RAM_STATE_DIR"
fi
