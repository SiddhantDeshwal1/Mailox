#!/usr/bin/env bash
set -euo pipefail

export PATH="/usr/local/bin:/usr/bin:/bin${PATH:+:$PATH}"

if [[ "$(id -u)" -eq 0 ]] && id -u mailox >/dev/null 2>&1; then
    fwd_env=()
    for var in RELEASE_REVISION WEB_IMAGE_DIGEST BACKEND_IMAGE_DIGEST MIGRATE_IMAGE_DIGEST OCI_PIN_VERSIONS_FILE SKIP_PUBLIC MAILOX_DEPLOY_LOCKED POSTGRES_CLOUD_ENABLED; do
        if [[ -n "${!var+x}" ]]; then
            fwd_env+=("${var}=${!var}")
        fi
    done
    cd /home/mailox
    exec runuser -u mailox -- env ${fwd_env[@]+"${fwd_env[@]}"} "$0" "$@"
fi

UID_NUM="$(id -u)"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/${UID_NUM}}"
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=${XDG_RUNTIME_DIR}/bus}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MAILOX_BIN_DIR="${MAILOX_BIN_DIR:-/opt/mailox/bin}"
MAILOX_ENV_DIR="${MAILOX_ENV_DIR:-/opt/mailox/env}"
MAILOX_RELEASES_DIR="${MAILOX_RELEASES_DIR:-/opt/mailox/releases}"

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
        echo "ERROR: Temp directory ${candidate} is '${fs_type}', not tmpfs/ramfs; refusing to write secrets." >&2
        exit 1
    fi

    printf '%s\n' "$candidate"
}

RAM_BASE="$(select_ram_base)"

if [[ "${MAILOX_DEPLOY_LOCKED:-0}" != "1" ]]; then
    LOCK_FILE="${MAILOX_LOCK_FILE:-${RAM_BASE}/mailox-deploy.lock}"
    exec 9>"$LOCK_FILE"
    if ! flock -n 9; then
        echo "ERROR: Another Mailox deploy is currently in progress." >&2
        exit 1
    fi
fi

# Prevent background podman/conmon/rootlessport processes from inheriting the deploy lock fd.
podman() {
    command podman "$@" 9>&-
}

RAM_DIR="$(mktemp -d "${RAM_BASE}/mailox-deploy.XXXXXX")"
chmod 0700 "$RAM_DIR"
PREV_RAM_DIR=""

DEPLOY_SUCCEEDED=0
PG_PASSWORD_ROTATED=0
CUTOVER_STARTED=0

PREV_RELEASE_REVISION=""
PREV_WEB_IMAGE_DIGEST=""
PREV_BACKEND_IMAGE_DIGEST=""
PREV_MIGRATE_IMAGE_DIGEST=""

shred_and_remove_dir() {
    local dir="$1"
    if [[ -n "$dir" && -d "$dir" ]]; then
        if command -v shred >/dev/null 2>&1; then
            find "$dir" -type f -exec shred -u {} + 2>/dev/null || true
        fi
        rm -rf "$dir"
    fi
}

cleanup_candidates() {
    podman rm -f mailox-web-candidate mailox-backend-candidate >/dev/null 2>&1 || true
}

parse_env_value() {
    local env_file="$1"
    local key="$2"
    python3 -c '
import sys
path, target = sys.argv[1], sys.argv[2]
val = ""
with open(path, encoding="utf-8") as fh:
    for raw in fh:
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        if k.strip() == target:
            v = v.strip()
            if len(v) >= 2 and ((v[0] == v[-1] == "\"") or (v[0] == v[-1] == "\x27")):
                v = v[1:-1]
            val = v
print(val, end="")
' "$env_file" "$key"
}

