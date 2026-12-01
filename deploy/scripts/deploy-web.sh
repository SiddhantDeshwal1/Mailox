#!/usr/bin/env bash
set -euo pipefail

if [[ "$(id -u)" -eq 0 ]] && id -u mailox >/dev/null 2>&1; then
    fwd_env=()
    for var in TARGET_IMAGE LOCAL_URL PUBLIC_URL SKIP_PUBLIC RETRIES SLEEP_SECONDS; do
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
CANONICAL_IMAGE="ghcr.io/siddhantdeshwal1/mailox-web:production"
TARGET_IMAGE="${1:-${TARGET_IMAGE:-$CANONICAL_IMAGE}}"
STATE_DIR="${HOME}/.local/share/mailox"
PREV_IMAGE_FILE="${STATE_DIR}/previous-web-image-id"

mkdir -p "$STATE_DIR"

PREV_IMAGE_ID=""
if podman container exists mailox-web >/dev/null 2>&1; then
    PREV_IMAGE_ID="$(podman inspect --format '{{.Image}}' mailox-web 2>/dev/null || true)"
fi
if [[ -z "$PREV_IMAGE_ID" ]] && podman image exists "$CANONICAL_IMAGE" >/dev/null 2>&1; then
    PREV_IMAGE_ID="$(podman image inspect --format '{{.Id}}' "$CANONICAL_IMAGE" 2>/dev/null || true)"
fi

echo "Pulling target image: ${TARGET_IMAGE}"
podman pull "$TARGET_IMAGE"
NEW_IMAGE_ID="$(podman image inspect --format '{{.Id}}' "$TARGET_IMAGE")"

if [[ -n "$PREV_IMAGE_ID" ]]; then
    printf '%s\n' "$PREV_IMAGE_ID" > "$PREV_IMAGE_FILE"
    echo "Recorded previous image ID: ${PREV_IMAGE_ID}"
fi

if [[ "$TARGET_IMAGE" != "$CANONICAL_IMAGE" ]]; then
    echo "Tagging ${NEW_IMAGE_ID} as ${CANONICAL_IMAGE}"
    podman tag "$NEW_IMAGE_ID" "$CANONICAL_IMAGE"
fi

attempt_rollback() {
    if [[ -s "$PREV_IMAGE_FILE" ]]; then
        echo "Attempting automatic rollback..." >&2
        if ! "${SCRIPT_DIR}/rollback-web.sh"; then
            echo "ERROR: Automatic rollback also failed!" >&2
        fi
    else
        echo "WARNING: No previous image ID recorded; skipping rollback." >&2
    fi
}

echo "Reloading user systemd units and restarting mailox-web.service..."
systemctl --user daemon-reload
if ! systemctl --user restart mailox-web.service; then
    echo "ERROR: mailox-web.service restart failed for ${TARGET_IMAGE}." >&2
    attempt_rollback
    exit 1
fi

if ! "${SCRIPT_DIR}/verify-web.sh"; then
    echo "ERROR: Health verification failed for ${TARGET_IMAGE}." >&2
    attempt_rollback
    exit 1
fi

echo "Successfully deployed ${TARGET_IMAGE} (image ID: ${NEW_IMAGE_ID})."
