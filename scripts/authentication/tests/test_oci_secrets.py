#!/usr/bin/env python3
"""Unit tests for validate-secret-names.py, fetch-oci-secrets.py, and auth tooling."""

from __future__ import annotations

import base64
import copy
import importlib.util
import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, List, Optional

REPO_ROOT = Path(__file__).resolve().parents[3]
AUTH_DIR = REPO_ROOT / "scripts" / "authentication"
MANIFEST_PATH = REPO_ROOT / "deploy" / "config" / "oci-secrets.json"


def _load_module(name: str, file_path: Path) -> Any:
    spec = importlib.util.spec_from_file_location(name, file_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Failed to load module spec from {file_path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


validate_mod = _load_module(
    "validate_secret_names", AUTH_DIR / "validate-secret-names.py"
)
fetch_mod = _load_module(
    "fetch_oci_secrets", AUTH_DIR / "fetch-oci-secrets.py"
)


def _make_bundle(
    secret_value: Optional[str],
    *,
    raw_b64: Optional[str] = None,
    content_type: str = "BASE64",
    secret_id: str = "ocid1.vaultsecret.oc1..example",
    version_number: int = 1,
    version_name: str = "v1",
    stages: Optional[List[str]] = None,
) -> SimpleNamespace:
    if raw_b64 is not None:
        b64_content = raw_b64
    elif secret_value is not None:
        b64_content = base64.b64encode(secret_value.encode("utf-8")).decode(
            "ascii"
        )
    else:
        b64_content = ""
    return SimpleNamespace(
        secret_id=secret_id,
        version_number=version_number,
        version_name=version_name,
        stages=stages if stages is not None else ["CURRENT"],
        secret_bundle_content=SimpleNamespace(
            content_type=content_type,
            content=b64_content,
        ),
    )


class FakeSecretsClient:
    """In-memory mock of oci.secrets.SecretsClient."""

    def __init__(
        self,
        bundles: Dict[str, Any],
        failures_before_success: Optional[Dict[str, List[Exception]]] = None,
    ) -> None:
        self.bundles = bundles
        self.failures_before_success = failures_before_success or {}
        self.calls: List[Dict[str, Any]] = []

    def get_secret_bundle_by_name(self, **kwargs: Any) -> SimpleNamespace:
        allowed_kwargs = {
            "secret_name",
            "vault_id",
            "allow_control_chars",
            "enable_strict_url_encoding",
            "retry_strategy",
            "opc_request_id",
            "version_number",
            "secret_version_name",
            "stage",
        }
        unknown = sorted(set(kwargs.keys()) - allowed_kwargs)
        if unknown:
            raise ValueError(f"get_secret_bundle_by_name got unknown kwargs: {unknown}")
        self.calls.append(dict(kwargs))
        name = kwargs["secret_name"]
        pending_failures = self.failures_before_success.get(name, [])
        if pending_failures:
            raise pending_failures.pop(0)
        if name not in self.bundles:
            raise RuntimeError(f"Secret not found in mock vault: {name}")
        bundle = self.bundles[name]
        return SimpleNamespace(data=bundle)


class ValidateSecretNamesTests(unittest.TestCase):
    def test_repo_manifest_is_valid(self) -> None:
        errors = validate_mod.validate_manifest_file(
            MANIFEST_PATH, server="alpha-home-01"
        )
        self.assertEqual(errors, [])
        self.assertEqual(
            validate_mod.main(["--manifest", str(MANIFEST_PATH), "--quiet"]), 0
        )
        self.assertEqual(
            validate_mod.main(["--config", str(MANIFEST_PATH), "--quiet"]), 0
        )

    def test_valid_secret_names_and_resources(self) -> None:
        for name in (
            "alpha-home-01-mailox-postgres-password",
            "alpha-home-01-mailox-jwt-secret",
            "alpha-home-01-mailox-redis-api-key",
            "alpha-home-01-mailox-mongodb-password",
            "alpha-home-01-mailox-oauth-encryption-key",
            "alpha-home-01-mailox-nvidia-api-key",
            "alpha-home-01-mailox-qdrant-api-key",
        ):
            self.assertEqual(
                validate_mod.validate_secret_name(name, server="alpha-home-01"),
                [],
                msg=f"Expected valid secret name: {name}",
            )

        self.assertEqual(
            validate_mod.validate_resource_name("alpha-home-01-mailox-vault"),
            [],
        )

    def test_rejects_uppercase_underscores_spaces_and_versions(self) -> None:
        bad_names = [
            "Alpha-home-01-mailox-jwt-secret",
            "alpha_home_01_mailox_jwt_secret",
            "alpha-home-01-mailox jwt secret",
            "alpha-home-01-mailox-jwt-secret-v1",
            "alpha-home-01-mailox-jwt-secret-v2",
            "alpha-home-01-mailox-jwt-secret-version-1",
            "-alpha-home-01-mailox-jwt-secret",
            "alpha-home-01-mailox--jwt-secret",
        ]
        for bad in bad_names:
            errs = validate_mod.validate_secret_name(bad)
            self.assertTrue(errs, msg=f"Expected rejection for '{bad}'")

    def test_rejects_generic_database_password_and_pass(self) -> None:
        for bad in (
            "alpha-home-01-mailox-database-password",
            "alpha-home-01-mailox-db-password",
            "alpha-home-01-mailox-postgres-pass",
            "alpha-home-01-mailox-jwt-pass",
            "alpha-home-01-mailox-mysql-password",
        ):
            errs = validate_mod.validate_secret_name(bad)
            self.assertTrue(errs, msg=f"Expected rejection for '{bad}'")

    def test_rejects_non_mailox_scope_and_server_mismatch(self) -> None:
        errs_scope = validate_mod.validate_secret_name(
            "alpha-home-01-otherapp-jwt-secret"
        )
        self.assertTrue(errs_scope)

        errs_server = validate_mod.validate_secret_name(
            "alpha-home-02-mailox-jwt-secret", server="alpha-home-01"
        )
        self.assertTrue(errs_server)

    def test_rejects_secret_names_in_web_allowed_keys(self) -> None:
        base_manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
        for bad_key in (
            "JWT_SECRET",
            "POSTGRES_URL",
            "MONGODB_URL",
            "GMAIL_OAUTH_ENCRYPTION_KEY",
            "CUSTOM_API_KEY",
            "DB_PASSWORD",
        ):
            mutated = copy.deepcopy(base_manifest)
            mutated["web_allowed_keys"].append(bad_key)
            errs = validate_mod.validate_manifest_data(mutated)
            self.assertTrue(
                errs, msg=f"Expected web_allowed_keys to reject '{bad_key}'"
            )

    def test_rejects_web_target_on_secrets_or_derived_urls(self) -> None:
        base_manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
        mutated = copy.deepcopy(base_manifest)
        mutated["secrets"][0]["targets"].append("web")
        self.assertTrue(validate_mod.validate_manifest_data(mutated))

        mutated2 = copy.deepcopy(base_manifest)
        mutated2["derived_urls"][0]["targets"].append("web")
        self.assertTrue(validate_mod.validate_manifest_data(mutated2))

        mutated3 = copy.deepcopy(base_manifest)
        mutated3["derived_urls"][1]["targets"].append("web")
        self.assertTrue(validate_mod.validate_manifest_data(mutated3))


class FetchOciSecretsTests(unittest.TestCase):
    VALID_ARGON2ID = (
        "$argon2id$v=19$m=65536,t=3,p=4$"
        "c29tZXNhbHQxMjM0NTY3OA$abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG"
    )
    VALID_JWT = "0123456789abcdef0123456789abcdef0123456789abcdef"
    VALID_PG_PASS = "p@ss:w/rd#1?%2&special!99"

    def _write_env_files(
        self,
        tmp_dir: Path,
        base_lines: List[str],
        vault_lines: Optional[List[str]] = None,
    ) -> tuple:
        base_env = tmp_dir / "prod.env"
        base_env.write_text("\n".join(base_lines) + "\n", encoding="utf-8")
        vault_env = tmp_dir / "oci-vault.env"
        if vault_lines is None:
            vault_lines = ["OCI_VAULT_OCID=ocid1.vault.oc1..testvault"]
        vault_env.write_text("\n".join(vault_lines) + "\n", encoding="utf-8")
        return base_env, vault_env

    def test_materialize_all_targets_and_derived_url_encoding(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            write_dir = root / "secrets"
            pin_path = root / "pinned.json"
            base_env, vault_env = self._write_env_files(
                root,
                [
                    "PORT=3000",
                    "HOSTNAME=127.0.0.1",
                    "NODE_ENV=production",
                    "PUBLIC_WEB_URL=https://mailox.me",
                    "BACKEND_INTERNAL_URL=http://mailox-backend:8080",
                    "DOMAIN=mailox.me",
                    "WEB_HOST_PORT=3002",
                    "POSTGRES_USER=mailox_user",
                    "POSTGRES_DB=mailox_prod",
                    "OWNER_EMAIL=owner@mailox.me",
                    "RESEND_ENABLED=true",
                    "GOOGLE_OAUTH_ENABLED=false",
                    "GITHUB_OAUTH_ENABLED=false",
                    "MAILOX_AI_ENABLED=true",
                ],
            )
            fake_client = FakeSecretsClient(
                {
                    "alpha-home-01-mailox-postgres-password": _make_bundle(
                        self.VALID_PG_PASS + "\n", version_number=4
                    ),
                    "alpha-home-01-mailox-jwt-secret": _make_bundle(
                        self.VALID_JWT + "\r\n", version_number=2
                    ),
                    "alpha-home-01-mailox-owner-password-hash": _make_bundle(
                        self.VALID_ARGON2ID, version_number=1
                    ),
                    "alpha-home-01-mailox-resend-api-key": _make_bundle(
                        "re_live_1234567890", version_number=3
                    ),
                    "alpha-home-01-mailox-hf-token": _make_bundle(
                        "hf_valid_token_987654", version_number=5
                    ),
                }
            )

            summary = fetch_mod.materialize_secrets(
                manifest_path=MANIFEST_PATH,
                base_env_path=base_env,
                vault_env_path=vault_env,
                write_dir=write_dir,
                target="all",
                pin_versions_path=pin_path,
                allow_non_ram_for_test=True,
                client_factory=lambda: fake_client,
            )

            self.assertEqual(
                set(summary["fetched_secrets"]),
                {
                    "alpha-home-01-mailox-postgres-password",
                    "alpha-home-01-mailox-jwt-secret",
                    "alpha-home-01-mailox-owner-password-hash",
                    "alpha-home-01-mailox-resend-api-key",
                    "alpha-home-01-mailox-hf-token",
                },
            )

            # Permissions must be 0600 on all written env files and pin file
            for fname in (
                "postgres.env",
                "backend.env",
                "worker.env",
                "mail-worker.env",
                "migrate.env",
                "ai.env",
                "web.env",
            ):
                fpath = write_dir / fname
                self.assertTrue(fpath.is_file(), msg=f"Missing {fname}")
                self.assertEqual(stat.S_IMODE(fpath.stat().st_mode), 0o600)
            self.assertEqual(stat.S_IMODE(pin_path.stat().st_mode), 0o600)

            # Verify URL-encoded POSTGRES_URL in backend.env and migrate.env
            expected_url = (
                "postgresql://mailox_user:"
                "p%40ss%3Aw%2Frd%231%3F%252%26special%2199"
                "@mailox-postgres:5432/mailox_prod"
            )
            backend_env = fetch_mod.parse_env_file(write_dir / "backend.env")
            self.assertEqual(backend_env["POSTGRES_URL"], expected_url)
            self.assertEqual(backend_env["JWT_SECRET"], self.VALID_JWT)
            self.assertEqual(backend_env["RESEND_API_KEY"], "re_live_1234567890")
            self.assertNotIn("OWNER_PASSWORD_HASH", backend_env)
            self.assertNotIn("HF_TOKEN", backend_env)

            migrate_env = fetch_mod.parse_env_file(write_dir / "migrate.env")
            self.assertEqual(
                migrate_env["OWNER_PASSWORD_HASH"], self.VALID_ARGON2ID
            )
            self.assertEqual(migrate_env["POSTGRES_URL"], expected_url)

            ai_env = fetch_mod.parse_env_file(write_dir / "ai.env")
            self.assertEqual(ai_env, {"HF_TOKEN": "hf_valid_token_987654"})

            postgres_env = fetch_mod.parse_env_file(write_dir / "postgres.env")
            self.assertEqual(postgres_env["POSTGRES_USER"], "mailox_user")
            self.assertEqual(postgres_env["POSTGRES_DB"], "mailox_prod")
            self.assertEqual(
                postgres_env["POSTGRES_PASSWORD"],
                "p@ss:w/rd#1?%2&special!99",
            )

            # web.env must contain zero secrets
            web_env = fetch_mod.parse_env_file(write_dir / "web.env")
            self.assertEqual(
                set(web_env.keys()),
                {
                    "PORT",
                    "HOSTNAME",
                    "NODE_ENV",
                    "PUBLIC_WEB_URL",
                    "BACKEND_INTERNAL_URL",
                    "DOMAIN",
                    "WEB_HOST_PORT",
                },
            )
            self.assertNotIn("JWT_SECRET", web_env)
            self.assertNotIn("POSTGRES_URL", web_env)
            self.assertNotIn("POSTGRES_PASSWORD", web_env)
            self.assertNotIn("MONGODB_URL", web_env)
            self.assertNotIn("MONGODB_PASSWORD", web_env)
            self.assertNotIn("GMAIL_OAUTH_ENCRYPTION_KEY", web_env)
            self.assertNotIn("NVIDIA_API_KEY", web_env)

            # Conditional Gmail/NVIDIA secrets skipped cleanly when flags are false
            self.assertNotIn("MONGODB_URL", backend_env)
            self.assertNotIn("GMAIL_OAUTH_ENCRYPTION_KEY", backend_env)
            self.assertNotIn("NVIDIA_API_KEY", backend_env)
            self.assertNotIn("MONGODB_URL", migrate_env)
            mail_worker_env = fetch_mod.parse_env_file(
                write_dir / "mail-worker.env"
            )
            self.assertEqual(mail_worker_env, {})

            pinned = json.loads(pin_path.read_text(encoding="utf-8"))
            self.assertEqual(
                pinned["alpha-home-01-mailox-jwt-secret"]["version_number"], 2
            )

    def test_versions_file_pins_requested_version_number(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            base_env, vault_env = self._write_env_files(root, ["PORT=3000"])
            versions_file = root / "versions.json"
            versions_file.write_text(
                json.dumps(
                    {
                        "alpha-home-01-mailox-postgres-password": {"version_number": 7},
                        "alpha-home-01-mailox-jwt-secret": 9,
                    }
                ),
                encoding="utf-8",
            )
            fake_client = FakeSecretsClient(
                {
                    "alpha-home-01-mailox-postgres-password": _make_bundle(
                        self.VALID_PG_PASS, version_number=7
                    ),
                    "alpha-home-01-mailox-jwt-secret": _make_bundle(
                        self.VALID_JWT, version_number=9
                    ),
                }
            )
            fetch_mod.materialize_secrets(
                manifest_path=MANIFEST_PATH,
                base_env_path=base_env,
                vault_env_path=vault_env,
                write_dir=root / "out",
                target="backend",
                versions_file=versions_file,
                allow_non_ram_for_test=True,
                client_factory=lambda: fake_client,
            )
            by_name = {c["secret_name"]: c for c in fake_client.calls}
            self.assertEqual(
                by_name["alpha-home-01-mailox-postgres-password"][
                    "version_number"
                ],
                7,
            )
            self.assertEqual(
                by_name["alpha-home-01-mailox-jwt-secret"][
                    "version_number"
                ],
                9,
            )

    def test_target_web_skips_oci_client_and_writes_no_secrets(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            base_env, vault_env = self._write_env_files(
                root, ["PORT=3000", "NODE_ENV=production", "JWT_SECRET=ignored"]
            )

            def fail_if_called() -> Any:
                raise AssertionError("OCI client should not be called for --target web")

            summary = fetch_mod.materialize_secrets(
                manifest_path=MANIFEST_PATH,
                base_env_path=base_env,
                vault_env_path=vault_env,
                write_dir=root / "out",
                target="web",
                allow_non_ram_for_test=True,
                client_factory=fail_if_called,
            )
            self.assertEqual(summary["fetched_secrets"], [])
            web_env = fetch_mod.parse_env_file(root / "out" / "web.env")
            self.assertEqual(web_env, {"PORT": "3000", "NODE_ENV": "production"})

    def test_check_only_does_not_write_files(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            write_dir = root / "should-not-exist"
            base_env, vault_env = self._write_env_files(root, ["PORT=3000"])
            fake_client = FakeSecretsClient(
                {
                    "alpha-home-01-mailox-postgres-password": _make_bundle(
                        self.VALID_PG_PASS
                    ),
                    "alpha-home-01-mailox-jwt-secret": _make_bundle(
                        self.VALID_JWT
                    ),
                }
            )
            summary = fetch_mod.materialize_secrets(
                manifest_path=MANIFEST_PATH,
                base_env_path=base_env,
                vault_env_path=vault_env,
                write_dir=write_dir,
                target="all",
                check_only=True,
                client_factory=lambda: fake_client,
            )
            self.assertTrue(summary["check_only"])
            self.assertFalse(write_dir.exists())

    def test_ram_directory_enforcement_via_proc_mounts(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            disk_dir = root / "disk_secrets"
            disk_dir.mkdir()
            mounts_disk = root / "mounts_disk"
            mounts_disk.write_text(
                f"/dev/sda1 {root} xfs rw 0 0\n", encoding="utf-8"
            )
            with self.assertRaises(fetch_mod.RamDirectoryError):
                fetch_mod.ensure_ram_directory(
                    disk_dir, allow_non_ram=False, mounts_path=mounts_disk
                )

            mounts_tmpfs = root / "mounts_tmpfs"
            mounts_tmpfs.write_text(
                f"/dev/sda1 / xfs rw 0 0\ntmpfs {disk_dir} tmpfs rw,nosuid,nodev 0 0\n",
                encoding="utf-8",
            )
            fetch_mod.ensure_ram_directory(
                disk_dir, allow_non_ram=False, mounts_path=mounts_tmpfs
            )

    def test_decode_and_validate_rejects_bad_payloads(self) -> None:
        jwt_spec = {
            "env_var": "JWT_SECRET",
            "min_length": 32,
            "reject_placeholders": True,
        }
        argon_spec = {
            "env_var": "OWNER_PASSWORD_HASH",
            "validator": "argon2id",
            "reject_placeholders": True,
        }

        # Invalid base64
        with self.assertRaises(fetch_mod.SecretValidationError):
            fetch_mod.decode_and_validate_secret("!!!not-base64!!!", jwt_spec)

        # Invalid UTF-8
        with self.assertRaises(fetch_mod.SecretValidationError):
            fetch_mod.decode_and_validate_secret(
                base64.b64encode(b"\xff\xfe\xfd").decode("ascii"), jwt_spec
            )

        # Embedded newline
        with self.assertRaises(fetch_mod.SecretValidationError):
            fetch_mod.decode_and_validate_secret(
                base64.b64encode(("a" * 20 + "\n" + "b" * 20).encode()).decode(
                    "ascii"
                ),
                jwt_spec,
            )

        # Placeholder values
        for ph in (
            "changeme-012345678901234567890123456789",
            "dev-secret-0123456789012345678901234567",
            "placeholder-012345678901234567890123456",
            "replace-with-real-secret-01234567890123",
        ):
            with self.assertRaises(fetch_mod.SecretValidationError):
                fetch_mod.decode_and_validate_secret(
                    base64.b64encode(ph.encode()).decode("ascii"), jwt_spec
                )

        # Below min_length
        with self.assertRaises(fetch_mod.SecretValidationError):
            fetch_mod.decode_and_validate_secret(
                base64.b64encode(b"too-short-secret").decode("ascii"), jwt_spec
            )

        # Bad argon2id (wrong prefix or whitespace)
        for bad_hash in (
            "$2b$12$abcdefghijklmnopqrstuvwxyz01234567890123456789",
            self.VALID_ARGON2ID + " extra",
        ):
            with self.assertRaises(fetch_mod.SecretValidationError):
                fetch_mod.decode_and_validate_secret(
                    base64.b64encode(bad_hash.encode()).decode("ascii"),
                    argon_spec,
                )

    def test_retry_backoff_with_jitter_recovers_from_transient_errors(self) -> None:
        sleeps: List[float] = []
        fake_client = FakeSecretsClient(
            {"alpha-home-01-mailox-jwt-secret": _make_bundle(self.VALID_JWT)},
            failures_before_success={
                "alpha-home-01-mailox-jwt-secret": [
                    RuntimeError("transient 503"),
                    RuntimeError("transient timeout"),
                ]
            },
        )
        bundle = fetch_mod.fetch_secret_bundle_with_retry(
            fake_client,
            "alpha-home-01-mailox-jwt-secret",
            "ocid1.vault.oc1..test",
            max_attempts=4,
            base_delay=0.5,
            sleep_fn=sleeps.append,
            rng_fn=lambda lo, hi: hi,
        )
        self.assertEqual(bundle.version_number, 1)
        self.assertEqual(len(sleeps), 2)
        self.assertAlmostEqual(sleeps[0], 0.75)
        self.assertAlmostEqual(sleeps[1], 1.5)

    def test_shell_helpers_dry_run_and_commands(self) -> None:
        env = dict(os.environ)
        env["OCI_VAULT_OCID"] = "ocid1.vault.oc1..test"
        proc_add = subprocess.run(
            [
                str(AUTH_DIR / "oci-secret-add"),
                "alpha-home-01-mailox-vault",
                "alpha-home-01-mailox",
                "jwt-secret",
                "--generate",
                "hex32",
                "--dry-run",
            ],
            capture_output=True,
            text=True,
            env=env,
        )
        self.assertEqual(proc_add.returncode, 0, msg=proc_add.stderr)
        self.assertIn("DRY-RUN", proc_add.stdout)

        proc_print = subprocess.run(
            [str(AUTH_DIR / "print-add-secret-cmd.sh"), "--required-only"],
            capture_output=True,
            text=True,
        )
        self.assertEqual(proc_print.returncode, 0, msg=proc_print.stderr)
        self.assertIn("alpha-home-01-mailox postgres-password", proc_print.stdout)
        self.assertIn("alpha-home-01-mailox jwt-secret", proc_print.stdout)

    def test_gmail_sync_and_nvidia_secrets_mail_worker_isolation_and_mongo_url(
        self,
    ) -> None:
        valid_mongo_pass = "m0ng0@Pass:w/rd#1?%2&99"
        valid_oauth_key = "0123456789abcdef0123456789abcdef_fernet_key"
        valid_nvidia_key = "nvapi-valid-key-123456"

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            write_dir = root / "secrets"
            base_env, vault_env = self._write_env_files(
                root,
                [
                    "PORT=3000",
                    "NODE_ENV=production",
                    "GMAIL_SYNC_ENABLED=true",
                    "NVIDIA_AI_ENABLED=true",
                    "MONGODB_USER=mailox_mail_user",
                    "MONGODB_HOST=host.containers.internal",
                    "MONGODB_PORT=27017",
                    "MONGODB_DB=mailox_mail",
                    "MONGODB_AUTH_SOURCE=admin",
                    "MONGODB_URL_PARAMS=tls=false",
                ],
            )
            fake_client = FakeSecretsClient(
                {
                    "alpha-home-01-mailox-postgres-password": _make_bundle(
                        self.VALID_PG_PASS
                    ),
                    "alpha-home-01-mailox-jwt-secret": _make_bundle(
                        self.VALID_JWT
                    ),
                    "alpha-home-01-mailox-mongodb-password": _make_bundle(
                        valid_mongo_pass
                    ),
                    "alpha-home-01-mailox-oauth-encryption-key": _make_bundle(
                        valid_oauth_key
                    ),
                    "alpha-home-01-mailox-nvidia-api-key": _make_bundle(
                        valid_nvidia_key
                    ),
                }
            )

            summary = fetch_mod.materialize_secrets(
                manifest_path=MANIFEST_PATH,
                base_env_path=base_env,
                vault_env_path=vault_env,
                write_dir=write_dir,
                target="all",
                allow_non_ram_for_test=True,
                client_factory=lambda: fake_client,
            )
            self.assertIn(
                "alpha-home-01-mailox-mongodb-password",
                summary["fetched_secrets"],
            )
            self.assertIn(
                "alpha-home-01-mailox-oauth-encryption-key",
                summary["fetched_secrets"],
            )
            self.assertIn(
                "alpha-home-01-mailox-nvidia-api-key",
                summary["fetched_secrets"],
            )

            expected_mongo_url = (
                "mongodb://mailox_mail_user:"
                "m0ng0%40Pass%3Aw%2Frd%231%3F%252%2699"
                "@host.containers.internal:27017/mailox_mail?tls=false&authSource=admin"
            )

            mail_worker_env = fetch_mod.parse_env_file(
                write_dir / "mail-worker.env"
            )
            self.assertEqual(
                set(mail_worker_env.keys()),
                {
                    "MONGODB_PASSWORD",
                    "MONGODB_URL",
                    "GMAIL_OAUTH_ENCRYPTION_KEY",
                    "NVIDIA_API_KEY",
                },
            )
            self.assertEqual(mail_worker_env["MONGODB_URL"], expected_mongo_url)
            self.assertEqual(
                mail_worker_env["GMAIL_OAUTH_ENCRYPTION_KEY"], valid_oauth_key
            )
            self.assertEqual(mail_worker_env["NVIDIA_API_KEY"], valid_nvidia_key)
            # Isolation: mail-worker does not receive postgres or auth secrets directly
            self.assertNotIn("POSTGRES_PASSWORD", mail_worker_env)
            self.assertNotIn("POSTGRES_URL", mail_worker_env)
            self.assertNotIn("JWT_SECRET", mail_worker_env)

            backend_env = fetch_mod.parse_env_file(write_dir / "backend.env")
            self.assertEqual(backend_env["MONGODB_URL"], expected_mongo_url)
            self.assertEqual(
                backend_env["GMAIL_OAUTH_ENCRYPTION_KEY"], valid_oauth_key
            )
            self.assertEqual(backend_env["NVIDIA_API_KEY"], valid_nvidia_key)

            migrate_env = fetch_mod.parse_env_file(write_dir / "migrate.env")
            self.assertEqual(migrate_env["MONGODB_URL"], expected_mongo_url)
            self.assertNotIn("GMAIL_OAUTH_ENCRYPTION_KEY", migrate_env)
            self.assertNotIn("NVIDIA_API_KEY", migrate_env)

            web_env = fetch_mod.parse_env_file(write_dir / "web.env")
            self.assertEqual(set(web_env.keys()), {"PORT", "NODE_ENV"})

    def test_mail_worker_skips_oci_when_disabled_and_supports_srv_override(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            base_env, vault_env = self._write_env_files(
                root,
                [
                    "PORT=3000",
                    "GMAIL_SYNC_ENABLED=false",
                    "NVIDIA_AI_ENABLED=false",
                ],
            )

            def fail_if_called() -> Any:
                raise AssertionError(
                    "OCI client should not be called when mail-worker flags are false"
                )

            summary = fetch_mod.materialize_secrets(
                manifest_path=MANIFEST_PATH,
                base_env_path=base_env,
                vault_env_path=vault_env,
                write_dir=root / "out",
                target="mail-worker",
                allow_non_ram_for_test=True,
                client_factory=fail_if_called,
            )
            self.assertEqual(summary["fetched_secrets"], [])
            self.assertEqual(
                fetch_mod.parse_env_file(root / "out" / "mail-worker.env"),
                {},
            )

        manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
        derived = fetch_mod.build_derived_urls(
            manifest,
            {
                "GMAIL_SYNC_ENABLED": "true",
                "MONGODB_USER": "atlas_user",
                "MONGODB_DB": "mailox_mail",
                "MONGODB_AUTH_SOURCE": "admin",
                "MONGODB_URL_OVERRIDE": "mongodb+srv://cluster0.example.mongodb.net/mailox_mail?retryWrites=true",
            },
            {"MONGODB_PASSWORD": "s3cr3t@value!1234"},
            ["mail-worker"],
        )
        self.assertEqual(
            derived["MONGODB_URL"][0],
            "mongodb+srv://atlas_user:s3cr3t%40value%211234@cluster0.example.mongodb.net/mailox_mail?retryWrites=true&authSource=admin",
        )

        with self.assertRaises(fetch_mod.SecretValidationError):
            fetch_mod.build_derived_urls(
                manifest,
                {
                    "GMAIL_SYNC_ENABLED": "true",
                    "MONGODB_URL_OVERRIDE": "mongodb+srv://user:inlinepass@cluster0.example.mongodb.net/mailox_mail",
                },
                {"MONGODB_PASSWORD": "s3cr3t@value!1234"},
                ["mail-worker"],
            )

    def test_postgres_cloud_enabled_splits_pooled_app_and_direct_migrate_urls(
        self,
    ) -> None:
        app_pass = "App@Neon#Pass/1?%2&99"
        migrate_pass = "Mig@Neon#Pass/2?%3&88"
        pooler_host = "ep-cool-pooler.us-east-2.aws.neon.tech"
        direct_host = "ep-cool-direct.us-east-2.aws.neon.tech"

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            write_dir = root / "secrets"
            base_env, vault_env = self._write_env_files(
                root,
                [
                    "PORT=3000",
                    "NODE_ENV=production",
                    "POSTGRES_CLOUD_ENABLED=true",
                    f"POSTGRES_POOLER_HOST={pooler_host}",
                    f"POSTGRES_DIRECT_HOST={direct_host}",
                    "POSTGRES_PORT=5432",
                    "POSTGRES_DB=mailox_cloud",
                    "POSTGRES_URL_PARAMS=sslmode=require",
                ],
            )
            fake_client = FakeSecretsClient(
                {
                    "alpha-home-01-mailox-postgres-password": _make_bundle(
                        self.VALID_PG_PASS
                    ),
                    "alpha-home-01-mailox-neon-app-postgres-password": _make_bundle(
                        app_pass
                    ),
                    "alpha-home-01-mailox-neon-migrate-postgres-password": _make_bundle(
                        migrate_pass
                    ),
                    "alpha-home-01-mailox-jwt-secret": _make_bundle(
                        self.VALID_JWT
                    ),
                }
            )

            summary = fetch_mod.materialize_secrets(
                manifest_path=MANIFEST_PATH,
                base_env_path=base_env,
                vault_env_path=vault_env,
                write_dir=write_dir,
                target="all",
                allow_non_ram_for_test=True,
                client_factory=lambda: fake_client,
            )

            self.assertIn(
                "alpha-home-01-mailox-neon-app-postgres-password",
                summary["fetched_secrets"],
            )
            self.assertIn(
                "alpha-home-01-mailox-neon-migrate-postgres-password",
                summary["fetched_secrets"],
            )

            expected_app_url = (
                "postgresql://mailox_app:"
                "App%40Neon%23Pass%2F1%3F%252%2699"
                f"@{pooler_host}:5432/mailox_cloud?sslmode=require"
            )
            expected_migrate_url = (
                "postgresql://mailox_migrate:"
                "Mig%40Neon%23Pass%2F2%3F%253%2688"
                f"@{direct_host}:5432/mailox_cloud?sslmode=require"
            )

            for svc in ("backend.env", "worker.env"):
                svc_env = fetch_mod.parse_env_file(write_dir / svc)
                self.assertEqual(svc_env["POSTGRES_URL"], expected_app_url)
                self.assertEqual(svc_env["POSTGRES_APP_PASSWORD"], app_pass)
                self.assertNotIn("POSTGRES_MIGRATE_PASSWORD", svc_env)

            migrate_env = fetch_mod.parse_env_file(write_dir / "migrate.env")
            self.assertEqual(migrate_env["POSTGRES_URL"], expected_migrate_url)
            self.assertEqual(
                migrate_env["POSTGRES_MIGRATE_PASSWORD"], migrate_pass
            )
            self.assertNotIn("POSTGRES_APP_PASSWORD", migrate_env)

            web_env = fetch_mod.parse_env_file(write_dir / "web.env")
            self.assertEqual(set(web_env.keys()), {"PORT", "NODE_ENV"})
            for forbidden in (
                "POSTGRES_URL",
                "POSTGRES_PASSWORD",
                "POSTGRES_APP_PASSWORD",
                "POSTGRES_MIGRATE_PASSWORD",
                "JWT_SECRET",
            ):
                self.assertNotIn(forbidden, web_env)

            # Target-scoped materialization fetches only that target's Neon secret
            scoped_backend_dir = root / "scoped_backend"
            scoped_backend = fetch_mod.materialize_secrets(
                manifest_path=MANIFEST_PATH,
                base_env_path=base_env,
                vault_env_path=vault_env,
                write_dir=scoped_backend_dir,
                target="backend",
                allow_non_ram_for_test=True,
                client_factory=lambda: fake_client,
            )
            self.assertIn(
                "alpha-home-01-mailox-neon-app-postgres-password",
                scoped_backend["fetched_secrets"],
            )
            self.assertNotIn(
                "alpha-home-01-mailox-neon-migrate-postgres-password",
                scoped_backend["fetched_secrets"],
            )

            # os.environ allowlist and default ?sslmode=require when POSTGRES_URL_PARAMS omitted
            env_base_override = root / "prod_override.env"
            env_base_override.write_text(
                "PORT=3000\nNODE_ENV=production\n", encoding="utf-8"
            )
            env_out = root / "env_out"
            env_updates = {
                "POSTGRES_CLOUD_ENABLED": "true",
                "POSTGRES_POOLER_HOST": "env-pooler.neon.tech",
                "POSTGRES_DIRECT_HOST": "env-direct.neon.tech",
                "POSTGRES_APP_USER": "custom_app",
                "POSTGRES_MIGRATE_USER": "custom_migrate",
                "POSTGRES_DB": "custom_db",
            }
            old_env = {k: os.environ.get(k) for k in env_updates}
            try:
                os.environ.update(env_updates)
                fetch_mod.materialize_secrets(
                    manifest_path=MANIFEST_PATH,
                    base_env_path=env_base_override,
                    vault_env_path=vault_env,
                    write_dir=env_out,
                    target="all",
                    allow_non_ram_for_test=True,
                    client_factory=lambda: fake_client,
                )
            finally:
                for k, prev in old_env.items():
                    if prev is None:
                        os.environ.pop(k, None)
                    else:
                        os.environ[k] = prev

            env_backend = fetch_mod.parse_env_file(env_out / "backend.env")
            env_migrate = fetch_mod.parse_env_file(env_out / "migrate.env")
            self.assertTrue(
                env_backend["POSTGRES_URL"].startswith(
                    "postgresql://custom_app:"
                )
            )
            self.assertIn("@env-pooler.neon.tech:5432/custom_db?sslmode=require", env_backend["POSTGRES_URL"])
            self.assertTrue(
                env_migrate["POSTGRES_URL"].startswith(
                    "postgresql://custom_migrate:"
                )
            )
            self.assertIn("@env-direct.neon.tech:5432/custom_db?sslmode=require", env_migrate["POSTGRES_URL"])

    def test_postgres_cloud_build_derived_urls_and_override(self) -> None:
        manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))

        app_derived = fetch_mod.build_derived_urls(
            manifest,
            {
                "POSTGRES_CLOUD_ENABLED": "true",
                "POSTGRES_POOLER_HOST": "pooler.neon.tech",
                "POSTGRES_DB": "mailox",
            },
            {"POSTGRES_APP_PASSWORD": "app!pass#word@1234"},
            ["backend", "worker"],
        )
        self.assertEqual(
            app_derived["POSTGRES_URL"],
            (
                "postgresql://mailox_app:app%21pass%23word%401234@pooler.neon.tech:5432/mailox?sslmode=require",
                ["backend", "worker"],
            ),
        )

        migrate_derived = fetch_mod.build_derived_urls(
            manifest,
            {
                "POSTGRES_CLOUD_ENABLED": "true",
                "POSTGRES_DIRECT_HOST": "direct.neon.tech",
                "POSTGRES_DB": "mailox",
                "POSTGRES_URL_PARAMS": "sslmode=require",
            },
            {"POSTGRES_MIGRATE_PASSWORD": "mig!pass#word@5678"},
            ["migrate"],
        )
        self.assertEqual(
            migrate_derived["POSTGRES_URL"],
            (
                "postgresql://mailox_migrate:mig%21pass%23word%405678@direct.neon.tech:5432/mailox?sslmode=require",
                ["migrate"],
            ),
        )

        # Missing cloud host fails fast instead of falling back to mailox-postgres
        with self.assertRaises(fetch_mod.SecretValidationError):
            fetch_mod.build_derived_urls(
                manifest,
                {"POSTGRES_CLOUD_ENABLED": "true"},
                {"POSTGRES_APP_PASSWORD": "app!pass#word@1234"},
                ["backend"],
            )

        # Non-cloud mode supports POSTGRES_URL_OVERRIDE and POSTGRES_URL_PARAMS
        overridden = fetch_mod.build_derived_urls(
            manifest,
            {
                "POSTGRES_CLOUD_ENABLED": "false",
                "POSTGRES_URL_OVERRIDE": "postgresql://custom_pg@pg.example.internal:5433/mailox_custom",
                "POSTGRES_URL_PARAMS": "sslmode=verify-full",
            },
            {"POSTGRES_PASSWORD": "pg!pass#word@9999"},
            ["backend"],
        )
        self.assertEqual(
            overridden["POSTGRES_URL"][0],
            "postgresql://custom_pg:pg%21pass%23word%409999@pg.example.internal:5433/mailox_custom?sslmode=verify-full",
        )

    def test_fetch_parser_supports_config_alias(self) -> None:
        parser = fetch_mod.build_parser()
        args = parser.parse_args(["--config", str(MANIFEST_PATH), "--check-only"])
        self.assertEqual(args.manifest, MANIFEST_PATH)
        self.assertTrue(args.check_only)


if __name__ == "__main__":
    unittest.main()
