#!/usr/bin/env python3
"""Fetch, validate, and materialize Mailox secrets from OCI Vault into RAM.

Uses OCI Instance Principals authentication and oci.secrets.SecretsClient to
retrieve base64-encoded secrets defined in deploy/config/oci-secrets.json,
validates contents strictly, derives connection URLs, and atomically writes
target-scoped 0600 env files into a tmpfs/ramfs directory.
"""

from __future__ import annotations

import argparse
import base64
import binascii
import json
import os
import random
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple
from urllib.parse import quote, urlsplit

DEFAULT_BASE_ENV = Path("/opt/mailox/env/prod.env")
DEFAULT_VAULT_ENV = Path("/opt/mailox/env/oci-vault.env")
DEFAULT_MANIFEST = Path("/opt/mailox/config/oci-secrets.json")
DEFAULT_WRITE_DIR = Path("/run/mailox/secrets")

ALL_TARGETS: Tuple[str, ...] = (
    "postgres",
    "backend",
    "worker",
    "mail-worker",
    "migrate",
    "ai",
    "web",
)

PLACEHOLDER_SUBSTRINGS: Tuple[str, ...] = (
    "changeme",
    "change-me",
    "change_me",
    "dev-secret",
    "dev_secret",
    "placeholder",
    "replace-with",
    "replace_with",
    "replace-me",
    "replace_me",
    "your-secret",
    "your_secret",
    "dummy-secret",
    "todo-secret",
    "fixme",
)

ARGON2ID_PHC_RE = re.compile(
    r"^\$argon2id\$v=\d+\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]+={0,2}\$[A-Za-z0-9+/]+={0,2}$"
)

WEB_FORBIDDEN_KEY_RE = re.compile(
    r"(?:PASSWORD|PASSWD|_PASS$|SECRET|TOKEN|API_KEY|PRIVATE_KEY|CLIENT_SECRET|"
    r"AUTH_KEY|SIGNING_KEY|ENCRYPTION_KEY|DATABASE_URL|POSTGRES_URL|MONGODB_URL|"
    r"DSN|CREDENTIAL|PASSWORD_HASH)",
    re.IGNORECASE,
)


class SecretFetchError(RuntimeError):
    """Base error for OCI secret fetching and materialization."""


class SecretValidationError(SecretFetchError):
    """Raised when a secret payload fails decoding or validation."""


class RamDirectoryError(SecretFetchError):
    """Raised when the target output directory is not backed by tmpfs/ramfs."""


def parse_env_file(path: Path) -> Dict[str, str]:
    """Parse a KEY=VALUE env file without shell variable expansion."""
    env: Dict[str, str] = {}
    if not path.is_file():
        raise FileNotFoundError(f"Env file not found: {path}")

    for line_no, raw_line in enumerate(
        path.read_text(encoding="utf-8").splitlines(), start=1
    ):
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[len("export ") :].lstrip()
        if "=" not in line:
            raise SecretFetchError(
                f"Malformed line {line_no} in env file {path}: missing '='"
            )
        key, val = line.split("=", 1)
        key = key.strip()
        if not re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", key):
            raise SecretFetchError(
                f"Invalid variable name '{key}' at line {line_no} in {path}"
            )
        val = val.strip()
        if len(val) >= 2 and (
            (val[0] == '"' and val[-1] == '"')
            or (val[0] == "'" and val[-1] == "'")
        ):
            val = val[1:-1]
        env[key] = val
    return env


def load_manifest(path: Path) -> Dict[str, Any]:
    """Load oci-secrets.json manifest."""
    if not path.is_file():
        raise FileNotFoundError(f"Manifest file not found: {path}")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise SecretFetchError(f"Invalid manifest JSON in {path}: {exc}") from exc
    if not isinstance(data, dict):
        raise SecretFetchError(f"Manifest root in {path} must be a JSON object")
    return data


def _nearest_existing_path(path: Path) -> Path:
    current = path.resolve(strict=False)
    while not current.exists():
        parent = current.parent
        if parent == current:
            break
        current = parent
    return current


