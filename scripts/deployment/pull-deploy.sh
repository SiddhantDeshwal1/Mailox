#!/usr/bin/env bash
set -euo pipefail

export PATH="/usr/local/bin:/usr/bin:/bin${PATH:+:$PATH}"

if [[ "$(id -u)" -eq 0 ]] && id -u mailox >/dev/null 2>&1; then
    cd /home/mailox
    exec runuser -u mailox -- "$0" "$@"
fi

UID_NUM="$(id -u)"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/${UID_NUM}}"
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=${XDG_RUNTIME_DIR}/bus}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MAILOX_BIN_DIR="${MAILOX_BIN_DIR:-/opt/mailox/bin}"
MAILOX_ENV_DIR="${MAILOX_ENV_DIR:-/opt/mailox/env}"
MAILOX_RELEASES_DIR="${MAILOX_RELEASES_DIR:-/opt/mailox/releases}"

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
LOCK_FILE="${MAILOX_LOCK_FILE:-${RAM_BASE}/mailox-deploy.lock}"

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
    echo "[pull-deploy] Another deployment/pull is already running; skipping."
    exit 0
fi

# Prevent podman helper processes from inheriting the deploy lock fd.
podman() {
    command podman "$@" 9>&-
}

RAM_DIR="$(mktemp -d "${RAM_BASE}/mailox-pull.XXXXXX")"
chmod 0700 "$RAM_DIR"

cleanup() {
    if [[ -d "$RAM_DIR" ]]; then
        if command -v shred >/dev/null 2>&1; then
            find "$RAM_DIR" -type f -exec shred -u {} + 2>/dev/null || true
        fi
        rm -rf "$RAM_DIR"
    fi
}
trap cleanup EXIT

OCI_VAULT_ENV="${MAILOX_ENV_DIR}/oci-vault.env"
if [[ -f "$OCI_VAULT_ENV" ]]; then
    set -a
    # shellcheck disable=SC1090
    source "$OCI_VAULT_ENV"
    set +a
fi

VERSIONS_FILE="${RAM_DIR}/versions.json"
if [[ "${OCI_VAULT_ENABLED:-false}" == "true" ]]; then
    if [[ ! -x "${MAILOX_BIN_DIR}/fetch-oci-secrets.py" ]]; then
        echo "ERROR: Missing ${MAILOX_BIN_DIR}/fetch-oci-secrets.py while OCI_VAULT_ENABLED=true." >&2
        exit 1
    fi
    echo "[pull-deploy] Validating OCI Vault secrets and capturing secret versions..."
    if ! python3 - "${MAILOX_BIN_DIR}/fetch-oci-secrets.py" "$VERSIONS_FILE" "$RAM_DIR" <<'PY'
import importlib.util
import json
import os
import sys
from pathlib import Path

fetch_path = Path(sys.argv[1])
versions_out = Path(sys.argv[2])
write_dir = Path(sys.argv[3])

spec = importlib.util.spec_from_file_location("fetch_oci_secrets", fetch_path)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

summary = mod.materialize_secrets(
    manifest_path=Path(os.environ.get("OCI_SECRETS_MANIFEST", str(mod.DEFAULT_MANIFEST))),
    base_env_path=Path(os.environ.get("MAILOX_BASE_ENV", str(mod.DEFAULT_BASE_ENV))),
    vault_env_path=Path(os.environ.get("MAILOX_VAULT_ENV", str(mod.DEFAULT_VAULT_ENV))),
    write_dir=write_dir,
    target="all",
    check_only=True,
)
mod.atomic_write_file(
    versions_out,
    json.dumps(summary["pinned_versions"], indent=2, sort_keys=True) + "\n",
    mode=0o600,
)
print(f"OK: Checked {len(summary['fetched_secrets'])} secret(s) against OCI Vault")
PY
    then
        echo "ERROR: OCI Vault check failed; exiting safely without modifying running services." >&2
        exit 1
    fi
    if [[ ! -s "$VERSIONS_FILE" ]]; then
        echo "ERROR: OCI Vault check did not produce versions file ${VERSIONS_FILE}; exiting safely." >&2
        exit 1
    fi
fi

WEB_REPO="ghcr.io/siddhantdeshwal1/mailox-web"
BACKEND_REPO="ghcr.io/siddhantdeshwal1/mailox-backend"
MIGRATE_REPO="ghcr.io/siddhantdeshwal1/mailox-db-migrate"

WEB_TAG="${WEB_REPO}:production"
BACKEND_TAG="${BACKEND_REPO}:production"
MIGRATE_TAG="${MIGRATE_REPO}:production"

echo "[pull-deploy] Pulling :production images..."
podman pull --quiet "$WEB_TAG" >/dev/null
podman pull --quiet "$BACKEND_TAG" >/dev/null
podman pull --quiet "$MIGRATE_TAG" >/dev/null

get_revision_label() {
    local image_ref="$1"
    podman image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$image_ref" 2>/dev/null | tr -d '[:space:]'
}

