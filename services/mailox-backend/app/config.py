"""Runtime configuration and strict production validation for mailox-backend."""

from __future__ import annotations

import base64
import binascii
import json
import math
import os
from dataclasses import dataclass
from functools import lru_cache

REFRESH_COOKIE_NAME = "mailox_refresh"
OAUTH_STATE_COOKIE_NAME = "mailox_oauth_state"
AUTH_COOKIE_PATH = "/api/v1/auth"
MAIL_OAUTH_STATE_COOKIE_NAME = "mailox_mail_oauth_state"
MAIL_OAUTH_COOKIE_PATH = "/api/v1/mail/accounts/google"
DEFAULT_RESEND_FROM_EMAIL = "Mailox <no-reply@mailox.me>"
DEFAULT_RESEND_WELCOME_FROM_EMAIL = "Mailox <welcome-no-reply@mailox.me>"

_PLACEHOLDER_MARKERS = (
    "changeme",
    "dev-secret",
    "placeholder",
    "replace-with",
)


class ConfigValidationError(RuntimeError):
    """Raised when runtime configuration violates safety or production invariants."""


def _parse_bool(raw: str | None, default: bool) -> bool:
    if raw is None or raw.strip() == "":
        return default
    normalized = raw.strip().lower()
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    raise ConfigValidationError(f"Invalid boolean configuration value: {raw!r}")


def _parse_int(raw: str | None, default: int, *, minimum: int | None = None) -> int:
    if raw is None or raw.strip() == "":
        return default
    try:
        value = int(raw.strip())
    except ValueError as exc:
        raise ConfigValidationError(f"Invalid integer configuration value: {raw!r}") from exc
    if minimum is not None and value < minimum:
        raise ConfigValidationError(f"Integer configuration value {value} must be >= {minimum}")
    return value


def _parse_float(raw: str | None, default: float, *, minimum: float | None = None) -> float:
    if raw is None or raw.strip() == "":
        return default
    try:
        value = float(raw.strip())
    except ValueError as exc:
        raise ConfigValidationError(f"Invalid float configuration value: {raw!r}") from exc
    if not math.isfinite(value):
        raise ConfigValidationError(f"Float configuration value must be finite: {raw!r}")
    if minimum is not None and value < minimum:
        raise ConfigValidationError(f"Float configuration value {value} must be >= {minimum}")
    return value


def _parse_csv(raw: str | None, default: tuple[str, ...]) -> tuple[str, ...]:
    if raw is None or raw.strip() == "":
        return default
    items = tuple(item.strip() for item in raw.split(",") if item.strip())
    return items or default


def is_placeholder_secret(value: str | None) -> bool:
    """Return True if a secret value is empty or contains a known placeholder marker."""
    if not value or not value.strip():
        return True
    lowered = value.strip().lower()
    return any(marker in lowered for marker in _PLACEHOLDER_MARKERS)


def _decode_32_byte_key(raw: str) -> bytes | None:
    cleaned = raw.strip()
    if not cleaned:
        return None
    if len(cleaned) == 64:
        try:
            decoded_hex = bytes.fromhex(cleaned)
            if len(decoded_hex) == 32:
                return decoded_hex
        except ValueError:
            pass
    padded = cleaned + "=" * (-len(cleaned) % 4)
    for decoder in (base64.urlsafe_b64decode, base64.b64decode):
        try:
            decoded = decoder(padded.encode("ascii"))
            if len(decoded) == 32:
                return decoded
        except (ValueError, binascii.Error):
            continue
    return None