def _fstype_from_proc_mounts(
    target: Path, mounts_path: Path = Path("/proc/mounts")
) -> Optional[str]:
    if not mounts_path.is_file():
        return None
    resolved = str(target.resolve())
    best_mount = ""
    best_fstype: Optional[str] = None

    for line in mounts_path.read_text(encoding="utf-8").splitlines():
        parts = line.split()
        if len(parts) < 3:
            continue
        mount_point = parts[1].replace("\\040", " ")
        fstype = parts[2]
        if mount_point == "/":
            matches = True
        else:
            matches = resolved == mount_point or resolved.startswith(
                mount_point.rstrip("/") + "/"
            )
        if matches and len(mount_point) >= len(best_mount):
            best_mount = mount_point
            best_fstype = fstype
    return best_fstype


def _fstype_from_stat(target: Path) -> Optional[str]:
    try:
        proc = subprocess.run(
            ["stat", "-f", "-c", "%T", str(target)],
            check=True,
            capture_output=True,
            text=True,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    return proc.stdout.strip() or None


def is_ram_directory(
    write_dir: Path, mounts_path: Path = Path("/proc/mounts")
) -> Tuple[bool, str]:
    """Check whether write_dir (or its nearest existing ancestor) is tmpfs/ramfs."""
    existing = _nearest_existing_path(write_dir)
    fstype = _fstype_from_proc_mounts(existing, mounts_path=mounts_path)
    if fstype is None:
        fstype = _fstype_from_stat(existing)
    if fstype in ("tmpfs", "ramfs"):
        return True, fstype
    return False, fstype or "unknown"


def ensure_ram_directory(
    write_dir: Path,
    allow_non_ram: bool = False,
    mounts_path: Path = Path("/proc/mounts"),
) -> None:
    """Enforce that secrets are only written to a tmpfs/ramfs directory."""
    if allow_non_ram:
        return
    ok, fstype = is_ram_directory(write_dir, mounts_path=mounts_path)
    if not ok:
        raise RamDirectoryError(
            f"Refusing to write secrets to non-RAM directory '{write_dir}' "
            f"(detected filesystem: {fstype}; expected tmpfs or ramfs). "
            "Pass --allow-non-ram-for-test only in isolated tests."
        )


def evaluate_required(rule: str, env: Dict[str, str]) -> bool:
    """Evaluate a manifest 'required' condition against the merged env."""
    if rule == "always":
        return True
    if rule == "optional":
        return False
    if rule.startswith("when_nonempty:"):
        var_name = rule.split(":", 1)[1]
        return bool(env.get(var_name, "").strip())
    if rule.startswith("when:"):
        expr = rule.split(":", 1)[1]
        var_name, expected = expr.split("=", 1)
        actual = env.get(var_name, "").strip()
        return actual.lower() == expected.strip().lower()
    if rule.startswith("when_not:"):
        expr = rule.split(":", 1)[1]
        var_name, expected = expr.split("=", 1)
        actual = env.get(var_name, "").strip()
        return actual.lower() != expected.strip().lower()
    raise SecretFetchError(f"Unsupported required rule: '{rule}'")


def decode_and_validate_secret(
    b64_content: str, spec: Dict[str, Any]
) -> str:
    """Decode base64/UTF-8 secret payload and enforce content validators."""
    env_var = spec.get("env_var", spec.get("secret_name", "unknown"))
    if not isinstance(b64_content, str) or not b64_content.strip():
        raise SecretValidationError(
            f"Secret '{env_var}' returned empty base64 content"
        )

    try:
        raw_bytes = base64.b64decode(b64_content.strip(), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise SecretValidationError(
            f"Secret '{env_var}' failed strict base64 decoding: {exc}"
        ) from exc

    try:
        decoded = raw_bytes.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise SecretValidationError(
            f"Secret '{env_var}' is not valid UTF-8: {exc}"
        ) from exc

    if decoded.endswith("\r\n"):
        decoded = decoded[:-2]
    elif decoded.endswith("\n"):
        decoded = decoded[:-1]

    if not decoded:
        raise SecretValidationError(
            f"Secret '{env_var}' is empty after stripping trailing newline"
        )

    if "\n" in decoded or "\r" in decoded:
        raise SecretValidationError(
            f"Secret '{env_var}' contains embedded newline/carriage-return characters"
        )

    if spec.get("reject_placeholders", True):
        lowered = decoded.lower()
        for placeholder in PLACEHOLDER_SUBSTRINGS:
            if placeholder in lowered:
                raise SecretValidationError(
                    f"Secret '{env_var}' contains placeholder pattern '{placeholder}'"
                )

    min_length = spec.get("min_length")
    if min_length is not None and len(decoded) < int(min_length):
        raise SecretValidationError(
            f"Secret '{env_var}' length ({len(decoded)}) is below min_length ({min_length})"
        )

    validator = spec.get("validator")
    if validator == "argon2id":
        if any(ch.isspace() for ch in decoded):
            raise SecretValidationError(
                f"Secret '{env_var}' argon2id hash must not contain whitespace"
            )
        if not decoded.startswith("$argon2id$") or not ARGON2ID_PHC_RE.match(
            decoded
        ):
            raise SecretValidationError(
                f"Secret '{env_var}' is not a valid PHC $argon2id$ hash"
            )
    elif validator is not None:
        raise SecretValidationError(
            f"Unsupported validator '{validator}' for secret '{env_var}'"
        )

    return decoded


def create_oci_secrets_client() -> Any:
    """Create an OCI SecretsClient using Instance Principals authentication."""
    import oci  # Imported lazily so unit tests run without oci installed

    signer = oci.auth.signers.InstancePrincipalsSecurityTokenSigner()
    return oci.secrets.SecretsClient(config={}, signer=signer)


def _is_permanent_oci_error(exc: Exception) -> bool:
    status = getattr(exc, "status", None)
    if isinstance(status, int) and status in (400, 401, 403, 404):
        return True
    return False


def fetch_secret_bundle_with_retry(
    client: Any,
    secret_name: str,
    vault_id: str,
    *,
    version_number: Optional[int] = None,
    max_attempts: int = 4,
    base_delay: float = 0.5,
    max_delay: float = 8.0,
    sleep_fn: Callable[[float], None] = time.sleep,
    rng_fn: Callable[[float, float], float] = random.uniform,
) -> Any:
    """Fetch a secret bundle from OCI Vault with exponential backoff + jitter."""
    kwargs: Dict[str, Any] = {
        "secret_name": secret_name,
        "vault_id": vault_id,
    }
    if version_number is not None:
        kwargs["version_number"] = int(version_number)
    else:
        kwargs["stage"] = "CURRENT"

    last_exc: Optional[Exception] = None
    for attempt in range(1, max_attempts + 1):
        try:
            response = client.get_secret_bundle_by_name(**kwargs)
            return response.data
        except Exception as exc:  # noqa: BLE001 - wrapped & re-raised cleanly
            last_exc = exc
            if _is_permanent_oci_error(exc) or attempt >= max_attempts:
                break
            delay = min(max_delay, base_delay * (2 ** (attempt - 1)))
            jitter = rng_fn(0.0, delay * 0.5)
            sleep_fn(delay + jitter)

    raise SecretFetchError(
        f"Failed to fetch OCI secret '{secret_name}' after {max_attempts} "
        f"attempt(s): {last_exc}"
    ) from last_exc


def load_versions_file(path: Path) -> Dict[str, int]:
    """Load pinned secret versions JSON file."""
    if not path.is_file():
        raise FileNotFoundError(f"Versions file not found: {path}")
    raw = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        raise SecretFetchError(f"Versions file {path} must contain a JSON object")

    versions: Dict[str, int] = {}
    for secret_name, value in raw.items():
        if isinstance(value, dict):
            ver = value.get("version_number")
        else:
            ver = value
        if isinstance(ver, bool) or not isinstance(ver, int) or ver < 1:
            raise SecretFetchError(
                f"Invalid version number for '{secret_name}' in {path}: {value!r}"
            )
        versions[str(secret_name)] = ver
    return versions


def atomic_write_file(path: Path, content: str, mode: int = 0o600) -> None:
    """Atomically write a file with strict permissions (0600)."""
    path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    os.chmod(path.parent, 0o700)

    fd, tmp_name = tempfile.mkstemp(
        prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent)
    )
    tmp_path = Path(tmp_name)
    try:
        os.fchmod(fd, mode)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, path)
        os.chmod(path, mode)
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink()
        raise


