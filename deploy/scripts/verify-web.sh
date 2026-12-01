#!/usr/bin/env bash
set -euo pipefail

export PATH="/usr/local/bin:/usr/bin:/bin${PATH:+:$PATH}"

LOCAL_URL="${LOCAL_URL:-http://127.0.0.1:3002/api/health}"
PUBLIC_URL="${PUBLIC_URL:-https://mailox.me/api/health}"
SKIP_PUBLIC="${SKIP_PUBLIC:-0}"
RETRIES="${RETRIES:-12}"
SLEEP_SECONDS="${SLEEP_SECONDS:-3}"

while [[ $# -gt 0 ]]; do
    case "$1" in
        --local-url)
            LOCAL_URL="$2"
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

tmp_body="$(mktemp)"
trap 'rm -f "$tmp_body"' EXIT

check_json_ok() {
    local file="$1"
    if command -v jq >/dev/null 2>&1; then
        jq -e '.status == "ok"' "$file" >/dev/null 2>&1
    else
        grep -Eq '"status"[[:space:]]*:[[:space:]]*"ok"' "$file"
    fi
}

echo "Verifying local health endpoint: ${LOCAL_URL}"
local_ok=0
for ((attempt = 1; attempt <= RETRIES; attempt++)); do
    : > "$tmp_body"
    http_code="$(curl -sS -o "$tmp_body" -w '%{http_code}' --max-time 5 "$LOCAL_URL" 2>/dev/null || true)"
    if [[ "$http_code" == "200" ]] && check_json_ok "$tmp_body"; then
        echo "Local health check passed on attempt ${attempt}/${RETRIES} (HTTP 200, status=ok)."
        local_ok=1
        break
    fi
    echo "Local check attempt ${attempt}/${RETRIES} failed (HTTP ${http_code:-000}); retrying in ${SLEEP_SECONDS}s..." >&2
    if ((attempt < RETRIES)); then
        sleep "$SLEEP_SECONDS"
    fi
done

if [[ "$local_ok" -ne 1 ]]; then
    echo "ERROR: Local health check failed after ${RETRIES} attempts: ${LOCAL_URL}" >&2
    exit 1
fi

if [[ "$SKIP_PUBLIC" == "1" || "$SKIP_PUBLIC" == "true" ]]; then
    echo "Skipping public health check (SKIP_PUBLIC=${SKIP_PUBLIC})."
    exit 0
fi

echo "Verifying public health endpoint: ${PUBLIC_URL}"
public_ok=0
for ((attempt = 1; attempt <= RETRIES; attempt++)); do
    : > "$tmp_body"
    http_code="$(curl -sS -o "$tmp_body" -w '%{http_code}' --max-time 10 "$PUBLIC_URL" 2>/dev/null || true)"
    if [[ "$http_code" == "200" ]]; then
        echo "Public health check passed on attempt ${attempt}/${RETRIES} (HTTP 200)."
        public_ok=1
        break
    fi
    echo "Public check attempt ${attempt}/${RETRIES} failed (HTTP ${http_code:-000}); retrying in ${SLEEP_SECONDS}s..." >&2
    if ((attempt < RETRIES)); then
        sleep "$SLEEP_SECONDS"
    fi
done

if [[ "$public_ok" -ne 1 ]]; then
    echo "ERROR: Public health check failed after ${RETRIES} attempts: ${PUBLIC_URL}" >&2
    exit 1
fi