def _is_valid_32_byte_keyring(raw_key: str) -> bool:
    if is_placeholder_secret(raw_key):
        return False
    stripped = raw_key.strip()
    if stripped.startswith("{"):
        try:
            parsed = json.loads(stripped)
        except ValueError:
            return False
        if not isinstance(parsed, dict) or not parsed:
            return False
        for ver_key, val in parsed.items():
            ver_str = str(ver_key).strip()
            if ver_str.lower().startswith("v"):
                ver_str = ver_str[1:]
            if not ver_str.isdigit() or int(ver_str) < 1:
                return False
            if (
                not isinstance(val, str)
                or is_placeholder_secret(val)
                or _decode_32_byte_key(val) is None
            ):
                return False
        return True

    if ":" in stripped:
        ver_part, key_part = stripped.split(":", 1)
        ver_clean = ver_part.strip()
        if ver_clean.lower().startswith("v"):
            ver_clean = ver_clean[1:]
        if not ver_clean.isdigit() or int(ver_clean) < 1:
            return False
        return not is_placeholder_secret(key_part) and _decode_32_byte_key(key_part) is not None

    return _decode_32_byte_key(stripped) is not None


@dataclass(frozen=True, slots=True)
class Settings:
    """Immutable application settings loaded from environment variables."""

    app_env: str
    host: str
    port: int

    database_url: str
    db_pool_min_size: int
    db_pool_max_size: int

    jwt_secret: str
    jwt_algorithm: str
    jwt_issuer: str
    jwt_audience: str
    access_token_ttl_seconds: int
    refresh_token_ttl_days: int
    otp_hmac_secret: str

    public_web_url: str
    public_api_url: str
    cors_allowed_origins: tuple[str, ...]
    trust_proxy_headers: bool

    cookie_secure: bool
    cookie_domain: str | None
    refresh_cookie_name: str = REFRESH_COOKIE_NAME
    oauth_state_cookie_name: str = OAUTH_STATE_COOKIE_NAME
    cookie_path: str = AUTH_COOKIE_PATH
    mail_oauth_state_cookie_name: str = MAIL_OAUTH_STATE_COOKIE_NAME
    mail_oauth_cookie_path: str = MAIL_OAUTH_COOKIE_PATH

    db_pool_max_idle_seconds: float = 60.0

    login_max_attempts: int = 5
    login_lockout_minutes: int = 15
    login_otp_required: bool = True

    otp_ttl_minutes: int = 10
    otp_max_attempts: int = 5
    otp_resend_cooldown_seconds: int = 60
    otp_daily_email_cap: int = 10
    otp_daily_ip_cap: int = 25

    oauth_state_ttl_seconds: int = 600
    exchange_code_ttl_seconds: int = 60

    resend_enabled: bool = False
    resend_api_key: str = ""
    resend_base_url: str = "https://api.resend.com"
    resend_from_email: str = DEFAULT_RESEND_FROM_EMAIL
    resend_welcome_from_email: str = DEFAULT_RESEND_WELCOME_FROM_EMAIL

    google_oauth_enabled: bool = False
    google_client_id: str = ""
    google_client_secret: str = ""
    google_redirect_uri: str = ""
    google_link_redirect_uri: str = ""

    github_oauth_enabled: bool = False
    github_client_id: str = ""
    github_client_secret: str = ""
    github_redirect_uri: str = ""
    github_link_redirect_uri: str = ""

    outbox_worker_poll_seconds: int = 5
    outbox_worker_max_idle_poll_seconds: int = 360
    outbox_worker_batch_size: int = 10
    outbox_lease_seconds: int = 60
    outbox_max_attempts: int = 5
    outbox_backoff_base_seconds: int = 30
    outbox_backoff_max_seconds: int = 3600

    gmail_sync_enabled: bool = False
    gmail_oauth_encryption_key: str = ""
    mongodb_url: str = ""
    mongodb_db_name: str = "mailox_mail"
    google_mail_redirect_uri: str = ""
    google_pubsub_topic: str = ""
    google_pubsub_push_audience: str = ""
    google_pubsub_push_sa_email: str = ""
    gmail_watch_label_ids: tuple[str, ...] = ("INBOX",)
    gmail_watch_renew_hours: int = 24
    gmail_reconcile_minutes: int = 30
    initial_sync_window_days: int = 90
    mail_worker_poll_seconds: int = 3
    mail_worker_lease_seconds: int = 120
    attachment_max_bytes: int = 25 * 1024 * 1024
    attachment_scan_mode: str = "disabled"

    nvidia_ai_enabled: bool = False
    nvidia_api_base_url: str = "https://integrate.api.nvidia.com/v1"
    nvidia_api_key: str = ""
    nvidia_model: str = ""

    @property
    def is_production(self) -> bool:
        """Return True when running in a production environment."""
        return self.app_env.strip().lower() in {"production", "prod"}

    @property
    def effective_otp_secret(self) -> str:
        """Return the HMAC secret used for signup OTP verification digests."""
        return self.otp_hmac_secret.strip() or self.jwt_secret

    @property
    def requires_login_otp(self) -> bool:
        """Return True when login OTP verification should be enforced."""
        return bool(self.login_otp_required and self.resend_enabled)

    @property
    def is_gmail_connect_enabled(self) -> bool:
        """Return True when Gmail mailbox OAuth connect and Mongo store are configured."""
        return bool(
            self.gmail_sync_enabled
            and self.google_oauth_enabled
            and bool(self.google_client_id)
            and bool(self.google_client_secret)
            and bool(self.mongodb_url)
        )

    @property
    def is_nvidia_ai_enabled(self) -> bool:
        """Return True when NVIDIA AI assistant features are enabled and configured."""
        return bool(
            self.nvidia_ai_enabled
            and bool(self.nvidia_api_key.strip())
            and bool(self.nvidia_model.strip())
        )

    def get_oauth_redirect_uri(self, provider: str, *, intent: str = "authenticate") -> str:
        """Resolve the callback URI for the requested OAuth provider and intent."""
        base_api = self.public_api_url.rstrip("/")
        if provider == "google":
            if intent == "link":
                return (
                    self.google_link_redirect_uri
                    or f"{base_api}/api/v1/auth/oauth/google/link/callback"
                )
            if intent == "connect_mailbox":
                return (
                    self.google_mail_redirect_uri
                    or f"{base_api}/api/v1/mail/accounts/google/callback"
                )
            return self.google_redirect_uri or f"{base_api}/api/v1/auth/oauth/google/callback"
        if provider == "github":
            if intent == "link":
                return (
                    self.github_link_redirect_uri
                    or f"{base_api}/api/v1/auth/oauth/github/link/callback"
                )
            return self.github_redirect_uri or f"{base_api}/api/v1/auth/oauth/github/callback"
        raise ValueError(f"Unsupported OAuth provider: {provider}")