rotate_postgres_password() {
    local pg_user="$1"
    local pg_db="$2"
    local auth_password="$3"
    local new_password="$4"

    python3 -c '
import sys
pg_user, auth_pw, new_pw = sys.argv[1], sys.argv[2], sys.argv[3]
role_ident = pg_user.replace("\"", "\"\"")
pw_literal = new_pw.replace("\x27", "\x27\x27")
sys.stdout.write(auth_pw + "\n")
sys.stdout.write(f"ALTER ROLE \"{role_ident}\" WITH PASSWORD \x27{pw_literal}\x27;\n")
' "$pg_user" "$auth_password" "$new_password" | \
        podman exec -i mailox-postgres sh -c \
            "IFS= read -r PGPASSWORD; export PGPASSWORD; exec psql -v ON_ERROR_STOP=1 -U $(printf '%q' "$pg_user") -d $(printf '%q' "$pg_db")"
}

start_live_stack() {
    local web_img="$1"
    local backend_img="$2"
    local env_dir="$3"
    local revision="$4"

    local prod_env="${MAILOX_ENV_DIR}/prod.env"
    local -a backend_env_args=()
    if [[ -f "$prod_env" ]]; then
        backend_env_args+=(--env-file "$prod_env")
    fi
    backend_env_args+=(--env-file "${env_dir}/backend.env")

    local -a worker_env_args=("${backend_env_args[@]}")
    if [[ -f "${env_dir}/worker.env" ]]; then
        worker_env_args+=(--env-file "${env_dir}/worker.env")
    fi

    local -a mail_worker_env_args=("${backend_env_args[@]}")
    if [[ -f "${env_dir}/mail-worker.env" ]]; then
        mail_worker_env_args+=(--env-file "${env_dir}/mail-worker.env")
    fi

    local -a web_env_args=()
    if [[ -f "${env_dir}/web.env" ]]; then
        web_env_args+=(--env-file "${env_dir}/web.env")
    fi

    podman rm -f mailox-web mailox-mail-worker mailox-outbox-worker mailox-backend >/dev/null 2>&1 || true

    echo "[deploy] Starting mailox-backend (${backend_img})..."
    podman run -d \
        --name mailox-backend \
        --network mailox-net \
        --add-host=host.containers.internal:host-gateway \
        --restart=always \
        -p 127.0.0.1:8200:8000 \
        "${backend_env_args[@]}" \
        --label app.mailox.service=mailox-backend \
        --label "app.mailox.revision=${revision}" \
        "$backend_img" >/dev/null

    echo "[deploy] Starting mailox-outbox-worker (${backend_img})..."
    podman run -d \
        --name mailox-outbox-worker \
        --network mailox-net \
        --restart=always \
        "${worker_env_args[@]}" \
        --label app.mailox.service=mailox-outbox-worker \
        --label "app.mailox.revision=${revision}" \
        "$backend_img" python -m app.auth.worker >/dev/null

    echo "[deploy] Starting mailox-mail-worker (${backend_img})..."
    podman run -d \
        --name mailox-mail-worker \
        --network mailox-net \
        --add-host=host.containers.internal:host-gateway \
        --restart=always \
        "${mail_worker_env_args[@]}" \
        --label app.mailox.service=mailox-mail-worker \
        --label "app.mailox.revision=${revision}" \
        "$backend_img" python -m app.mail.worker >/dev/null

    echo "[deploy] Starting mailox-web (${web_img})..."
    podman run -d \
        --name mailox-web \
        --network mailox-net \
        --restart=always \
        -p 127.0.0.1:3002:3000 \
        -e PORT=3000 \
        -e HOSTNAME=0.0.0.0 \
        -e BACKEND_INTERNAL_URL=http://mailox-backend:8000 \
        "${web_env_args[@]}" \
        --label app.mailox.service=mailox-web \
        --label "app.mailox.revision=${revision}" \
        "$web_img" >/dev/null
}

