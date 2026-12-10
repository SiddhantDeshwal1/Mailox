"""AES-256-GCM envelope encryption and keyring rotation for mailbox OAuth tokens."""

from __future__ import annotations

import base64
import binascii
import json
import os
from typing import Any, Final

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.config import Settings

AES_256_KEY_BYTES: Final[int] = 32
GCM_NONCE_BYTES: Final[int] = 12
GCM_TAG_BYTES: Final[int] = 16


class TokenCipherError(Exception):
    """Base error for mailbox token encryption, decryption, and keyring configuration."""


class TokenCipherConfigError(TokenCipherError):
    """Raised when the token encryption key or keyring format is invalid."""


class TokenDecryptionError(TokenCipherError):
    """Raised when encrypted token ciphertext or AAD fails authentication."""


def _parse_version_label(raw_version: str) -> int:
    cleaned = raw_version.strip()
    if cleaned.lower().startswith("v"):
        cleaned = cleaned[1:]
    if not cleaned.isdigit():
        raise TokenCipherConfigError(f"Invalid key version label: {raw_version!r}")
    version = int(cleaned)
    if version < 1:
        raise TokenCipherConfigError(f"Key version must be >= 1, got {version}")
    return version


def _decode_key_bytes(raw_value: str) -> bytes:
    cleaned = raw_value.strip()
    if not cleaned:
        raise TokenCipherConfigError("Encryption key value must not be empty")

    if len(cleaned) == 64:
        try:
            hex_bytes = bytes.fromhex(cleaned)
            if len(hex_bytes) == AES_256_KEY_BYTES:
                return hex_bytes
        except ValueError:
            pass

    padded = cleaned + "=" * (-len(cleaned) % 4)
    for decoder in (base64.urlsafe_b64decode, base64.b64decode):
        try:
            decoded = decoder(padded.encode("ascii"))
            if len(decoded) == AES_256_KEY_BYTES:
                return decoded
        except (ValueError, binascii.Error):
            continue

    raise TokenCipherConfigError(
        "Encryption key must decode to exactly 32 bytes (URL-safe/standard base64 or 64-char hex)"
    )


def parse_encryption_keyring(key_material: str) -> dict[int, bytes]:
    """Parse single key (`v1:<b64>`, plain b64/hex) or JSON keyring `{"1": ..., "2": ...}`."""
    if not isinstance(key_material, str) or not key_material.strip():
        raise TokenCipherConfigError("GMAIL_OAUTH_ENCRYPTION_KEY is not configured")

    stripped = key_material.strip()
    if stripped.startswith("{"):
        try:
            parsed = json.loads(stripped)
        except ValueError as exc:
            raise TokenCipherConfigError("Invalid JSON keyring format") from exc
        if not isinstance(parsed, dict) or not parsed:
            raise TokenCipherConfigError("JSON keyring must be a non-empty object")
        keyring: dict[int, bytes] = {}
        for raw_ver, raw_key in parsed.items():
            if not isinstance(raw_key, str):
                raise TokenCipherConfigError("Keyring values must be strings")
            ver = _parse_version_label(str(raw_ver))
            if ver in keyring:
                raise TokenCipherConfigError(f"Duplicate key version {ver} in keyring")
            keyring[ver] = _decode_key_bytes(raw_key)
        return keyring

    if ":" in stripped:
        raw_ver, raw_key = stripped.split(":", 1)
        ver = _parse_version_label(raw_ver)
        return {ver: _decode_key_bytes(raw_key)}

    return {1: _decode_key_bytes(stripped)}


