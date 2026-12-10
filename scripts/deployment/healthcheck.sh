#!/usr/bin/env bash
set -euo pipefail

export PATH="/usr/local/bin:/usr/bin:/bin${PATH:+:$PATH}"

MODE="live"
BACKEND_URL="${BACKEND_URL:-}"
WEB_URL="${WEB_URL:-}"
PUBLIC_URL="${PUBLIC_URL:-https://mailox.me}"
SKIP_PUBLIC="${SKIP_PUBLIC:-0}"
SKIP_WORKER="${SKIP_WORKER:-0}"
PROBE_ENV_FILE="${PROBE_ENV_FILE:-}"
RUN_PROBE="${RUN_PROBE:-auto}"
RETRIES="${RETRIES:-15}"
SLEEP_SECONDS="${SLEEP_SECONDS:-2}"

while [[ $# -gt 0 ]]; do
    case "$1" in
        --mode)
            MODE="$2"
            shift 2
            ;;
        --backend-url)
            BACKEND_URL="$2"
            shift 2
            ;;
        --web-url)
            WEB_URL="$2"
            shift 2
            ;;
        --public-url)
            PUBLIC_URL="$2"
            shift 2
            ;;
        --skip-public)
            SKIP_PUBLIC="1"
            shift
            ;;
        --skip-worker)
            SKIP_WORKER="1"
            shift
            ;;
        --probe-env)
            PROBE_ENV_FILE="$2"
            shift 2
            ;;
        --run-probe)
            RUN_PROBE="1"
            shift
            ;;
        --retries)
            RETRIES="$2"
            shift 2
            ;;
        --sleep)
            SLEEP_SECONDS="$2"
            shift 2
            ;;
        *)
            echo "Unknown argument: $1" >&2
            exit 2
            ;;
    esac
done

case "$MODE" in
    candidate)
        BACKEND_URL="${BACKEND_URL:-http://127.0.0.1:${CANDIDATE_BACKEND_PORT:-18200}}"
        WEB_URL="${WEB_URL:-http://127.0.0.1:${CANDIDATE_WEB_PORT:-13002}}"
        SKIP_PUBLIC="1"
        SKIP_WORKER="1"
        if [[ "$RUN_PROBE" == "auto" ]]; then
            RUN_PROBE="1"
        fi
        ;;
    live)
        BACKEND_URL="${BACKEND_URL:-http://127.0.0.1:${BACKEND_PORT:-8200}}"
        WEB_URL="${WEB_URL:-http://127.0.0.1:${WEB_PORT:-3002}}"
        if [[ "$RUN_PROBE" == "auto" ]]; then
            RUN_PROBE="0"
        fi
        ;;
    *)
        echo "Invalid --mode '$MODE' (expected 'candidate' or 'live')." >&2
        exit 2
        ;;
esac

select_ram_base() {
    if [[ -n "${XDG_RUNTIME_DIR:-}" && -d "$XDG_RUNTIME_DIR" && -w "$XDG_RUNTIME_DIR" ]]; then
        printf '%s\n' "$XDG_RUNTIME_DIR"
    elif [[ -d /dev/shm && -w /dev/shm ]]; then
        printf '%s\n' "/dev/shm"
    else
        echo "ERROR: No writable RAM-backed temp directory (\$XDG_RUNTIME_DIR or /dev/shm)." >&2
        exit 1
    fi
}

RAM_BASE="$(select_ram_base)"
WORK_DIR="$(mktemp -d "${RAM_BASE}/mailox-hc.XXXXXX")"
chmod 0700 "$WORK_DIR"

cleanup() {
    if [[ -d "$WORK_DIR" ]]; then
        if command -v shred >/dev/null 2>&1; then
            find "$WORK_DIR" -type f -exec shred -u {} + 2>/dev/null || true
        fi
        rm -rf "$WORK_DIR"
    fi
}
trap cleanup EXIT

TMP_BODY="${WORK_DIR}/body.tmp"
COOKIE_JAR="${WORK_DIR}/cookies.txt"

check_json_health_ok() {
    local file="$1"
    if command -v jq >/dev/null 2>&1; then
        jq -e '.status == "ok"' "$file" >/dev/null 2>&1
    else
        grep -Eq '"status"[[:space:]]*:[[:space:]]*"ok"' "$file"
    fi
}

check_http_status() {
    local label="$1"
    local method="$2"
    local url="$3"
    local expected_code="$4"
    local validator="${5:-}"
    local attempt=1
    local http_code=""

    for ((attempt = 1; attempt <= RETRIES; attempt++)); do
        : > "$TMP_BODY"
        http_code="$(curl -sS -X "$method" -o "$TMP_BODY" -w '%{http_code}' --max-time 8 "$url" 2>/dev/null || true)"
        if [[ "$http_code" == "$expected_code" ]]; then
            if [[ -z "$validator" ]] || "$validator" "$TMP_BODY"; then
                echo "[healthcheck:${MODE}] PASS ${label} (${method} ${url} -> ${http_code})"
                return 0
            fi
        fi
        if ((attempt < RETRIES)); then
            sleep "$SLEEP_SECONDS"
        fi
    done

    echo "[healthcheck:${MODE}] FAIL ${label} (${method} ${url} -> got ${http_code:-000}, expected ${expected_code})" >&2
    return 1
}

