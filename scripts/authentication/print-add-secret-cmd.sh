#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
MANIFEST_PATH="${REPO_ROOT}/deploy/config/oci-secrets.json"
VAULT_NAME="alpha-home-01-mailox-vault"
SCOPE_OVERRIDE=""
UPDATE_FLAG=""
TARGET_FILTER="all"
REQUIRED_ONLY=0

usage() {
    cat <<'EOF'
Usage:
  print-add-secret-cmd.sh [options]

Options:
  --manifest <path>     Path to oci-secrets.json (default: deploy/config/oci-secrets.json)
  --vault-name <name>   OCI Vault display name (default: alpha-home-01-mailox-vault)
  --scope <scope>       Secret name scope prefix (default: manifest default_scope)
  --target <target>     Filter commands by target (all|postgres|backend|worker|migrate|ai)
  --required-only       Only print secrets with required == "always"
  --update              Include --update flag in printed commands
  -h, --help            Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --manifest)
            [[ $# -ge 2 ]] || { echo "ERROR: --manifest requires a path" >&2; exit 1; }
            MANIFEST_PATH="$2"
            shift 2
            ;;
        --vault-name)
            [[ $# -ge 2 ]] || { echo "ERROR: --vault-name requires a value" >&2; exit 1; }
            VAULT_NAME="$2"
            shift 2
            ;;
        --scope)
            [[ $# -ge 2 ]] || { echo "ERROR: --scope requires a value" >&2; exit 1; }
            SCOPE_OVERRIDE="$2"
            shift 2
            ;;
        --target)
            [[ $# -ge 2 ]] || { echo "ERROR: --target requires a value" >&2; exit 1; }
            TARGET_FILTER="$2"
            shift 2
            ;;
        --required-only)
            REQUIRED_ONLY=1
            shift
            ;;
        --update)
            UPDATE_FLAG=" --update"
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

if [[ ! -f "$MANIFEST_PATH" ]]; then
    echo "ERROR: Manifest not found: ${MANIFEST_PATH}" >&2
    exit 1
fi

python3 - "$MANIFEST_PATH" "$VAULT_NAME" "$SCOPE_OVERRIDE" "$TARGET_FILTER" "$REQUIRED_ONLY" "$UPDATE_FLAG" "${SCRIPT_DIR}/oci-secret-add" <<'PY'
import json
import sys
from pathlib import Path

manifest_path = Path(sys.argv[1])
vault_name = sys.argv[2]
scope_override = sys.argv[3]
target_filter = sys.argv[4]
required_only = sys.argv[5] == "1"
update_flag = sys.argv[6]
add_cmd = sys.argv[7]

data = json.loads(manifest_path.read_text(encoding="utf-8"))
default_scope = scope_override or data.get("default_scope", "alpha-home-01-mailox")

for entry in data.get("secrets", []):
    required = entry.get("required", "always")
    targets = entry.get("targets", [])
    if required_only and required != "always":
        continue
    if target_filter != "all" and target_filter not in targets:
        continue

    secret_name = entry["secret_name"]
    env_var = entry["env_var"]
    prefix = default_scope + "-"
    if secret_name.startswith(prefix):
        scope = default_scope
        suffix = secret_name[len(prefix):]
    else:
        parts = secret_name.split("-")
        scope = "-".join(parts[:3]) if len(parts) > 3 else default_scope
        suffix = secret_name[len(scope) + 1:] if secret_name.startswith(scope + "-") else secret_name

    gen_flag = ""
    if entry.get("validator") == "argon2id":
        gen_flag = " --generate argon2id"
    elif env_var == "JWT_SECRET":
        gen_flag = " --generate hex32"
    elif env_var == "POSTGRES_PASSWORD":
        gen_flag = " --generate password"

    print(f"# {env_var} | required: {required} | targets: {','.join(targets)}")
    print(f"{add_cmd} {vault_name} {scope} {suffix}{gen_flag}{update_flag}")
    print()
PY