def load_settings(env: dict[str, str] | None = None) -> Settings:
    """Load settings from the provided mapping or process environment."""
    source = os.environ if env is None else env
    app_env = (
        source.get("APP_ENV", source.get("ENVIRONMENT", "development")).strip() or "development"
    )
    is_prod = app_env.lower() in {"production", "prod"}

    public_web_url = source.get("PUBLIC_WEB_URL", "http://localhost:3000").strip().rstrip("/")
    public_api_url = source.get("PUBLIC_API_URL", "http://localhost:8000").strip().rstrip("/")
    cookie_secure = _parse_bool(source.get("COOKIE_SECURE"), default=is_prod)
    cookie_domain = source.get("COOKIE_DOMAIN", "").strip() or None

    return Settings(
        app_env=app_env,
        host=source.get("HOST", "0.0.0.0").strip() or "0.0.0.0",
        port=_parse_int(source.get("PORT"), 8000, minimum=1),
        database_url=source.get("DATABASE_URL", "").strip(),
        db_pool_min_size=_parse_int(source.get("DB_POOL_MIN_SIZE"), 0, minimum=0),
        db_pool_max_size=_parse_int(source.get("DB_POOL_MAX_SIZE"), 10, minimum=1),
        db_pool_max_idle_seconds=_parse_float(
            source.get("DB_POOL_MAX_IDLE_SECONDS"), 60.0, minimum=1.0
        ),
        jwt_secret=source.get("JWT_SECRET", "dev-secret-local-only-do-not-use-in-prod"),
        jwt_algorithm="HS256",
        jwt_issuer=source.get("JWT_ISSUER", "mailox-backend").strip() or "mailox-backend",
        jwt_audience=source.get("JWT_AUDIENCE", "mailox-web").strip() or "mailox-web",
        access_token_ttl_seconds=_parse_int(
            source.get("ACCESS_TOKEN_TTL_SECONDS"), 900, minimum=60
        ),
        refresh_token_ttl_days=_parse_int(source.get("REFRESH_TOKEN_TTL_DAYS"), 30, minimum=1),
        otp_hmac_secret=source.get("OTP_HMAC_SECRET", "").strip(),
        public_web_url=public_web_url,
        public_api_url=public_api_url,
        cors_allowed_origins=_parse_csv(source.get("CORS_ALLOWED_ORIGINS"), (public_web_url,)),
        trust_proxy_headers=_parse_bool(source.get("TRUST_PROXY_HEADERS"), default=True),
        cookie_secure=cookie_secure,
        cookie_domain=cookie_domain,
        login_max_attempts=_parse_int(source.get("LOGIN_MAX_ATTEMPTS"), 5, minimum=1),
        login_lockout_minutes=_parse_int(source.get("LOGIN_LOCKOUT_MINUTES"), 15, minimum=1),
        login_otp_required=_parse_bool(source.get("LOGIN_OTP_REQUIRED"), default=True),
        otp_ttl_minutes=_parse_int(source.get("OTP_TTL_MINUTES"), 10, minimum=1),
        otp_max_attempts=_parse_int(source.get("OTP_MAX_ATTEMPTS"), 5, minimum=1),
        otp_resend_cooldown_seconds=_parse_int(
            source.get("OTP_RESEND_COOLDOWN_SECONDS"), 60, minimum=1
        ),
        otp_daily_email_cap=_parse_int(source.get("OTP_DAILY_EMAIL_CAP"), 10, minimum=1),
        otp_daily_ip_cap=_parse_int(source.get("OTP_DAILY_IP_CAP"), 25, minimum=1),
        oauth_state_ttl_seconds=_parse_int(source.get("OAUTH_STATE_TTL_SECONDS"), 600, minimum=60),
        exchange_code_ttl_seconds=_parse_int(
            source.get("EXCHANGE_CODE_TTL_SECONDS"), 60, minimum=10
        ),
        resend_enabled=_parse_bool(source.get("RESEND_ENABLED"), default=False),
        resend_api_key=source.get("RESEND_API_KEY", "").strip(),
        resend_base_url=source.get("RESEND_BASE_URL", "https://api.resend.com").strip().rstrip("/"),
        resend_from_email=source.get("RESEND_FROM_EMAIL", DEFAULT_RESEND_FROM_EMAIL).strip()
        or DEFAULT_RESEND_FROM_EMAIL,
        resend_welcome_from_email=source.get(
            "RESEND_WELCOME_FROM_EMAIL",
            DEFAULT_RESEND_WELCOME_FROM_EMAIL,
        ).strip()
        or DEFAULT_RESEND_WELCOME_FROM_EMAIL,
        google_oauth_enabled=_parse_bool(source.get("GOOGLE_OAUTH_ENABLED"), default=False),
        google_client_id=source.get("GOOGLE_CLIENT_ID", "").strip(),
        google_client_secret=source.get("GOOGLE_CLIENT_SECRET", "").strip(),
        google_redirect_uri=source.get("GOOGLE_REDIRECT_URI", "").strip(),
        google_link_redirect_uri=source.get("GOOGLE_LINK_REDIRECT_URI", "").strip(),
        github_oauth_enabled=_parse_bool(source.get("GITHUB_OAUTH_ENABLED"), default=False),
        github_client_id=source.get("GITHUB_CLIENT_ID", "").strip(),
        github_client_secret=source.get("GITHUB_CLIENT_SECRET", "").strip(),
        github_redirect_uri=source.get("GITHUB_REDIRECT_URI", "").strip(),
        github_link_redirect_uri=source.get("GITHUB_LINK_REDIRECT_URI", "").strip(),
        outbox_worker_poll_seconds=_parse_int(
            source.get("OUTBOX_WORKER_POLL_SECONDS"), 5, minimum=1
        ),
        outbox_worker_max_idle_poll_seconds=_parse_int(
            source.get("OUTBOX_WORKER_MAX_IDLE_SECONDS"), 360, minimum=1
        ),
        outbox_worker_batch_size=_parse_int(source.get("OUTBOX_WORKER_BATCH_SIZE"), 10, minimum=1),
        outbox_lease_seconds=_parse_int(source.get("OUTBOX_LEASE_SECONDS"), 60, minimum=5),
        outbox_max_attempts=_parse_int(source.get("OUTBOX_MAX_ATTEMPTS"), 5, minimum=1),
        outbox_backoff_base_seconds=_parse_int(
            source.get("OUTBOX_BACKOFF_BASE_SECONDS"), 30, minimum=1
        ),
        outbox_backoff_max_seconds=_parse_int(
            source.get("OUTBOX_BACKOFF_MAX_SECONDS"), 3600, minimum=1
        ),
        gmail_sync_enabled=_parse_bool(source.get("GMAIL_SYNC_ENABLED"), default=False),
        gmail_oauth_encryption_key=source.get("GMAIL_OAUTH_ENCRYPTION_KEY", "").strip(),
        mongodb_url=source.get("MONGODB_URL", "").strip(),
        mongodb_db_name=(
            (source.get("MONGODB_DB_NAME") or "").strip()
            or (source.get("MONGODB_DB") or "").strip()
            or "mailox_mail"
        ),
        google_mail_redirect_uri=source.get("GOOGLE_MAIL_REDIRECT_URI", "").strip(),
        google_pubsub_topic=source.get("GOOGLE_PUBSUB_TOPIC", "").strip(),
        google_pubsub_push_audience=source.get("GOOGLE_PUBSUB_PUSH_AUDIENCE", "").strip(),
        google_pubsub_push_sa_email=source.get("GOOGLE_PUBSUB_PUSH_SA_EMAIL", "").strip(),
        gmail_watch_label_ids=_parse_csv(source.get("GMAIL_WATCH_LABEL_IDS"), ("INBOX",)),
        gmail_watch_renew_hours=_parse_int(source.get("GMAIL_WATCH_RENEW_HOURS"), 24, minimum=1),
        gmail_reconcile_minutes=_parse_int(source.get("GMAIL_RECONCILE_MINUTES"), 30, minimum=1),
        initial_sync_window_days=_parse_int(source.get("INITIAL_SYNC_WINDOW_DAYS"), 90, minimum=1),
        mail_worker_poll_seconds=_parse_int(source.get("MAIL_WORKER_POLL_SECONDS"), 3, minimum=1),
        mail_worker_lease_seconds=_parse_int(
            source.get("MAIL_WORKER_LEASE_SECONDS"), 120, minimum=5
        ),
        attachment_max_bytes=_parse_int(
            source.get("ATTACHMENT_MAX_BYTES"), 25 * 1024 * 1024, minimum=1
        ),
        attachment_scan_mode=(
            source.get("ATTACHMENT_SCAN_MODE", "disabled").strip().lower() or "disabled"
        ),
        nvidia_ai_enabled=_parse_bool(source.get("NVIDIA_AI_ENABLED"), default=False),
        nvidia_api_base_url=(
            source.get("NVIDIA_API_BASE_URL", "https://integrate.api.nvidia.com/v1")
            .strip()
            .rstrip("/")
            or "https://integrate.api.nvidia.com/v1"
        ),
        nvidia_api_key=source.get("NVIDIA_API_KEY", "").strip(),
        nvidia_model=source.get("NVIDIA_MODEL", "").strip(),
    )


