const DEFAULT_SESSION_TTL_SECONDS = 60 * 60 * 24;
const MIN_SESSION_SECRET_LENGTH = 16;

/**
 * Error thrown when required server-side authentication environment
 * configuration is missing or invalid.
 */
export class AuthConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthConfigError";
  }
}

/**
 * Validated server-side configuration for session signing and demo authentication.
 */
export interface ServerAuthConfig {
  sessionSecret: string;
  demoEmail: string;
  demoPassword: string;
  cookieSecure: boolean;
  sessionTtlSeconds: number;
}

/**
 * Resolves whether session cookies should carry the `Secure` attribute.
 */
export function resolveCookieSecure(): boolean {
  const raw = process.env.AUTH_COOKIE_SECURE?.trim().toLowerCase();
  if (raw === "true") {
    return true;
  }
  if (raw === "false") {
    return false;
  }
  return process.env.NODE_ENV === "production";
}

/**
 * Reads and validates only the session signing secret for Edge middleware.
 * Throws {@link AuthConfigError} if missing or shorter than 16 characters.
 */
export function getSessionSecretForMiddleware(): string {
  const secret = process.env.AUTH_SESSION_SECRET;
  if (
    !secret ||
    secret.trim().length === 0 ||
    secret.length < MIN_SESSION_SECRET_LENGTH
  ) {
    throw new AuthConfigError(
      `AUTH_SESSION_SECRET must be set and at least ${MIN_SESSION_SECRET_LENGTH} characters long.`
    );
  }
  return secret;
}

/**
 * Reads and validates all server-side authentication environment variables.
 * Throws {@link AuthConfigError} when required secrets or demo credentials are missing.
 */
export function getServerAuthConfig(): ServerAuthConfig {
  const sessionSecret = getSessionSecretForMiddleware();

  const demoEmail = process.env.DEMO_LOGIN_EMAIL?.trim();
  if (!demoEmail) {
    throw new AuthConfigError("DEMO_LOGIN_EMAIL must be set and non-empty.");
  }

  const demoPassword = process.env.DEMO_LOGIN_PASSWORD;
  if (!demoPassword || demoPassword.length === 0) {
    throw new AuthConfigError("DEMO_LOGIN_PASSWORD must be set and non-empty.");
  }

  const ttlRaw = process.env.AUTH_SESSION_TTL_SECONDS?.trim();
  let sessionTtlSeconds = DEFAULT_SESSION_TTL_SECONDS;
  if (ttlRaw) {
    const parsed = Number(ttlRaw);
    if (Number.isInteger(parsed) && parsed > 0) {
      sessionTtlSeconds = parsed;
    }
  }

  return {
    sessionSecret,
    demoEmail,
    demoPassword,
    cookieSecure: resolveCookieSecure(),
    sessionTtlSeconds,
  };
}