check_backend_endpoints() {
    local base_url="$1"
    local prefix="$2"
    check_http_status "${prefix}:healthz" "GET" "${base_url}/healthz" "200"
    check_http_status "${prefix}:capabilities" "GET" "${base_url}/api/v1/auth/capabilities" "200"
    check_http_status "${prefix}:me-unauth" "GET" "${base_url}/api/v1/auth/me" "401"
    check_http_status "${prefix}:refresh-unauth" "POST" "${base_url}/api/v1/auth/refresh" "401"
}

check_web_endpoints() {
    local base_url="$1"
    local prefix="$2"
    check_http_status "${prefix}:api-health" "GET" "${base_url}/api/health" "200" "check_json_health_ok"
    check_http_status "${prefix}:home" "GET" "${base_url}/" "200"
    check_http_status "${prefix}:login" "GET" "${base_url}/login" "200"
}

run_synthetic_probe() {
    local api_base="$1"

    if [[ -n "$PROBE_ENV_FILE" && -f "$PROBE_ENV_FILE" ]]; then
        set -a
        # shellcheck disable=SC1090
        source "$PROBE_ENV_FILE"
        set +a
    fi

    local probe_email="${HEALTHCHECK_PROBE_EMAIL:-}"
    local probe_password="${HEALTHCHECK_PROBE_PASSWORD:-}"
    if [[ -z "$probe_email" || -z "$probe_password" ]]; then
        echo "[healthcheck:${MODE}] Synthetic login probe skipped (HEALTHCHECK_PROBE_EMAIL/PASSWORD not configured)."
        return 0
    fi

    local payload_file="${WORK_DIR}/probe-login.json"
    python3 -c '
import json, os, sys
with open(sys.argv[1], "w", encoding="utf-8") as fh:
    json.dump({
        "email": os.environ["HEALTHCHECK_PROBE_EMAIL"],
        "password": os.environ["HEALTHCHECK_PROBE_PASSWORD"],
    }, fh)
' "$payload_file"
    chmod 0600 "$payload_file"

    : > "$COOKIE_JAR"
    chmod 0600 "$COOKIE_JAR"

    local login_code
    login_code="$(curl -sS -o "$TMP_BODY" -w '%{http_code}' --max-time 10 \
        -c "$COOKIE_JAR" \
        -H "Content-Type: application/json" \
        --data-binary "@${payload_file}" \
        "${api_base}/api/v1/auth/login" 2>/dev/null || true)"
    if [[ "$login_code" != "200" ]]; then
        echo "[healthcheck:${MODE}] FAIL probe:login (${api_base}/api/v1/auth/login -> ${login_code:-000})" >&2
        return 1
    fi

    local me_code
    me_code="$(curl -sS -o "$TMP_BODY" -w '%{http_code}' --max-time 10 \
        -b "$COOKIE_JAR" \
        "${api_base}/api/v1/auth/me" 2>/dev/null || true)"
    if [[ "$me_code" != "200" ]]; then
        echo "[healthcheck:${MODE}] FAIL probe:me (${api_base}/api/v1/auth/me -> ${me_code:-000})" >&2
        return 1
    fi

    local logout_code
    logout_code="$(curl -sS -X POST -o /dev/null -w '%{http_code}' --max-time 10 \
        -b "$COOKIE_JAR" \
        "${api_base}/api/v1/auth/logout" 2>/dev/null || true)"
    if [[ "$logout_code" != "200" && "$logout_code" != "204" ]]; then
        echo "[healthcheck:${MODE}] WARN probe:logout returned HTTP ${logout_code:-000}" >&2
    fi

    echo "[healthcheck:${MODE}] PASS synthetic login probe (${probe_email})"
}

check_backend_endpoints "$BACKEND_URL" "backend"
check_web_endpoints "$WEB_URL" "web"

if [[ "$RUN_PROBE" == "1" ]]; then
    run_synthetic_probe "$BACKEND_URL"
fi

if [[ "$MODE" == "live" && "$SKIP_WORKER" != "1" && "$SKIP_WORKER" != "true" ]]; then
    for worker_name in mailox-outbox-worker mailox-mail-worker; do
        worker_running="$(podman container inspect --format '{{.State.Running}}' "$worker_name" 2>/dev/null || echo "false")"
        if [[ "$worker_running" != "true" ]]; then
            echo "[healthcheck:live] FAIL ${worker_name} is not running (State.Running=${worker_running})" >&2
            exit 1
        fi
        echo "[healthcheck:live] PASS ${worker_name} running"
    done
fi

if [[ "$MODE" == "live" && "$SKIP_PUBLIC" != "1" && "$SKIP_PUBLIC" != "true" ]]; then
    check_http_status "caddy:home" "GET" "${PUBLIC_URL}/" "200"
    check_http_status "caddy:login" "GET" "${PUBLIC_URL}/login" "200"
    check_http_status "caddy:capabilities" "GET" "${PUBLIC_URL}/api/v1/auth/capabilities" "200"
    check_http_status "caddy:me-unauth" "GET" "${PUBLIC_URL}/api/v1/auth/me" "401"
    check_http_status "caddy:refresh-unauth" "POST" "${PUBLIC_URL}/api/v1/auth/refresh" "401"
fi

echo "[healthcheck:${MODE}] All checks passed."