def validate_runtime_settings(settings: Settings) -> None:
    """Validate runtime invariants and fail fast on insecure production settings."""
    errors: list[str] = []

    if settings.db_pool_min_size > settings.db_pool_max_size:
        errors.append("DB_POOL_MIN_SIZE must be <= DB_POOL_MAX_SIZE")

    if settings.outbox_worker_max_idle_poll_seconds < settings.outbox_worker_poll_seconds:
        errors.append("OUTBOX_WORKER_MAX_IDLE_SECONDS must be >= OUTBOX_WORKER_POLL_SECONDS")

    if (
        settings.is_production or settings.cookie_secure
    ) and not settings.public_web_url.startswith("https://"):
        errors.append(
            "PUBLIC_WEB_URL must use https:// when production or secure cookies are enabled"
        )

    if settings.is_production:
        if is_placeholder_secret(settings.database_url):
            errors.append(
                "DATABASE_URL must be configured with non-placeholder credentials in production"
            )

        if len(settings.jwt_secret) < 32 or is_placeholder_secret(settings.jwt_secret):
            errors.append("JWT_SECRET must be >= 32 chars and non-placeholder in production")

        if settings.otp_hmac_secret and (
            len(settings.otp_hmac_secret) < 32 or is_placeholder_secret(settings.otp_hmac_secret)
        ):
            errors.append("OTP_HMAC_SECRET must be >= 32 chars and non-placeholder in production")

        if settings.login_otp_required and not settings.resend_enabled:
            errors.append("LOGIN_OTP_REQUIRED=true requires RESEND_ENABLED=true in production")

        if settings.gmail_sync_enabled:
            if is_placeholder_secret(settings.mongodb_url):
                errors.append(
                    "MONGODB_URL must be configured with non-placeholder credentials when "
                    "GMAIL_SYNC_ENABLED=true in production"
                )
            if not _is_valid_32_byte_keyring(settings.gmail_oauth_encryption_key):
                errors.append(
                    "GMAIL_OAUTH_ENCRYPTION_KEY must be a valid non-placeholder 32-byte key "
                    "or keyring when GMAIL_SYNC_ENABLED=true in production"
                )

    if settings.nvidia_ai_enabled:
        if is_placeholder_secret(settings.nvidia_api_key):
            errors.append(
                "NVIDIA_API_KEY must be a non-placeholder credential when NVIDIA_AI_ENABLED=true"
            )
        if is_placeholder_secret(settings.nvidia_model):
            errors.append("NVIDIA_MODEL must be configured when NVIDIA_AI_ENABLED=true")

    if settings.resend_enabled and is_placeholder_secret(settings.resend_api_key):
        errors.append(
            "RESEND_API_KEY must be a non-placeholder credential when RESEND_ENABLED=true"
        )

    if settings.google_oauth_enabled:
        if is_placeholder_secret(settings.google_client_id):
            errors.append("GOOGLE_CLIENT_ID must be non-placeholder when GOOGLE_OAUTH_ENABLED=true")
        if is_placeholder_secret(settings.google_client_secret):
            errors.append(
                "GOOGLE_CLIENT_SECRET must be non-placeholder when GOOGLE_OAUTH_ENABLED=true"
            )

    if settings.github_oauth_enabled:
        if is_placeholder_secret(settings.github_client_id):
            errors.append("GITHUB_CLIENT_ID must be non-placeholder when GITHUB_OAUTH_ENABLED=true")
        if is_placeholder_secret(settings.github_client_secret):
            errors.append(
                "GITHUB_CLIENT_SECRET must be non-placeholder when GITHUB_OAUTH_ENABLED=true"
            )

    if errors:
        raise ConfigValidationError("Invalid runtime configuration: " + "; ".join(errors))


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached runtime settings instance."""
    return load_settings()