def _merge_query_params(
    *raw_queries: str,
    scheme: str,
    auth_source: str,
) -> str:
    """Merge URL query parameter fragments without duplicating authSource."""
    parts: List[str] = [q.lstrip("?") for q in raw_queries if q and q.lstrip("?")]
    combined = "&".join(parts)
    if scheme.startswith("mongodb") and auth_source:
        existing_keys = {
            item.split("=", 1)[0]
            for item in combined.split("&")
            if item and "=" in item
        }
        if "authSource" not in existing_keys:
            parts.append(f"authSource={quote(auth_source, safe='')}")
            combined = "&".join(parts)
    return combined


def _resolve_derived_url_entries(
    manifest: Dict[str, Any],
    merged_env: Dict[str, str],
    resolved_secrets: Dict[str, str],
    selected_targets: Sequence[str],
) -> List[Tuple[str, str, List[str]]]:
    """Resolve active derived URL entries as (env_var, url, targets) tuples."""
    entries: List[Tuple[str, str, List[str]]] = []
    target_set = set(selected_targets)
    secret_specs_by_env = {
        spec["env_var"]: spec
        for spec in manifest.get("secrets", [])
        if isinstance(spec, dict) and "env_var" in spec
    }

    for entry in manifest.get("derived_urls", []):
        entry_targets = list(entry.get("targets", []))
        if not (target_set & set(entry_targets)):
            continue
        entry_required = entry.get("required")
        if entry_required is not None and not evaluate_required(
            entry_required, merged_env
        ):
            continue
        env_var = entry["env_var"]
        password_env = entry["password_env"]
        if password_env not in resolved_secrets:
            pw_spec = secret_specs_by_env.get(password_env)
            if pw_spec is not None and not evaluate_required(
                pw_spec["required"], merged_env
            ):
                continue
            raise SecretFetchError(
                f"Cannot derive '{env_var}': required secret '{password_env}' "
                "was not resolved"
            )

        scheme_env = entry.get("scheme_env", "")
        scheme = (
            (merged_env.get(scheme_env, "").strip() if scheme_env else "")
            or entry.get("scheme", "postgresql")
        )
        user = (
            merged_env.get(entry.get("user_env", "POSTGRES_USER"), "").strip()
            or entry.get("default_user", "mailox")
        )
        host_env = entry.get("host_env", "POSTGRES_HOST")
        host = (
            merged_env.get(host_env, "").strip()
            or entry.get("default_host", "mailox-postgres")
        )
        port = (
            merged_env.get(entry.get("port_env", "POSTGRES_PORT"), "").strip()
            or str(entry.get("default_port", "5432"))
        )
        db = (
            merged_env.get(entry.get("db_env", "POSTGRES_DB"), "").strip()
            or entry.get("default_db", "mailox")
        )
        auth_source_env = entry.get("auth_source_env", "")
        auth_source = (
            (merged_env.get(auth_source_env, "").strip() if auth_source_env else "")
            or entry.get("default_auth_source", "")
        )
        params_env = entry.get("params_env", "")
        extra_params = (
            (merged_env.get(params_env, "").strip() if params_env else "")
            or entry.get("default_params", "")
        )
        override_env = entry.get("override_env", "")
        override_val = merged_env.get(override_env, "").strip() if override_env else ""

        encoded_user = quote(user, safe="")
        encoded_password = quote(resolved_secrets[password_env], safe="")

        if override_val:
            if "://" in override_val:
                parts = urlsplit(override_val)
                if parts.password is not None:
                    raise SecretValidationError(
                        f"{override_env} must not contain an embedded password"
                    )
                eff_scheme = parts.scheme or scheme
                eff_host = parts.hostname or ""
                if not eff_host:
                    raise SecretValidationError(
                        f"{override_env} is missing a hostname"
                    )
                if parts.port is not None and eff_scheme != "mongodb+srv":
                    eff_host = f"{eff_host}:{parts.port}"
                eff_user = (
                    quote(parts.username, safe="")
                    if parts.username
                    else encoded_user
                )
                eff_path = (
                    parts.path if parts.path and parts.path != "/" else f"/{db}"
                )
                query_str = _merge_query_params(
                    parts.query,
                    extra_params,
                    scheme=eff_scheme,
                    auth_source=auth_source,
                )
                url = f"{eff_scheme}://{eff_user}:{encoded_password}@{eff_host}{eff_path}"
            else:
                eff_scheme = "mongodb+srv" if scheme.startswith("mongodb") else scheme
                query_str = _merge_query_params(
                    extra_params,
                    scheme=eff_scheme,
                    auth_source=auth_source,
                )
                url = f"{eff_scheme}://{encoded_user}:{encoded_password}@{override_val}/{db}"
        else:
            if not host:
                raise SecretValidationError(
                    f"Cannot derive '{env_var}': missing host ('{host_env}')"
                )
            host_part = (
                host
                if scheme == "mongodb+srv" or not port
                else f"{host}:{port}"
            )
            query_str = _merge_query_params(
                extra_params,
                scheme=scheme,
                auth_source=auth_source,
            )
            url = f"{scheme}://{encoded_user}:{encoded_password}@{host_part}/{db}"

        if query_str:
            url = f"{url}?{query_str}"
        entries.append((env_var, url, entry_targets))

    return entries