ensure_database_url_in_env_dir() {
    local env_dir="$1"
    python3 - "$env_dir" <<'PY'
import os
import sys
from pathlib import Path

env_dir = Path(sys.argv[1])
for name in ("backend.env", "worker.env", "migrate.env"):
    path = env_dir / name
    if not path.is_file():
        continue
    lines = path.read_text(encoding="utf-8").splitlines()
    kv = {}
    for line in lines:
        if "=" in line and not line.lstrip().startswith("#"):
            k, v = line.split("=", 1)
            kv[k.strip()] = v.strip()
    if "DATABASE_URL" not in kv and kv.get("POSTGRES_URL"):
        lines.append(f"DATABASE_URL={kv['POSTGRES_URL']}")
        path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        os.chmod(path, 0o600)
PY
}

on_exit() {
    local exit_code=$?
    set +e

    cleanup_candidates

    if [[ "$DEPLOY_SUCCEEDED" -ne 1 ]]; then
        echo "[deploy] Deployment failed (exit=${exit_code}); running rollback checks..." >&2

        local rollback_env_dir="$RAM_DIR"
        if [[ -n "$PREV_RAM_DIR" && -d "$PREV_RAM_DIR" && -f "${PREV_RAM_DIR}/backend.env" ]]; then
            rollback_env_dir="$PREV_RAM_DIR"
        fi

        if [[ "$PG_PASSWORD_ROTATED" -eq 1 && -n "$PREV_RAM_DIR" && -f "${PREV_RAM_DIR}/postgres.env" ]]; then
            echo "[deploy] Rolling back PostgreSQL role password to previous secret..." >&2
            local rb_user rb_db rb_old_pw rb_new_pw
            rb_user="$(parse_env_value "${PREV_RAM_DIR}/postgres.env" "POSTGRES_USER")"
            rb_db="$(parse_env_value "${PREV_RAM_DIR}/postgres.env" "POSTGRES_DB")"
            rb_old_pw="$(parse_env_value "${PREV_RAM_DIR}/postgres.env" "POSTGRES_PASSWORD")"
            rb_new_pw="$(parse_env_value "${RAM_DIR}/postgres.env" "POSTGRES_PASSWORD")"
            rb_user="${rb_user:-mailox}"
            rb_db="${rb_db:-mailox}"
            if [[ -n "$rb_old_pw" && -n "$rb_new_pw" ]]; then
                rotate_postgres_password "$rb_user" "$rb_db" "$rb_new_pw" "$rb_old_pw" || \
                    echo "ERROR: PostgreSQL password rollback failed!" >&2
            fi
        fi

        if [[ "$CUTOVER_STARTED" -eq 1 ]]; then
            if [[ -n "$PREV_WEB_IMAGE_DIGEST" && -n "$PREV_BACKEND_IMAGE_DIGEST" && -f "${rollback_env_dir}/backend.env" ]]; then
                echo "[deploy] Rolling back live containers to previous revision (${PREV_RELEASE_REVISION:-unknown})..." >&2
                start_live_stack \
                    "$PREV_WEB_IMAGE_DIGEST" \
                    "$PREV_BACKEND_IMAGE_DIGEST" \
                    "$rollback_env_dir" \
                    "${PREV_RELEASE_REVISION:-rollback}" || \
                    echo "ERROR: Failed to restart previous containers during rollback!" >&2

                SKIP_PUBLIC="${SKIP_PUBLIC:-0}" "${SCRIPT_DIR}/healthcheck.sh" --mode live || \
                    echo "ERROR: Healthcheck failed after container rollback!" >&2
            else
                echo "WARNING: Previous release digests unavailable; cannot restore prior containers." >&2
            fi
        fi
    fi

    shred_and_remove_dir "$RAM_DIR"
    shred_and_remove_dir "$PREV_RAM_DIR"
    exit "$exit_code"
}

trap on_exit EXIT
trap 'exit 130' INT TERM