resolve_repo_digest() {
    local repo="$1"
    local image_ref="$2"
    local repo_digests_json=""
    local matched=""

    repo_digests_json="$(podman image inspect --format '{{json .RepoDigests}}' "$image_ref" 2>/dev/null || echo '[]')"
    matched="$(python3 -c '
import json, sys
repo = sys.argv[1] + "@sha256:"
digests = json.loads(sys.argv[2] or "[]")
for d in digests:
    if isinstance(d, str) and d.startswith(repo):
        print(d)
        break
' "$repo" "$repo_digests_json")"

    if [[ -n "$matched" ]]; then
        printf '%s\n' "$matched"
        return 0
    fi

    local digest=""
    digest="$(podman image inspect --format '{{.Digest}}' "$image_ref" 2>/dev/null | tr -d '[:space:]')"
    if [[ "$digest" == sha256:* ]]; then
        printf '%s@%s\n' "$repo" "$digest"
        return 0
    fi

    echo "ERROR: Could not resolve @sha256 digest for ${image_ref}" >&2
    return 1
}

REV_WEB="$(get_revision_label "$WEB_TAG")"
REV_BACKEND="$(get_revision_label "$BACKEND_TAG")"
REV_MIGRATE="$(get_revision_label "$MIGRATE_TAG")"

if [[ -z "$REV_WEB" || -z "$REV_BACKEND" || -z "$REV_MIGRATE" ]]; then
    echo "[pull-deploy] Missing org.opencontainers.image.revision label on one or more :production images; skipping deploy." >&2
    exit 0
fi

if [[ "$REV_WEB" != "$REV_BACKEND" || "$REV_WEB" != "$REV_MIGRATE" ]]; then
    echo "[pull-deploy] Image revisions do not match yet (web=${REV_WEB}, backend=${REV_BACKEND}, migrate=${REV_MIGRATE}); skipping deploy until aligned."
    exit 0
fi

WEB_IMAGE_DIGEST="$(resolve_repo_digest "$WEB_REPO" "$WEB_TAG")"
BACKEND_IMAGE_DIGEST="$(resolve_repo_digest "$BACKEND_REPO" "$BACKEND_TAG")"
MIGRATE_IMAGE_DIGEST="$(resolve_repo_digest "$MIGRATE_REPO" "$MIGRATE_TAG")"

CURRENT_ENV_FILE="${MAILOX_RELEASES_DIR}/current.env"
CURRENT_SECRETS_FILE="${MAILOX_RELEASES_DIR}/current-secrets.json"

needs_deploy=0
reason=""

if [[ ! -f "$CURRENT_ENV_FILE" ]]; then
    needs_deploy=1
    reason="no previous current.env found"
else
    CURR_WEB=""
    CURR_BACKEND=""
    CURR_MIGRATE=""
    while IFS='=' read -r k v; do
        case "$k" in
            WEB_IMAGE_DIGEST) CURR_WEB="$v" ;;
            BACKEND_IMAGE_DIGEST) CURR_BACKEND="$v" ;;
            MIGRATE_IMAGE_DIGEST) CURR_MIGRATE="$v" ;;
        esac
    done < "$CURRENT_ENV_FILE"

    if [[ "$WEB_IMAGE_DIGEST" != "$CURR_WEB" || "$BACKEND_IMAGE_DIGEST" != "$CURR_BACKEND" || "$MIGRATE_IMAGE_DIGEST" != "$CURR_MIGRATE" ]]; then
        needs_deploy=1
        reason="container image digest changed (revision ${REV_WEB})"
    fi
fi

if [[ "$needs_deploy" -eq 0 && "${OCI_VAULT_ENABLED:-false}" == "true" ]]; then
    if [[ ! -f "$CURRENT_SECRETS_FILE" ]]; then
        needs_deploy=1
        reason="no previous current-secrets.json found"
    elif ! python3 -c '
import json, sys
with open(sys.argv[1], encoding="utf-8") as f1, open(sys.argv[2], encoding="utf-8") as f2:
    sys.exit(0 if json.load(f1) == json.load(f2) else 1)
' "$VERSIONS_FILE" "$CURRENT_SECRETS_FILE"; then
        needs_deploy=1
        reason="OCI Vault secret versions changed"
    fi
fi

if [[ "$needs_deploy" -eq 0 ]]; then
    echo "[pull-deploy] Up to date (revision ${REV_WEB}); no deploy needed."
    exit 0
fi

echo "[pull-deploy] Triggering deploy.sh (${reason})..."
export MAILOX_DEPLOY_LOCKED=1
export RELEASE_REVISION="$REV_WEB"
export WEB_IMAGE_DIGEST
export BACKEND_IMAGE_DIGEST
export MIGRATE_IMAGE_DIGEST
if [[ "${OCI_VAULT_ENABLED:-false}" == "true" ]]; then
    export OCI_PIN_VERSIONS_FILE="$VERSIONS_FILE"
fi

exec "${SCRIPT_DIR}/deploy.sh"
