#!/usr/bin/env bash
set -euo pipefail

if [[ "$(id -u)" -eq 0 ]] && id -u mailox >/dev/null 2>&1; then
    fwd_env=()
    for var in LOCAL_URL PUBLIC_URL SKIP_PUBLIC RETRIES SLEEP_SECONDS; do
        if [[ -n "${!var+x}" ]]; then
            fwd_env+=("${var}=${!var}")
        fi
    done
    exec runuser -u mailox -- env ${fwd_env[@]+"${fwd_env[@]}"} "$0" "$@"
fi

UID_NUM="$(id -u)"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/${UID_NUM}}"
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=${XDG_RUNTIME_DIR}/bus}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CANONICAL_IMAGE="ghcr.io/siddhantdeshwal1/mailox-web:production"
STATE_DIR="${HOME}/.local/share/mailox"
PREV_IMAGE_FILE="${STATE_DIR}/previous-web-image-id"
TARGET_IMAGE_ID="${1:-}"

if [[ -z "$TARGET_IMAGE_ID" ]]; then
    if [[ ! -s "$PREV_IMAGE_FILE" ]]; then
        echo "ERROR: No previous image ID found in ${PREV_IMAGE_FILE}" >&2
        exit 1
    fi
    TARGET_IMAGE_ID="$(tr -d '[:space:]' < "$PREV_IMAGE_FILE")"
fi

if ! podman image exists "$TARGET_IMAGE_ID" >/dev/null 2>&1; then
    echo "ERROR: Image ID ${TARGET_IMAGE_ID} does not exist in local Podman storage." >&2
    exit 1
fi

echo "Rolling back ${CANONICAL_IMAGE} to image ID: ${TARGET_IMAGE_ID}"
podman tag "$TARGET_IMAGE_ID" "$CANONICAL_IMAGE"

systemctl --user daemon-reload
systemctl --user restart mailox-web.service

"${SCRIPT_DIR}/verify-web.sh"
echo "Rollback to ${TARGET_IMAGE_ID} succeeded."