class AesGcmTokenCipher:
    """AES-256-GCM cipher with deterministic mailbox AAD and versioned keyring rotation."""

    def __init__(self, key_material: str) -> None:
        self._keys: dict[int, bytes] = parse_encryption_keyring(key_material)
        self._ciphers: dict[int, AESGCM] = {
            version: AESGCM(key_bytes) for version, key_bytes in self._keys.items()
        }
        self._active_version: int = max(self._keys)

    @classmethod
    def from_settings(cls, settings: Settings) -> AesGcmTokenCipher:
        """Construct an `AesGcmTokenCipher` from runtime `Settings`."""
        raw_key = getattr(settings, "gmail_oauth_encryption_key", "") or getattr(
            settings, "mail_token_encryption_key", ""
        )
        return cls(str(raw_key))

    @property
    def active_key_version(self) -> int:
        """Return the highest configured key version used for new encryptions."""
        return self._active_version

    @property
    def available_key_versions(self) -> tuple[int, ...]:
        """Return all configured key versions sorted ascending."""
        return tuple(sorted(self._keys))

    @staticmethod
    def build_aad(
        *,
        user_id: str,
        mailbox_account_id: str,
        provider: str,
        key_version: int,
    ) -> bytes:
        """Build deterministic AAD binding ciphertext to user, mailbox, provider, and version."""
        if not user_id or not mailbox_account_id or not provider:
            raise TokenCipherError(
                "AAD requires non-empty user_id, mailbox_account_id, and provider"
            )
        if key_version < 1:
            raise TokenCipherError(f"Invalid key_version for AAD: {key_version}")
        return f"mailbox:{user_id}:{mailbox_account_id}:{provider}:v{key_version}".encode()

    def needs_reencrypt(self, key_version: int) -> bool:
        """Return True if a stored token version is older than the active encryption key."""
        return key_version != self._active_version

    def encrypt_with_aad(
        self,
        plaintext: str,
        *,
        aad: bytes,
        key_version: int | None = None,
    ) -> tuple[bytes, int]:
        """Encrypt `plaintext` with caller-supplied `aad`, returning `(nonce+ct, key_version)`."""
        if not isinstance(plaintext, str):
            raise TokenCipherError("Plaintext token must be a string")
        version = self._active_version if key_version is None else key_version
        cipher = self._ciphers.get(version)
        if cipher is None:
            raise TokenCipherConfigError(f"Unknown encryption key version: {version}")
        nonce = os.urandom(GCM_NONCE_BYTES)
        ciphertext = cipher.encrypt(nonce, plaintext.encode("utf-8"), aad)
        return nonce + ciphertext, version

    def decrypt_with_aad(
        self,
        ciphertext_blob: bytes | bytearray,
        *,
        aad: bytes,
        key_version: int | None = None,
    ) -> str:
        """Verify caller-supplied `aad` and decrypt a `nonce (12B) + ciphertext + tag` blob."""
        version = self._active_version if key_version is None else key_version
        cipher = self._ciphers.get(version)
        if cipher is None:
            raise TokenDecryptionError(f"No decryption key available for version {version}")
        if not isinstance(ciphertext_blob, (bytes, bytearray)):
            raise TokenDecryptionError("Ciphertext blob must be bytes")
        if len(ciphertext_blob) < GCM_NONCE_BYTES + GCM_TAG_BYTES:
            raise TokenDecryptionError("Ciphertext blob is truncated")

        nonce = bytes(ciphertext_blob[:GCM_NONCE_BYTES])
        ciphertext = bytes(ciphertext_blob[GCM_NONCE_BYTES:])
        try:
            plaintext = cipher.decrypt(nonce, ciphertext, aad)
        except InvalidTag as exc:
            raise TokenDecryptionError("Failed to decrypt mailbox token") from exc
        return plaintext.decode("utf-8")

    def encrypt(
        self,
        plaintext: str,
        *,
        user_id: str,
        mailbox_account_id: str,
        provider: str = "google",
        key_version: int | None = None,
    ) -> bytes:
        """Encrypt a token with a 12-byte random nonce prepended to AES-GCM ciphertext+tag."""
        version = self._active_version if key_version is None else key_version
        aad = self.build_aad(
            user_id=user_id,
            mailbox_account_id=mailbox_account_id,
            provider=provider,
            key_version=version,
        )
        blob, _ = self.encrypt_with_aad(plaintext, aad=aad, key_version=version)
        return blob

    def encrypt_with_version(
        self,
        plaintext: str,
        *,
        user_id: str,
        mailbox_account_id: str,
        provider: str = "google",
    ) -> tuple[bytes, int]:
        """Encrypt a token with the active key version and return `(blob, key_version)`."""
        version = self._active_version
        blob = self.encrypt(
            plaintext,
            user_id=user_id,
            mailbox_account_id=mailbox_account_id,
            provider=provider,
            key_version=version,
        )
        return blob, version

    def decrypt(
        self,
        ciphertext_blob: bytes | bytearray,
        *,
        user_id: str,
        mailbox_account_id: str,
        provider: str = "google",
        key_version: int | None = None,
    ) -> str:
        """Verify AAD and decrypt a `nonce (12B) + ciphertext + tag` token blob."""
        version = self._active_version if key_version is None else key_version
        aad = self.build_aad(
            user_id=user_id,
            mailbox_account_id=mailbox_account_id,
            provider=provider,
            key_version=version,
        )
        return self.decrypt_with_aad(ciphertext_blob, aad=aad, key_version=version)


def encrypt_token(plaintext: str, *, settings: Settings, aad: bytes) -> dict[str, Any]:
    """Encrypt a token using `settings` and explicit `aad` into a versioned envelope dict."""
    cipher = AesGcmTokenCipher.from_settings(settings)
    blob, version = cipher.encrypt_with_aad(plaintext, aad=aad)
    return {
        "v": version,
        "ct": base64.b64encode(blob).decode("ascii"),
    }


def decrypt_token(encrypted: Any, *, settings: Settings, aad: bytes) -> str:
    """Decrypt a token envelope dict or raw bytes using `settings` and explicit `aad`."""
    cipher = AesGcmTokenCipher.from_settings(settings)
    if isinstance(encrypted, dict):
        version = int(encrypted.get("v") or 1)
        ct_raw = encrypted.get("ct")
        if isinstance(ct_raw, (bytes, bytearray)):
            blob = bytes(ct_raw)
        elif isinstance(ct_raw, str):
            blob = base64.b64decode(ct_raw.encode("ascii"))
        else:
            raise TokenDecryptionError("Malformed encrypted token envelope")
        return cipher.decrypt_with_aad(blob, aad=aad, key_version=version)
    if isinstance(encrypted, (bytes, bytearray)):
        return cipher.decrypt_with_aad(bytes(encrypted), aad=aad, key_version=1)
    if isinstance(encrypted, str):
        blob = base64.b64decode(encrypted.encode("ascii"))
        return cipher.decrypt_with_aad(blob, aad=aad, key_version=1)
    raise TokenDecryptionError("Unsupported encrypted token payload type")