load_env_safe() {
    local env_file="$1"
    [[ -f "$env_file" ]] || return 0
    local raw_line line key val
    while IFS= read -r raw_line || [[ -n "$raw_line" ]]; do
        line="${raw_line#"${raw_line%%[![:space:]]*}"}"
        [[ -z "$line" || "$line" == \#* ]] && continue
        [[ "$line" == export\ * ]] && line="${line#export }"
        [[ "$line" == *=* ]] || continue
        key="${line%%=*}"
        val="${line#*=}"
        key="${key%"${key##*[![:space:]]}"}"
        val="${val#"${val%%[![:space:]]*}"}"
        val="${val%"${val##*[![:space:]]}"}"
        if [[ ${#val} -ge 2 ]]; then
            if [[ ( "$val" == \"*\" && "$val" == *\" ) || ( "$val" == \'*\' && "$val" == *\' ) ]]; then
                val="${val:1:${#val}-2}"
            fi
        fi
        if [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
            printf -v "$key" '%s' "$val"
            export "${key?}"
        fi
    done < "$env_file"
}

POSTGRES_CLOUD_ENABLED_OVERRIDE="${POSTGRES_CLOUD_ENABLED:-}"

OCI_VAULT_ENV="${MAILOX_ENV_DIR}/oci-vault.env"
load_env_safe "$OCI_VAULT_ENV"

PROD_ENV="${MAILOX_ENV_DIR}/prod.env"
load_env_safe "$PROD_ENV"

if [[ -n "$POSTGRES_CLOUD_ENABLED_OVERRIDE" ]]; then
    POSTGRES_CLOUD_ENABLED="$POSTGRES_CLOUD_ENABLED_OVERRIDE"
elif [[ -z "${POSTGRES_CLOUD_ENABLED:-}" && -f "$PROD_ENV" ]]; then
    POSTGRES_CLOUD_ENABLED="$(parse_env_value "$PROD_ENV" "POSTGRES_CLOUD_ENABLED")"
fi
POSTGRES_CLOUD_ENABLED="${POSTGRES_CLOUD_ENABLED:-false}"
POSTGRES_CLOUD_ENABLED="${POSTGRES_CLOUD_ENABLED,,}"

resolve_image_and_revision() {
    local repo="$1"
    local tag="${repo}:production"
    podman pull --quiet "$tag" >/dev/null
    local rev digest repo_digests_json matched
    rev="$(podman image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$tag" | tr -d '[:space:]')"
    repo_digests_json="$(podman image inspect --format '{{json .RepoDigests}}' "$tag" 2>/dev/null || echo '[]')"
    matched="$(python3 -c '
import json, sys
repo = sys.argv[1] + "@sha256:"
for d in json.loads(sys.argv[2] or "[]"):
    if isinstance(d, str) and d.startswith(repo):
        print(d)
        break
' "$repo" "$repo_digests_json")"
    if [[ -z "$matched" ]]; then
        digest="$(podman image inspect --format '{{.Digest}}' "$tag" | tr -d '[:space:]')"
        matched="${repo}@${digest}"
    fi
    printf '%s|%s\n' "$rev" "$matched"
}

if [[ -z "${WEB_IMAGE_DIGEST:-}" || -z "${BACKEND_IMAGE_DIGEST:-}" || -z "${MIGRATE_IMAGE_DIGEST:-}" || -z "${RELEASE_REVISION:-}" ]]; then
    echo "[deploy] Resolving :production images and verifying matching revisions..."
    IFS='|' read -r rev_web WEB_IMAGE_DIGEST <<< "$(resolve_image_and_revision "ghcr.io/siddhantdeshwal1/mailox-web")"
    IFS='|' read -r rev_backend BACKEND_IMAGE_DIGEST <<< "$(resolve_image_and_revision "ghcr.io/siddhantdeshwal1/mailox-backend")"
    IFS='|' read -r rev_migrate MIGRATE_IMAGE_DIGEST <<< "$(resolve_image_and_revision "ghcr.io/siddhantdeshwal1/mailox-db-migrate")"

    if [[ -z "$rev_web" || "$rev_web" != "$rev_backend" || "$rev_web" != "$rev_migrate" ]]; then
        echo "ERROR: Image revisions mismatch (web=${rev_web}, backend=${rev_backend}, migrate=${rev_migrate})." >&2
        exit 1
    fi
    RELEASE_REVISION="$rev_web"
fi

CURRENT_ENV_FILE="${MAILOX_RELEASES_DIR}/current.env"
CURRENT_SECRETS_FILE="${MAILOX_RELEASES_DIR}/current-secrets.json"

if [[ -f "$CURRENT_ENV_FILE" ]]; then
    while IFS='=' read -r k v; do
        case "$k" in
            RELEASE_REVISION) PREV_RELEASE_REVISION="$v" ;;
            WEB_IMAGE_DIGEST) PREV_WEB_IMAGE_DIGEST="$v" ;;
            BACKEND_IMAGE_DIGEST) PREV_BACKEND_IMAGE_DIGEST="$v" ;;
            MIGRATE_IMAGE_DIGEST) PREV_MIGRATE_IMAGE_DIGEST="$v" ;;
        esac
    done < "$CURRENT_ENV_FILE"
fi

if [[ "${OCI_VAULT_ENABLED:-false}" != "true" ]]; then
    echo "ERROR: OCI_VAULT_ENABLED must be 'true' for production deployment." >&2
    exit 1
fi

echo "[deploy] Fetching runtime secrets into RAM directory..."
VERSIONS_FILE="${RAM_DIR}/versions.json"
fetch_args=(
    --write-dir "$RAM_DIR"
    --pin-versions "$VERSIONS_FILE"
)
if [[ -n "${OCI_PIN_VERSIONS_FILE:-}" && -s "${OCI_PIN_VERSIONS_FILE:-}" ]]; then
    fetch_args+=(--versions-file "$OCI_PIN_VERSIONS_FILE")
fi
"${MAILOX_BIN_DIR}/fetch-oci-secrets.py" "${fetch_args[@]}"
ensure_database_url_in_env_dir "$RAM_DIR"

for required_env in migrate.env backend.env mail-worker.env web.env; do
    if [[ ! -f "${RAM_DIR}/${required_env}" ]]; then
        echo "ERROR: fetch-oci-secrets.py did not generate ${RAM_DIR}/${required_env}." >&2
        exit 1
    fi
done

if [[ "$POSTGRES_CLOUD_ENABLED" != "true" && ! -f "${RAM_DIR}/postgres.env" ]]; then
    echo "ERROR: fetch-oci-secrets.py did not generate ${RAM_DIR}/postgres.env." >&2
    exit 1
fi

if [[ "$POSTGRES_CLOUD_ENABLED" == "true" ]]; then
    echo "[deploy] Neon cloud PostgreSQL is active (POSTGRES_CLOUD_ENABLED=true); skipping mailox-postgres.service start, pg_isready check, and local container password rotation (local mailox-postgres-data is preserved)."
else
    # Ensure mailox-postgres is running and healthy before password checks or migrations
    if systemctl --user list-unit-files mailox-postgres.service >/dev/null 2>&1; then
        systemctl --user start mailox-postgres.service
    fi

    PG_USER="$(parse_env_value "${RAM_DIR}/postgres.env" "POSTGRES_USER")"
    PG_DB="$(parse_env_value "${RAM_DIR}/postgres.env" "POSTGRES_DB")"
    PG_USER="${PG_USER:-mailox}"
    PG_DB="${PG_DB:-mailox}"

    echo "[deploy] Waiting for mailox-postgres readiness..."
    pg_ready=0
    for ((i = 1; i <= 30; i++)); do
        if podman exec mailox-postgres pg_isready -U "$PG_USER" -d "$PG_DB" >/dev/null 2>&1; then
            pg_ready=1
            break
        fi
        sleep 2
    done
    if [[ "$pg_ready" -ne 1 ]]; then
        echo "ERROR: mailox-postgres did not become ready in time." >&2
        exit 1
    fi
fi

# Check for secret version changes and rotate live local PostgreSQL password if changed
if [[ -f "$CURRENT_SECRETS_FILE" ]]; then
    secrets_changed=0
    if ! python3 -c '
import json, sys
with open(sys.argv[1], encoding="utf-8") as f1, open(sys.argv[2], encoding="utf-8") as f2:
    sys.exit(0 if json.load(f1) == json.load(f2) else 1)
' "$VERSIONS_FILE" "$CURRENT_SECRETS_FILE"; then
        secrets_changed=1
    fi

    if [[ "$secrets_changed" -eq 1 ]]; then
        echo "[deploy] Secret versions changed; fetching previous pinned secrets for safe rotation/rollback..."
        PREV_RAM_DIR="$(mktemp -d "${RAM_BASE}/mailox-prev.XXXXXX")"
        chmod 0700 "$PREV_RAM_DIR"
        "${MAILOX_BIN_DIR}/fetch-oci-secrets.py" \
            --write-dir "$PREV_RAM_DIR" \
            --versions-file "$CURRENT_SECRETS_FILE"
        ensure_database_url_in_env_dir "$PREV_RAM_DIR"

        if [[ "$POSTGRES_CLOUD_ENABLED" != "true" ]]; then
            OLD_PG_PASS="$(parse_env_value "${PREV_RAM_DIR}/postgres.env" "POSTGRES_PASSWORD")"
            NEW_PG_PASS="$(parse_env_value "${RAM_DIR}/postgres.env" "POSTGRES_PASSWORD")"
            if [[ -n "$OLD_PG_PASS" && -n "$NEW_PG_PASS" && "$OLD_PG_PASS" != "$NEW_PG_PASS" ]]; then
                echo "[deploy] Rotating PostgreSQL application role password..."
                rotate_postgres_password "$PG_USER" "$PG_DB" "$OLD_PG_PASS" "$NEW_PG_PASS"
                PG_PASSWORD_ROTATED=1
            fi
        fi
    fi
fi

# Run migrations and seed owner
echo "[deploy] Running mailox-db-migrate migrate & seed-owner..."
declare -a migrate_env_args=()
if [[ -f "$PROD_ENV" ]]; then
    migrate_env_args+=(--env-file "$PROD_ENV")
fi
migrate_env_args+=(--env-file "${RAM_DIR}/migrate.env")

podman run --rm --network mailox-net "${migrate_env_args[@]}" "$MIGRATE_IMAGE_DIGEST" migrate

GMAIL_SYNC_VAL="${GMAIL_SYNC_ENABLED:-}"
if [[ -z "$GMAIL_SYNC_VAL" && -f "$PROD_ENV" ]]; then
    GMAIL_SYNC_VAL="$(parse_env_value "$PROD_ENV" "GMAIL_SYNC_ENABLED")"
fi
if [[ "${GMAIL_SYNC_VAL,,}" == "true" ]]; then
    echo "[deploy] Running mailox-db-migrate migrate-mongo..."
    podman run --rm --network mailox-net \
        --add-host=host.containers.internal:host-gateway \
        "${migrate_env_args[@]}" "$MIGRATE_IMAGE_DIGEST" migrate-mongo
else
    echo "[deploy] Skipping migrate-mongo (GMAIL_SYNC_ENABLED=${GMAIL_SYNC_VAL:-false})."
fi

OWNER_EMAIL_VAL="${OWNER_EMAIL:-$(parse_env_value "${RAM_DIR}/migrate.env" "OWNER_EMAIL")}"
if [[ -n "$OWNER_EMAIL_VAL" ]]; then
    podman run --rm --network mailox-net "${migrate_env_args[@]}" "$MIGRATE_IMAGE_DIGEST" seed-owner
else
    echo "[deploy] Skipping seed-owner (OWNER_EMAIL is unset)."
fi

# Start isolated candidate containers and run candidate healthcheck + synthetic login probe
cleanup_candidates
echo "[deploy] Starting isolated candidate containers (backend :18200, web :13002)..."

declare -a cand_backend_env_args=()
if [[ -f "$PROD_ENV" ]]; then
    cand_backend_env_args+=(--env-file "$PROD_ENV")
fi
cand_backend_env_args+=(--env-file "${RAM_DIR}/backend.env")

podman run -d \
    --name mailox-backend-candidate \
    --network mailox-net \
    --add-host=host.containers.internal:host-gateway \
    -p 127.0.0.1:18200:8000 \
    "${cand_backend_env_args[@]}" \
    "$BACKEND_IMAGE_DIGEST" >/dev/null

podman run -d \
    --name mailox-web-candidate \
    --network mailox-net \
    -p 127.0.0.1:13002:3000 \
    -e PORT=3000 \
    -e HOSTNAME=0.0.0.0 \
    -e BACKEND_INTERNAL_URL=http://mailox-backend-candidate:8000 \
    --env-file "${RAM_DIR}/web.env" \
    "$WEB_IMAGE_DIGEST" >/dev/null

probe_arg=()
if [[ -f "${RAM_DIR}/probe.env" ]]; then
    probe_arg=(--probe-env "${RAM_DIR}/probe.env")
elif grep -q '^HEALTHCHECK_PROBE_EMAIL=' "${RAM_DIR}/backend.env" 2>/dev/null; then
    probe_arg=(--probe-env "${RAM_DIR}/backend.env")
elif grep -q '^HEALTHCHECK_PROBE_EMAIL=' "${RAM_DIR}/migrate.env" 2>/dev/null; then
    probe_arg=(--probe-env "${RAM_DIR}/migrate.env")
fi

CANDIDATE_BACKEND_PORT=18200 CANDIDATE_WEB_PORT=13002 \
    "${SCRIPT_DIR}/healthcheck.sh" --mode candidate ${probe_arg[@]+"${probe_arg[@]}"}

cleanup_candidates

# Cut over live containers
CUTOVER_STARTED=1
start_live_stack "$WEB_IMAGE_DIGEST" "$BACKEND_IMAGE_DIGEST" "$RAM_DIR" "$RELEASE_REVISION"

# Verify live local + worker + Caddy HTTPS routes
SKIP_PUBLIC="${SKIP_PUBLIC:-0}" "${SCRIPT_DIR}/healthcheck.sh" --mode live

# Persist non-secret release metadata atomically
mkdir -p "$MAILOX_RELEASES_DIR"
tmp_current_env="$(mktemp "${MAILOX_RELEASES_DIR}/.current.env.XXXXXX")"
chmod 0644 "$tmp_current_env"
cat > "$tmp_current_env" <<EOF
RELEASE_REVISION=${RELEASE_REVISION}
WEB_IMAGE_DIGEST=${WEB_IMAGE_DIGEST}
BACKEND_IMAGE_DIGEST=${BACKEND_IMAGE_DIGEST}
MIGRATE_IMAGE_DIGEST=${MIGRATE_IMAGE_DIGEST}
DEPLOYED_AT=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
EOF
mv -f "$tmp_current_env" "$CURRENT_ENV_FILE"

tmp_current_secrets="$(mktemp "${MAILOX_RELEASES_DIR}/.current-secrets.json.XXXXXX")"
chmod 0644 "$tmp_current_secrets"
cp "$VERSIONS_FILE" "$tmp_current_secrets"
mv -f "$tmp_current_secrets" "$CURRENT_SECRETS_FILE"

DEPLOY_SUCCEEDED=1
echo "[deploy] Successfully deployed revision ${RELEASE_REVISION}."
