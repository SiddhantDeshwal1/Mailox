/**
 * Supported user roles within the Mailox web application.
 */
export type AuthUserRole = "demo" | "user";

/**
 * Authenticated user profile stored in the signed session payload.
 */
export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: AuthUserRole;
}

/**
 * Verified session payload containing the user and Unix epoch timestamps (seconds).
 */
export interface AuthSession {
  user: AuthUser;
  issuedAt: number;
  expiresAt: number;
}

/**
 * Credentials submitted to authenticate a user.
 */
export interface LoginCredentials {
  email: string;
  password: string;
}

/**
 * Machine-readable error codes returned by {@link AuthAdapter.login}.
 */
export type AuthErrorCode =
  "INVALID_INPUT" | "INVALID_CREDENTIALS" | "CONFIG_ERROR";

/**
 * Discriminated union representing the outcome of a login attempt.
 */
export type AuthResult =
  | {
      ok: true;
      user: AuthUser;
    }
  | {
      ok: false;
      error: string;
      code: AuthErrorCode;
    };

/**
 * Pluggable authentication provider contract (demo adapter now, backend adapter later).
 */
export interface AuthAdapter {
  login(credentials: LoginCredentials): Promise<AuthResult>;
  getSession(token: string | undefined): Promise<AuthSession | null>;
  logout(): Promise<void>;
}