def build_derived_urls(
    manifest: Dict[str, Any],
    merged_env: Dict[str, str],
    resolved_secrets: Dict[str, str],
    selected_targets: Sequence[str],
) -> Dict[str, Tuple[str, List[str]]]:
    """Construct derived URLs (e.g. POSTGRES_URL, MONGODB_URL) with URL-encoded credentials."""
    results: Dict[str, Tuple[str, List[str]]] = {}
    for env_var, url, entry_targets in _resolve_derived_url_entries(
        manifest, merged_env, resolved_secrets, selected_targets
    ):
        results[env_var] = (url, entry_targets)
    return results


def build_web_env(
    manifest: Dict[str, Any], base_env: Dict[str, str]
) -> Dict[str, str]:
    """Extract strictly non-secret web keys allowed by manifest.web_allowed_keys."""
    secret_vars = {s["env_var"] for s in manifest.get("secrets", [])}
    secret_vars.update(d["env_var"] for d in manifest.get("derived_urls", []))

    web_allowed = manifest.get("web_allowed_keys", [])
    web_env: Dict[str, str] = {}
    for key in web_allowed:
        if key in secret_vars or WEB_FORBIDDEN_KEY_RE.search(key):
            raise SecretValidationError(
                f"Refusing to place secret-like key '{key}' into web env"
            )
        if key in base_env and base_env[key] != "":
            val = base_env[key]
            if "\n" in val or "\r" in val:
                raise SecretValidationError(
                    f"Web key '{key}' contains embedded newline/carriage-return"
                )
            web_env[key] = val
    return web_env


