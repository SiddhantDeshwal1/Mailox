#!/usr/bin/env python3
"""Validate OCI secret names, resource names, and the Mailox OCI secrets manifest.

Enforces Alpha Infrastructure & Mailox naming rules:
- Lowercase ASCII letters, digits, and hyphens only (no underscores or spaces).
- No encoded secret version suffixes (-v1, -v2, -ver1, -version-1).
- Explicit rejection of generic *-database-password, *-db-password, and *-pass.
- Explicit database technology naming (postgres, mongodb, cassandra, qdrant,
  redis, elasticsearch) + password/api-key for database/datastore credentials.
- Strict Mailox scope for secrets and zero-secret enforcement on web_allowed_keys.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

VALID_IDENTIFIER_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
VERSION_SUFFIX_RE = re.compile(r"(?:^|-)(?:v|ver|version)-?[0-9]+(?:-|$)")
FORBIDDEN_GENERIC_SUFFIX_RE = re.compile(
    r"(?:^|-)(?:database-password|database-pass|db-password|db-pass|pass)$"
)

ALLOWED_DB_TECHS: Tuple[str, ...] = (
    "postgres",
    "mongodb",
    "cassandra",
    "qdrant",
    "redis",
    "elasticsearch",
)
ALLOWED_DB_CRED_RE = re.compile(
    r"(?:^|-)(?:"
    + "|".join(ALLOWED_DB_TECHS)
    + r")-(?:password|api-key)(?:-|$)"
)
DISALLOWED_OR_GENERIC_DB_HINT_RE = re.compile(
    r"(?:^|-)(?:db|database|sql|mysql|mariadb|sqlite|postgres|postgresql|mongo|mongodb|cassandra|qdrant|redis|elasticsearch)(?:-|$)"
)

ALLOWED_TARGETS = frozenset(
    {"postgres", "backend", "worker", "mail-worker", "migrate", "ai", "web"}
)
ALLOWED_VALIDATORS = frozenset({"argon2id"})
REQUIRED_WHEN_RE = re.compile(r"^when:[A-Za-z_][A-Za-z0-9_]*=[^=\s]+$")
REQUIRED_WHEN_NONEMPTY_RE = re.compile(
    r"^when_nonempty:[A-Za-z_][A-Za-z0-9_]*$"
)

WEB_FORBIDDEN_KEY_PATTERN = re.compile(
    r"(?:PASSWORD|PASSWD|_PASS$|SECRET|TOKEN|API_KEY|PRIVATE_KEY|CLIENT_SECRET|"
    r"AUTH_KEY|SIGNING_KEY|ENCRYPTION_KEY|DATABASE_URL|POSTGRES_URL|MONGODB_URL|"
    r"DSN|CREDENTIAL|PASSWORD_HASH)",
    re.IGNORECASE,
)


def default_manifest_path() -> Path:
    """Return the default path to deploy/config/oci-secrets.json."""
    repo_root = Path(__file__).resolve().parents[2]
    return repo_root / "deploy" / "config" / "oci-secrets.json"


def validate_base_identifier(label: str, value: str) -> List[str]:
    """Validate lowercase, hyphen-only naming without version suffixes."""
    errors: List[str] = []
    if not value:
        return [f"{label} must not be empty"]
    if any(ch.isupper() for ch in value):
        errors.append(f"{label} '{value}' must be lowercase only")
    if "_" in value:
        errors.append(f"{label} '{value}' must not contain underscores '_'")
    if any(ch.isspace() for ch in value):
        errors.append(f"{label} '{value}' must not contain whitespace")
    if not VALID_IDENTIFIER_RE.match(value):
        errors.append(
            f"{label} '{value}' must match lowercase hyphen-delimited format "
            "(^[a-z0-9]+(-[a-z0-9]+)*$)"
        )
    if VERSION_SUFFIX_RE.search(value):
        errors.append(
            f"{label} '{value}' must not encode secret/resource version numbers "
            "(-v1, -v2, -ver1, -version-1)"
        )
    if FORBIDDEN_GENERIC_SUFFIX_RE.search(value):
        errors.append(
            f"{label} '{value}' uses a forbidden generic suffix "
            "(*-database-password, *-db-password, *-pass)"
        )
    return errors


def _is_db_credential(
    secret_name: str,
    env_var: Optional[str] = None,
    targets: Optional[Sequence[str]] = None,
) -> bool:
    if DISALLOWED_OR_GENERIC_DB_HINT_RE.search(secret_name):
        return True
    if targets and "postgres" in targets:
        return True
    if env_var:
        upper = env_var.upper()
        for hint in (
            "POSTGRES",
            "DB_",
            "_DB",
            "DATABASE",
            "MONGO",
            "REDIS",
            "CASSANDRA",
            "QDRANT",
            "ELASTIC",
            "MYSQL",
            "SQLITE",
        ):
            if hint in upper:
                return True
    return False


def validate_secret_name(
    secret_name: str,
    *,
    server: Optional[str] = None,
    env_var: Optional[str] = None,
    targets: Optional[Sequence[str]] = None,
) -> List[str]:
    """Validate a single OCI secret name against Alpha/Mailox rules."""
    errors = validate_base_identifier("secret name", secret_name)
    segments = secret_name.split("-") if secret_name else []

    if "mailox" not in segments:
        errors.append(
            f"secret name '{secret_name}' must be scoped strictly to Mailox "
            "(contain 'mailox' segment)"
        )

    if server is not None:
        server_errors = validate_base_identifier("server prefix", server)
        errors.extend(server_errors)
        expected_prefix = f"{server}-mailox-"
        if not secret_name.startswith(expected_prefix):
            errors.append(
                f"secret name '{secret_name}' must start with '{expected_prefix}'"
            )

    if _is_db_credential(secret_name, env_var=env_var, targets=targets):
        if not ALLOWED_DB_CRED_RE.search(secret_name):
            errors.append(
                f"database/datastore secret '{secret_name}' must specify explicit "
                f"technology ({', '.join(ALLOWED_DB_TECHS)}) followed by "
                "'-password' or '-api-key'"
            )

    return errors


def validate_resource_name(resource_name: str) -> List[str]:
    """Validate an OCI resource name (vault, compartment, key, etc.)."""
    return validate_base_identifier("OCI resource name", resource_name)


def _validate_required_rule(rule: Any, env_var: str) -> List[str]:
    if not isinstance(rule, str) or not rule:
        return [f"secret '{env_var}' has invalid 'required' rule: {rule!r}"]
    if rule in ("always", "optional"):
        return []
    if REQUIRED_WHEN_RE.match(rule) or REQUIRED_WHEN_NONEMPTY_RE.match(rule):
        return []
    return [
        f"secret '{env_var}' has unsupported 'required' rule '{rule}' "
        "(expected 'always', 'optional', 'when:VAR=VALUE', or 'when_nonempty:VAR')"
    ]


def validate_manifest_data(
    manifest: Dict[str, Any],
    *,
    server: Optional[str] = None,
) -> List[str]:
    """Validate parsed deploy/config/oci-secrets.json manifest dictionary."""
    errors: List[str] = []

    if not isinstance(manifest, dict):
        return ["manifest root must be a JSON object"]

    default_scope = manifest.get("default_scope")
    if default_scope is not None:
        if not isinstance(default_scope, str):
            errors.append("manifest 'default_scope' must be a string")
        else:
            errors.extend(validate_base_identifier("default_scope", default_scope))
            if "mailox" not in default_scope.split("-"):
                errors.append(
                    f"default_scope '{default_scope}' must include 'mailox'"
                )

    secrets = manifest.get("secrets")
    if not isinstance(secrets, list) or not secrets:
        errors.append("manifest 'secrets' must be a non-empty list")
        secrets = []

    seen_env_vars: set = set()
    seen_secret_names: set = set()
    secret_env_vars: set = set()

    for idx, entry in enumerate(secrets):
        if not isinstance(entry, dict):
            errors.append(f"secrets[{idx}] must be an object")
            continue

        env_var = entry.get("env_var")
        secret_name = entry.get("secret_name")
        targets = entry.get("targets")
        required = entry.get("required")
        validator = entry.get("validator")
        min_length = entry.get("min_length")

        if not isinstance(env_var, str) or not re.match(
            r"^[A-Z][A-Z0-9_]*$", env_var
        ):
            errors.append(
                f"secrets[{idx}].env_var '{env_var!r}' must be UPPER_SNAKE_CASE"
            )
            env_label = f"secrets[{idx}]"
        else:
            env_label = env_var
            if env_var in seen_env_vars:
                errors.append(f"duplicate env_var '{env_var}' in secrets")
            seen_env_vars.add(env_var)
            secret_env_vars.add(env_var)

        if not isinstance(secret_name, str):
            errors.append(f"secret '{env_label}' missing string 'secret_name'")
        else:
            if secret_name in seen_secret_names:
                errors.append(
                    f"duplicate secret_name '{secret_name}' in secrets"
                )
            seen_secret_names.add(secret_name)
            errors.extend(
                validate_secret_name(
                    secret_name,
                    server=server,
                    env_var=env_var if isinstance(env_var, str) else None,
                    targets=targets if isinstance(targets, list) else None,
                )
            )

        errors.extend(_validate_required_rule(required, env_label))

        if not isinstance(targets, list) or not targets:
            errors.append(f"secret '{env_label}' must have a non-empty targets list")
        else:
            for target in targets:
                if target not in ALLOWED_TARGETS:
                    errors.append(
                        f"secret '{env_label}' has unknown target '{target}'"
                    )
                if target == "web":
                    errors.append(
                        f"secret '{env_label}' must never target 'web'"
                    )

        if validator is not None and validator not in ALLOWED_VALIDATORS:
            errors.append(
                f"secret '{env_label}' has unsupported validator '{validator}'"
            )

        if min_length is not None and (
            isinstance(min_length, bool)
            or not isinstance(min_length, int)
            or min_length < 1
        ):
            errors.append(
                f"secret '{env_label}' has invalid min_length {min_length!r}"
            )

    derived_urls = manifest.get("derived_urls", [])
    if not isinstance(derived_urls, list):
        errors.append("manifest 'derived_urls' must be a list when present")
        derived_urls = []

    for idx, entry in enumerate(derived_urls):
        if not isinstance(entry, dict):
            errors.append(f"derived_urls[{idx}] must be an object")
            continue
        env_var = entry.get("env_var")
        targets = entry.get("targets")
        if not isinstance(env_var, str) or not re.match(
            r"^[A-Z][A-Z0-9_]*$", env_var
        ):
            errors.append(
                f"derived_urls[{idx}].env_var '{env_var!r}' must be UPPER_SNAKE_CASE"
            )
        else:
            secret_env_vars.add(env_var)
        if not isinstance(targets, list) or not targets:
            errors.append(
                f"derived_urls[{idx}] must have a non-empty targets list"
            )
        else:
            for target in targets:
                if target not in ALLOWED_TARGETS:
                    errors.append(
                        f"derived_urls[{idx}] has unknown target '{target}'"
                    )
                if target == "web":
                    errors.append(
                        f"derived URL '{env_var}' must never target 'web'"
                    )

    web_allowed_keys = manifest.get("web_allowed_keys")
    if not isinstance(web_allowed_keys, list) or not web_allowed_keys:
        errors.append("manifest 'web_allowed_keys' must be a non-empty list")
    else:
        for key in web_allowed_keys:
            if not isinstance(key, str) or not re.match(
                r"^[A-Z][A-Z0-9_]*$", key
            ):
                errors.append(
                    f"web_allowed_keys entry '{key!r}' must be UPPER_SNAKE_CASE"
                )
                continue
            if key in secret_env_vars:
                errors.append(
                    f"web_allowed_keys must not include secret/derived var '{key}'"
                )
            if WEB_FORBIDDEN_KEY_PATTERN.search(key):
                errors.append(
                    f"web_allowed_keys entry '{key}' looks like a secret variable name"
                )

    return errors


def validate_manifest_file(
    manifest_path: Path,
    *,
    server: Optional[str] = None,
) -> List[str]:
    """Load and validate an oci-secrets.json manifest file."""
    if not manifest_path.is_file():
        return [f"manifest file not found: {manifest_path}"]
    try:
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        return [f"invalid JSON in manifest {manifest_path}: {exc}"]
    return validate_manifest_data(data, server=server)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=(
            "Validate OCI secret names, OCI resource names, and the Mailox "
            "oci-secrets.json manifest."
        )
    )
    parser.add_argument(
        "--manifest",
        "--config",
        dest="manifest",
        type=Path,
        default=None,
        help="Path to oci-secrets.json manifest (default: deploy/config/oci-secrets.json)",
    )
    parser.add_argument(
        "--name",
        action="append",
        default=[],
        help="Validate a specific OCI secret name (can be passed multiple times)",
    )
    parser.add_argument(
        "--server",
        default=None,
        help="Expected server prefix for secret names (e.g. alpha-home-01)",
    )
    parser.add_argument(
        "--resource",
        action="append",
        default=[],
        help="Validate an OCI resource name (vault, key, compartment)",
    )
    parser.add_argument(
        "--quiet",
        action="store_true",
        help="Suppress success output; only print errors",
    )
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)

    errors: List[str] = []

    if args.server is not None:
        errors.extend(validate_base_identifier("server", args.server))

    for secret_name in args.name:
        errors.extend(validate_secret_name(secret_name, server=args.server))

    for resource_name in args.resource:
        errors.extend(validate_resource_name(resource_name))

    should_check_manifest = args.manifest is not None or (
        not args.name and not args.resource
    )
    if should_check_manifest:
        manifest_path = args.manifest or default_manifest_path()
        errors.extend(validate_manifest_file(manifest_path, server=args.server))

    if errors:
        for err in errors:
            print(f"ERROR: {err}", file=sys.stderr)
        return 1

    if not args.quiet:
        print("OK: All secret/resource naming and manifest checks passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
