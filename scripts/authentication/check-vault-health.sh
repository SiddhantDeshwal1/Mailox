#!/usr/bin/env bash
set -euo pipefail
set +x

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
VALIDATE_SCRIPT="${SCRIPT_DIR}/validate-secret-names.py"
FETCH_SCRIPT="${SCRIPT_DIR}/fetch-oci-secrets.py"

MANIFEST_PATH="/opt/mailox/config/oci-secrets.json"
if [[ ! -f "$MANIFEST_PATH" && -f "${REPO_ROOT}/deploy/config/oci-secrets.json" ]]; then
    MANIFEST_PATH="${REPO_ROOT}/deploy/config/oci-secrets.json"
fi
BASE_ENV="/opt/mailox/env/prod.env"
VAULT_ENV="/opt/mailox/env/oci-vault.env"
WRITE_DIR="/run/mailox/secrets"
VERSIONS_FILE=""
TARGET="all"
SKIP_FETCH=0

usage() {
    cat <<'EOF'
Usage:
  check-vault-health.sh [options]

Options:
  --manifest <path>       Path to oci-secrets.json
  --base-env <path>       Path to base env file (default: /opt/mailox/env/prod.env)
  --vault-env <path>      Path to vault env file (default: /opt/mailox/env/oci-vault.env)
  --write-dir <dir>       Runtime RAM secret directory (default: /run/mailox/secrets)
  --versions-file <path>  Optional pinned secret versions JSON file
  --target <target>       Target filter (default: all)
  --skip-fetch            Skip live OCI fetch check (run local manifest/env/RAM checks only)
  -h, --help              Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --manifest)
            [[ $# -ge 2 ]] || { echo "ERROR: --manifest requires a path" >&2; exit 1; }
            MANIFEST_PATH="$2"
            shift 2
            ;;
        --base-env)
            [[ $# -ge 2 ]] || { echo "ERROR: --base-env requires a path" >&2; exit 1; }
            BASE_ENV="$2"
            shift 2
            ;;
        --vault-env)
            [[ $# -ge 2 ]] || { echo "ERROR: --vault-env requires a path" >&2; exit 1; }
            VAULT_ENV="$2"
            shift 2
            ;;
        --write-dir)
            [[ $# -ge 2 ]] || { echo "ERROR: --write-dir requires a directory" >&2; exit 1; }
            WRITE_DIR="$2"
            shift 2
            ;;
        --versions-file)
            [[ $# -ge 2 ]] || { echo "ERROR: --versions-file requires a path" >&2; exit 1; }
            VERSIONS_FILE="$2"
            shift 2
            ;;
        --target)
            [[ $# -ge 2 ]] || { echo "ERROR: --target requires a value" >&2; exit 1; }
            TARGET="$2"
            shift 2
            ;;
        --skip-fetch)
            SKIP_FETCH=1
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

for cmd in python3 stat; do
    if ! command -v "$cmd" >/dev/null 2>&1; then
        echo "ERROR: Required command '$cmd' not found" >&2
        exit 1
    fi
done

echo "[1/4] Validating secret names and manifest: ${MANIFEST_PATH}"
python3 "$VALIDATE_SCRIPT" --manifest "$MANIFEST_PATH"

echo "[2/4] Verifying RAM secret directory mount for: ${WRITE_DIR}"
python3 - "$WRITE_DIR" "$FETCH_SCRIPT" <<'PY'
import importlib.util
import sys
from pathlib import Path

write_dir = Path(sys.argv[1])
fetch_path = Path(sys.argv[2])
spec = importlib.util.spec_from_file_location("fetch_oci_secrets", fetch_path)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
ok, fstype = mod.is_ram_directory(write_dir)
if not ok:
    print(f"ERROR: '{write_dir}' is on '{fstype}', expected tmpfs or ramfs", file=sys.stderr)
    sys.exit(1)
print(f"OK: '{write_dir}' backed by {fstype}")
PY

echo "[3/4] Checking env file presence and permissions"
if [[ ! -f "$BASE_ENV" ]]; then
    echo "ERROR: Base env file missing: ${BASE_ENV}" >&2
    exit 1
fi
if [[ ! -f "$VAULT_ENV" && -z "${OCI_VAULT_OCID:-}" ]]; then
    echo "ERROR: Vault env file missing (${VAULT_ENV}) and OCI_VAULT_OCID is not set" >&2
    exit 1
fi
if [[ -f "$VAULT_ENV" ]]; then
    perms="$(stat -c '%a' "$VAULT_ENV")"
    if [[ "$perms" != "600" && "$perms" != "400" && "$perms" != "640" ]]; then
        echo "WARNING: Vault env '${VAULT_ENV}' has permissions ${perms} (recommended: 600)" >&2
    fi
fi

if [[ "$SKIP_FETCH" -eq 1 ]]; then
    echo "[4/4] Skipping live OCI Vault fetch check (--skip-fetch)"
    echo "OK: Local vault health checks passed."
    exit 0
fi

echo "[4/4] Running OCI Vault fetch check (--check-only)"
fetch_args=(
    --manifest "$MANIFEST_PATH"
    --base-env "$BASE_ENV"
    --vault-env "$VAULT_ENV"
    --write-dir "$WRITE_DIR"
    --target "$TARGET"
    --check-only
)
if [[ -n "$VERSIONS_FILE" ]]; then
    fetch_args+=(--versions-file "$VERSIONS_FILE")
fi

python3 "$FETCH_SCRIPT" "${fetch_args[@]}"
echo "OK: OCI Vault health check passed."