def render_env_file(values: Dict[str, str]) -> str:
    """Render KEY=VALUE lines in deterministic order."""
    if not values:
        return ""
    lines = [f"{key}={values[key]}" for key in sorted(values)]
    return "\n".join(lines) + "\n"


def materialize_secrets(
    *,
    manifest_path: Path,
    base_env_path: Path,
    vault_env_path: Path,
    write_dir: Path,
    target: str = "all",
    check_only: bool = False,
    versions_file: Optional[Path] = None,
    pin_versions_path: Optional[Path] = None,
    allow_non_ram_for_test: bool = False,
    client_factory: Callable[[], Any] = create_oci_secrets_client,
    mounts_path: Path = Path("/proc/mounts"),
    sleep_fn: Callable[[float], None] = time.sleep,
    rng_fn: Callable[[float, float], float] = random.uniform,
) -> Dict[str, Any]:
    """Fetch, validate, and optionally write target-scoped Mailox env files."""
    manifest = load_manifest(manifest_path)

    if not check_only:
        ensure_ram_directory(
            write_dir,
            allow_non_ram=allow_non_ram_for_test,
            mounts_path=mounts_path,
        )

    base_env = parse_env_file(base_env_path) if base_env_path.is_file() else {}
    if not base_env_path.is_file():
        raise FileNotFoundError(f"Base env file not found: {base_env_path}")

    vault_env = (
        parse_env_file(vault_env_path) if vault_env_path.is_file() else {}
    )

    merged_env: Dict[str, str] = {}
    merged_env.update(base_env)
    merged_env.update(vault_env)
    for key, val in os.environ.items():
        if key in merged_env or key.startswith("OCI_") or key in (
            "OWNER_EMAIL",
            "RESEND_ENABLED",
            "GOOGLE_OAUTH_ENABLED",
            "GITHUB_OAUTH_ENABLED",
            "MAILOX_AI_ENABLED",
            "GMAIL_SYNC_ENABLED",
            "NVIDIA_AI_ENABLED",
            "POSTGRES_CLOUD_ENABLED",
            "POSTGRES_USER",
            "POSTGRES_APP_USER",
            "POSTGRES_MIGRATE_USER",
            "POSTGRES_HOST",
            "POSTGRES_POOLER_HOST",
            "POSTGRES_DIRECT_HOST",
            "POSTGRES_PORT",
            "POSTGRES_DB",
            "POSTGRES_URL_PARAMS",
            "POSTGRES_URL_OVERRIDE",
            "MONGODB_USER",
            "MONGODB_HOST",
            "MONGODB_PORT",
            "MONGODB_DB",
            "MONGODB_SCHEME",
            "MONGODB_AUTH_SOURCE",
            "MONGODB_URL_PARAMS",
            "MONGODB_URL_OVERRIDE",
        ):
            merged_env[key] = val

    selected_targets: Tuple[str, ...] = (
        ALL_TARGETS if target == "all" else (target,)
    )
    selected_set = set(selected_targets)

    pinned_input = (
        load_versions_file(versions_file) if versions_file is not None else {}
    )

    active_secrets: List[Dict[str, Any]] = []
    for spec in manifest.get("secrets", []):
        spec_targets = set(spec.get("targets", []))
        if not (spec_targets & selected_set):
            continue
        if evaluate_required(spec["required"], merged_env):
            active_secrets.append(spec)

    resolved_secrets: Dict[str, str] = {}
    pinned_output: Dict[str, Dict[str, Any]] = {}

    if active_secrets:
        vault_ocid = merged_env.get("OCI_VAULT_OCID", "").strip()
        if not vault_ocid:
            if not vault_env_path.is_file():
                raise FileNotFoundError(
                    f"Vault env file not found: {vault_env_path}"
                )
            raise SecretFetchError(
                "OCI_VAULT_OCID is required to fetch secrets from OCI Vault"
            )

        client = client_factory()
        for spec in active_secrets:
            secret_name = spec["secret_name"]
            version_num = pinned_input.get(secret_name)
            bundle = fetch_secret_bundle_with_retry(
                client,
                secret_name,
                vault_ocid,
                version_number=version_num,
                sleep_fn=sleep_fn,
                rng_fn=rng_fn,
            )

            bundle_content = getattr(bundle, "secret_bundle_content", None)
            content_type = getattr(bundle_content, "content_type", "BASE64")
            if content_type and content_type != "BASE64":
                raise SecretValidationError(
                    f"Secret '{secret_name}' has unexpected content_type '{content_type}'"
                )
            raw_b64 = getattr(bundle_content, "content", None)
            resolved_secrets[spec["env_var"]] = decode_and_validate_secret(
                raw_b64, spec
            )

            pinned_output[secret_name] = {
                "env_var": spec["env_var"],
                "secret_id": getattr(bundle, "secret_id", None),
                "version_number": getattr(bundle, "version_number", None),
                "version_name": getattr(bundle, "version_name", None),
                "stages": list(getattr(bundle, "stages", []) or []),
            }

    derived_entries = _resolve_derived_url_entries(
        manifest, merged_env, resolved_secrets, selected_targets
    )
    web_env = build_web_env(manifest, base_env) if "web" in selected_set else {}

    per_target_values: Dict[str, Dict[str, str]] = {
        tgt: {} for tgt in selected_targets
    }
    for spec in active_secrets:
        env_var = spec["env_var"]
        val = resolved_secrets[env_var]
        for tgt in spec["targets"]:
            if tgt in per_target_values:
                per_target_values[tgt][env_var] = val

    for env_var, url, url_targets in derived_entries:
        for tgt in url_targets:
            if tgt in per_target_values:
                per_target_values[tgt][env_var] = url

    if "postgres" in per_target_values:
        per_target_values["postgres"].setdefault(
            "POSTGRES_USER",
            merged_env.get("POSTGRES_USER", "").strip() or "mailox",
        )
        per_target_values["postgres"].setdefault(
            "POSTGRES_DB",
            merged_env.get("POSTGRES_DB", "").strip() or "mailox",
        )

    if "web" in per_target_values:
        per_target_values["web"].update(web_env)

    written_files: List[Path] = []
    if not check_only:
        for tgt in selected_targets:
            out_path = write_dir / f"{tgt}.env"
            atomic_write_file(
                out_path, render_env_file(per_target_values[tgt]), mode=0o600
            )
            written_files.append(out_path)

        if pin_versions_path is not None:
            atomic_write_file(
                pin_versions_path,
                json.dumps(pinned_output, indent=2, sort_keys=True) + "\n",
                mode=0o600,
            )

    return {
        "targets": list(selected_targets),
        "fetched_secrets": [s["secret_name"] for s in active_secrets],
        "written_files": [str(p) for p in written_files],
        "pinned_versions": pinned_output,
        "check_only": check_only,
    }


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Fetch Mailox secrets from OCI Vault into scoped RAM env files."
    )
    parser.add_argument(
        "--base-env",
        type=Path,
        default=DEFAULT_BASE_ENV,
        help=f"Non-secret base env file (default: {DEFAULT_BASE_ENV})",
    )
    parser.add_argument(
        "--vault-env",
        type=Path,
        default=DEFAULT_VAULT_ENV,
        help=f"OCI vault configuration env file (default: {DEFAULT_VAULT_ENV})",
    )
    parser.add_argument(
        "--manifest",
        "--config",
        dest="manifest",
        type=Path,
        default=DEFAULT_MANIFEST,
        help=f"Path to oci-secrets.json manifest (default: {DEFAULT_MANIFEST})",
    )
    parser.add_argument(
        "--write-dir",
        type=Path,
        default=DEFAULT_WRITE_DIR,
        help=f"RAM directory to write scoped env files (default: {DEFAULT_WRITE_DIR})",
    )
    parser.add_argument(
        "--target",
        choices=("all",) + ALL_TARGETS,
        default="all",
        help="Target service env to materialize (default: all)",
    )
    parser.add_argument(
        "--check-only",
        action="store_true",
        help="Fetch and validate secrets without writing output files",
    )
    parser.add_argument(
        "--versions-file",
        type=Path,
        default=None,
        help="JSON file pinning secret_name -> version_number",
    )
    parser.add_argument(
        "--pin-versions",
        type=Path,
        default=None,
        help="Write resolved OCI secret versions metadata JSON (0600)",
    )
    parser.add_argument(
        "--allow-non-ram-for-test",
        action="store_true",
        help="Bypass tmpfs/ramfs check for isolated testing",
    )
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)

    try:
        summary = materialize_secrets(
            manifest_path=args.manifest,
            base_env_path=args.base_env,
            vault_env_path=args.vault_env,
            write_dir=args.write_dir,
            target=args.target,
            check_only=args.check_only,
            versions_file=args.versions_file,
            pin_versions_path=args.pin_versions,
            allow_non_ram_for_test=args.allow_non_ram_for_test,
        )
    except Exception as exc:  # noqa: BLE001
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    action = "Checked" if summary["check_only"] else "Materialized"
    print(
        f"OK: {action} {len(summary['fetched_secrets'])} secret(s) "
        f"for target(s): {', '.join(summary['targets'])}"
    )
    if summary["written_files"]:
        print(f"Written files: {', '.join(summary['written_files'])}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
