import type {
  AuthCapabilities,
  AuthIdentitiesResponse,
  AuthIdentity,
  AuthSession,
  AuthUser,
  AuthWorkspace,
  LoginOtpChallenge,
  LoginResult,
  OAuthProvider,
  StartSignupInput,
} from "@/lib/auth/types";
import { useAuthStore } from "@/stores/authStore";

export type { StartSignupInput };

export const DEFAULT_AUTH_CAPABILITIES: AuthCapabilities = Object.freeze({
  email_signup_enabled: false,
  google_oauth_enabled: false,
  github_oauth_enabled: false,
});

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds?: number;

  constructor(
    message: string,
    options: {
      status: number;
      code?: string;
      retryAfterSeconds?: number;
    }
  ) {
    super(message);
    this.name = "ApiError";
    this.status = options.status;
    this.code = options.code ?? "API_ERROR";
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

interface RawSessionPayload {
  access_token?: unknown;
  accessToken?: unknown;
  user?: AuthUser | null;
  workspace?: AuthWorkspace | null;
  intent?: unknown;
  provider?: unknown;
  linked?: unknown;
}

export interface LoginCredentials {
  email: string;
  password: string;
}

export interface StartSignupResponse {
  message?: string;
  expires_in_seconds?: number;
  resend_cooldown_seconds?: number;
}

export interface ResendSignupOtpInput {
  email: string;
}

export interface ResendSignupOtpResponse {
  message?: string;
  resend_cooldown_seconds?: number;
}

export interface VerifySignupOtpInput {
  email: string;
  code: string;
}

export interface ExchangeOAuthCodeInput {
  code: string;
  provider: string;
  intent?: string | null;
}

export interface ExchangeOAuthCodeResult {
  intent?: string | null;
  provider: string;
  linked: boolean;
  session: AuthSession | null;
  otpChallenge?: LoginOtpChallenge | null;
}

export interface VerifyLoginOtpInput {
  challengeToken: string;
  code: string;
}

export interface ResendLoginOtpInput {
  challengeToken: string;
}

export interface StartOAuthLinkResult {
  authorization_url: string;
}

let inFlightRefresh: Promise<boolean> | null = null;

function parseRetryAfterSeconds(
  headerValue: string | null
): number | undefined {
  if (!headerValue) {
    return undefined;
  }

  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  }

  const targetTime = Date.parse(trimmed);
  if (!Number.isNaN(targetTime)) {
    const deltaSeconds = Math.ceil((targetTime - Date.now()) / 1000);
    return deltaSeconds > 0 ? deltaSeconds : undefined;
  }

  return undefined;
}

function formatRetryDuration(seconds: number): string {
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

async function safeReadJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function extractSessionFromPayload(payload: unknown): AuthSession | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }

  const data = payload as RawSessionPayload;
  const accessToken =
    typeof data.access_token === "string"
      ? data.access_token
      : typeof data.accessToken === "string"
        ? data.accessToken
        : null;

  if (!accessToken || !data.user || typeof data.user.email !== "string") {
    return null;
  }

  return {
    accessToken,
    user: data.user,
    workspace: data.workspace ?? null,
  };
}

function extractLoginOtpChallenge(
  payload: unknown,
  defaults: {
    email?: string;
    authMethod?: string;
    provider?: string | null;
    intent?: string | null;
  } = {}
): LoginOtpChallenge | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }

  const record = payload as Record<string, unknown>;
  if (
    record.status !== "otp_required" ||
    typeof record.challenge_token !== "string" ||
    record.challenge_token.length === 0
  ) {
    return null;
  }

  return {
    status: "otp_required",
    challengeToken: record.challenge_token,
    email:
      typeof record.email === "string" ? record.email : (defaults.email ?? ""),
    authMethod:
      typeof record.auth_method === "string"
        ? record.auth_method
        : (defaults.authMethod ?? "password"),
    provider:
      typeof record.provider === "string"
        ? record.provider
        : (defaults.provider ?? null),
    intent:
      typeof record.intent === "string"
        ? record.intent
        : (defaults.intent ?? null),
    resendCooldownSeconds:
      typeof record.resend_cooldown_seconds === "number"
        ? record.resend_cooldown_seconds
        : 60,
    expiresInSeconds:
      typeof record.expires_in_seconds === "number"
        ? record.expires_in_seconds
        : 600,
  };
}

async function parseApiError(
  response: Response,
  fallbackMessage: string
): Promise<ApiError> {
  const retryAfterSeconds = parseRetryAfterSeconds(
    response.headers.get("Retry-After")
  );
  const payload = await safeReadJson(response);

  let code =
    response.status === 429
      ? "RATE_LIMITED"
      : response.status === 401
        ? "UNAUTHORIZED"
        : "API_ERROR";
  let message = fallbackMessage;

  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;

    if (typeof record.code === "string" && record.code.trim()) {
      code = record.code.trim();
    }

    if (typeof record.detail === "string" && record.detail.trim()) {
      message = record.detail.trim();
    } else if (record.detail && typeof record.detail === "object") {
      if (Array.isArray(record.detail)) {
        const firstMsg = record.detail.find(
          (item): item is { msg: string } =>
            Boolean(item) &&
            typeof item === "object" &&
            typeof (item as { msg?: unknown }).msg === "string"
        );
        if (firstMsg) {
          message = firstMsg.msg;
        }
      } else {
        const detailObj = record.detail as Record<string, unknown>;
        if (typeof detailObj.code === "string" && detailObj.code.trim()) {
          code = detailObj.code.trim();
        }
        if (typeof detailObj.message === "string" && detailObj.message.trim()) {
          message = detailObj.message.trim();
        }
      }
    } else if (record.error && typeof record.error === "object") {
      const errorObj = record.error as Record<string, unknown>;
      if (typeof errorObj.code === "string" && errorObj.code.trim()) {
        code = errorObj.code.trim();
      }
      if (typeof errorObj.message === "string" && errorObj.message.trim()) {
        message = errorObj.message.trim();
      }
    } else if (typeof record.error === "string" && record.error.trim()) {
      message = record.error.trim();
    } else if (typeof record.message === "string" && record.message.trim()) {
      message = record.message.trim();
    }
  }

  if (response.status === 429 && message === fallbackMessage) {
    message = retryAfterSeconds
      ? `Too many failed attempts. Please wait ${formatRetryDuration(retryAfterSeconds)} before trying again.`
      : "Too many attempts. Please wait and try again.";
  }

  return new ApiError(message, {
    status: response.status,
    code,
    retryAfterSeconds,
  });
}

function buildAuthHeaders(initHeaders?: HeadersInit): Headers {
  const headers = new Headers(initHeaders);
  const { accessToken, workspace, user } = useAuthStore.getState();

  if (accessToken && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${accessToken}`);
  }

  if (workspace?.id && !headers.has("X-Workspace-Id")) {
    headers.set("X-Workspace-Id", workspace.id);
  }

  const orgId =
    workspace?.org_id ??
    workspace?.organization_id ??
    user?.org_id ??
    user?.organization_id;

  if (orgId && !headers.has("X-Org-Id")) {
    headers.set("X-Org-Id", orgId);
  }

  return headers;
}

/**
 * Coalesces concurrent refresh calls onto a single in-flight POST /api/v1/auth/refresh request.
 */
export async function refreshSession(): Promise<boolean> {
  if (inFlightRefresh) {
    return inFlightRefresh;
  }

  inFlightRefresh = (async () => {
    try {
      const response = await fetch("/api/v1/auth/refresh", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
      });

      if (!response.ok) {
        useAuthStore.getState().setUnauthenticated();
        return false;
      }

      const payload = await safeReadJson(response);
      const session = extractSessionFromPayload(payload);
      if (!session) {
        useAuthStore.getState().setUnauthenticated();
        return false;
      }

      useAuthStore.getState().setSession(session);
      return true;
    } catch {
      useAuthStore.getState().setUnauthenticated();
      return false;
    } finally {
      inFlightRefresh = null;
    }
  })();

  return inFlightRefresh;
}

/**
 * Authenticated fetch wrapper attaching Authorization, X-Workspace-Id, and X-Org-Id headers.
 * Automatically runs single-flight refreshSession() once on 401 and retries the request.
 */
export async function apiFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const initialHeaders = buildAuthHeaders(init?.headers);
  const response = await fetch(input, {
    ...init,
    headers: initialHeaders,
    credentials: init?.credentials ?? "include",
  });

  if (response.status !== 401) {
    return response;
  }

  const refreshed = await refreshSession();
  if (!refreshed) {
    return response;
  }

  const retryHeaders = buildAuthHeaders(init?.headers);
  return fetch(input, {
    ...init,
    headers: retryHeaders,
    credentials: init?.credentials ?? "include",
  });
}

/**
 * Fetches enabled authentication capabilities and fails closed on any error.
 */
export async function fetchAuthCapabilities(): Promise<AuthCapabilities> {
  try {
    const response = await fetch("/api/v1/auth/capabilities", {
      method: "GET",
      credentials: "include",
      cache: "no-store",
    });

    if (!response.ok) {
      return DEFAULT_AUTH_CAPABILITIES;
    }

    const payload = await safeReadJson(response);
    if (!payload || typeof payload !== "object") {
      return DEFAULT_AUTH_CAPABILITIES;
    }

    const data = payload as Record<string, unknown>;
    return {
      email_signup_enabled: Boolean(data.email_signup_enabled),
      google_oauth_enabled: Boolean(data.google_oauth_enabled),
      github_oauth_enabled: Boolean(data.github_oauth_enabled),
      ...(data.login_otp_required !== undefined
        ? { login_otp_required: Boolean(data.login_otp_required) }
        : {}),
    };
  } catch {
    return DEFAULT_AUTH_CAPABILITIES;
  }
}

export async function loginWithPassword(
  credentials: LoginCredentials
): Promise<LoginResult> {
  const response = await fetch("/api/v1/auth/login", {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email: credentials.email,
      password: credentials.password,
    }),
  });

  if (!response.ok) {
    throw await parseApiError(response, "Invalid email or password.");
  }

  const payload = await safeReadJson(response);
  const otpChallenge = extractLoginOtpChallenge(payload, {
    email: credentials.email,
    authMethod: "password",
  });
  if (otpChallenge) {
    return otpChallenge;
  }

  const session = extractSessionFromPayload(payload);
  if (!session) {
    throw new ApiError("Unexpected response from authentication service.", {
      status: 500,
      code: "INVALID_RESPONSE",
    });
  }

  useAuthStore.getState().setSession(session);
  return { status: "authenticated", session };
}

export async function verifyLoginOtp({
  challengeToken,
  code,
}: VerifyLoginOtpInput): Promise<AuthSession> {
  const response = await fetch("/api/v1/auth/login/verify", {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      challenge_token: challengeToken,
      code,
    }),
  });

  if (!response.ok) {
    throw await parseApiError(
      response,
      "Invalid or expired verification code."
    );
  }

  const payload = await safeReadJson(response);
  const session = extractSessionFromPayload(payload);
  if (!session) {
    throw new ApiError("Unexpected verification response from server.", {
      status: 500,
      code: "INVALID_RESPONSE",
    });
  }

  useAuthStore.getState().setSession(session);
  return session;
}

export async function resendLoginOtp({
  challengeToken,
}: ResendLoginOtpInput): Promise<ResendSignupOtpResponse> {
  const response = await fetch("/api/v1/auth/login/resend", {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      challenge_token: challengeToken,
    }),
  });

  if (!response.ok) {
    throw await parseApiError(response, "Unable to resend verification code.");
  }

  const payload = await safeReadJson(response);
  if (payload && typeof payload === "object") {
    return payload as ResendSignupOtpResponse;
  }
  return {};
}

export async function startSignup(
  input: StartSignupInput
): Promise<StartSignupResponse> {
  const response = await fetch("/api/v1/auth/signup/start", {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email: input.email,
      password: input.password,
      ...(input.name?.trim() ? { name: input.name.trim() } : {}),
    }),
  });

  if (!response.ok) {
    throw await parseApiError(
      response,
      "Unable to start account registration."
    );
  }

  const payload = await safeReadJson(response);
  if (payload && typeof payload === "object") {
    return payload as StartSignupResponse;
  }
  return {};
}

export async function resendSignupOtp(
  input: ResendSignupOtpInput
): Promise<ResendSignupOtpResponse> {
  const response = await fetch("/api/v1/auth/signup/resend", {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email: input.email,
    }),
  });

  if (!response.ok) {
    throw await parseApiError(response, "Unable to resend verification code.");
  }

  const payload = await safeReadJson(response);
  if (payload && typeof payload === "object") {
    return payload as ResendSignupOtpResponse;
  }
  return {};
}

export async function verifySignupOtp(
  input: VerifySignupOtpInput
): Promise<AuthSession> {
  const response = await fetch("/api/v1/auth/signup/verify", {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email: input.email,
      code: input.code,
    }),
  });

  if (!response.ok) {
    throw await parseApiError(
      response,
      "Invalid or expired verification code."
    );
  }

  const payload = await safeReadJson(response);
  const session = extractSessionFromPayload(payload);
  if (!session) {
    throw new ApiError("Unexpected verification response from server.", {
      status: 500,
      code: "INVALID_RESPONSE",
    });
  }

  useAuthStore.getState().setSession(session);
  return session;
}

export async function logoutSession(): Promise<void> {
  try {
    const headers = buildAuthHeaders();
    await fetch("/api/v1/auth/logout", {
      method: "POST",
      credentials: "include",
      headers,
    });
  } finally {
    useAuthStore.getState().clearAuth();
  }
}

export async function exchangeOAuthCode(
  input: ExchangeOAuthCodeInput
): Promise<ExchangeOAuthCodeResult> {
  const response = await fetch("/api/v1/auth/oauth/exchange", {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      code: input.code,
      provider: input.provider,
      ...(input.intent ? { intent: input.intent } : {}),
    }),
  });

  if (!response.ok) {
    throw await parseApiError(
      response,
      "Unable to complete OAuth sign-in. Please try again."
    );
  }

  const payload = await safeReadJson(response);
  const record =
    payload && typeof payload === "object"
      ? (payload as RawSessionPayload)
      : {};
  const resolvedIntent =
    typeof record.intent === "string" ? record.intent : (input.intent ?? null);
  const resolvedProvider =
    typeof record.provider === "string" ? record.provider : input.provider;

  const otpChallenge = extractLoginOtpChallenge(payload, {
    authMethod: resolvedProvider,
    provider: resolvedProvider,
    intent: resolvedIntent,
  });
  if (otpChallenge) {
    return {
      intent: resolvedIntent,
      provider: resolvedProvider,
      linked: false,
      session: null,
      otpChallenge,
    };
  }

  const session = extractSessionFromPayload(payload);
  if (session) {
    useAuthStore.getState().setSession(session);
  }

  return {
    intent: resolvedIntent,
    provider: resolvedProvider,
    linked: Boolean(record.linked) || input.intent === "link",
    session,
  };
}

export async function startOAuthLink(
  provider: OAuthProvider
): Promise<StartOAuthLinkResult> {
  const response = await apiFetch(`/api/v1/auth/oauth/${provider}/link/start`, {
    method: "POST",
  });

  if (!response.ok) {
    throw await parseApiError(
      response,
      `Unable to start ${provider} account linking.`
    );
  }

  const payload = await safeReadJson(response);
  const record =
    payload && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : {};
  const authorizationUrl =
    typeof record.authorization_url === "string"
      ? record.authorization_url
      : typeof record.url === "string"
        ? record.url
        : "";

  if (!authorizationUrl) {
    throw new ApiError("Missing OAuth authorization URL.", {
      status: 500,
      code: "INVALID_RESPONSE",
    });
  }

  return { authorization_url: authorizationUrl };
}

function normalizeIdentitiesPayload(payload: unknown): AuthIdentitiesResponse {
  if (Array.isArray(payload)) {
    const identities = payload as AuthIdentity[];
    return {
      has_password: true,
      identities,
    };
  }

  if (!payload || typeof payload !== "object") {
    return {
      has_password: false,
      identities: [],
    };
  }

  const record = payload as Record<string, unknown>;
  const rawList = Array.isArray(record.identities)
    ? record.identities
    : Array.isArray(record.providers)
      ? record.providers
      : [];

  const identities: AuthIdentity[] = rawList
    .filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === "object"
    )
    .map((item) => ({
      provider: String(item.provider ?? ""),
      provider_user_id:
        typeof item.provider_user_id === "string"
          ? item.provider_user_id
          : undefined,
      email: typeof item.email === "string" ? item.email : null,
      connected: item.connected === undefined ? true : Boolean(item.connected),
      linked_at: typeof item.linked_at === "string" ? item.linked_at : null,
    }))
    .filter((item) => item.provider.length > 0);

  return {
    has_password: Boolean(record.has_password),
    identities,
    sign_in_methods_count:
      typeof record.sign_in_methods_count === "number"
        ? record.sign_in_methods_count
        : undefined,
  };
}

export async function getIdentities(): Promise<AuthIdentitiesResponse> {
  const response = await apiFetch("/api/v1/auth/identities", {
    method: "GET",
    cache: "no-store",
  });

  if (!response.ok) {
    throw await parseApiError(
      response,
      "Unable to load connected sign-in accounts."
    );
  }

  const payload = await safeReadJson(response);
  return normalizeIdentitiesPayload(payload);
}

export async function unlinkIdentity(provider: string): Promise<void> {
  const response = await apiFetch(
    `/api/v1/auth/identities/${encodeURIComponent(provider)}`,
    {
      method: "DELETE",
    }
  );

  if (!response.ok) {
    throw await parseApiError(
      response,
      `Unable to disconnect ${provider} account.`
    );
  }
}

const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  email_collision:
    "An account with this email already exists using another sign-in method. Sign in with that method first, then connect Google in Settings.",
  oauth_state_invalid:
    "Your Google sign-in session expired or could not be verified. Please try again.",
  oauth_unverified_email:
    "Your Google account must have a verified email address to sign in.",
  oauth_provider_disabled: "This OAuth sign-in provider is currently disabled.",
  account_disabled: "This account has been disabled or is unavailable.",
  oauth_provider_error:
    "Google sign-in could not be completed. Please try again.",
};

export function formatOAuthErrorMessage(
  errorCode?: string | null
): string | null {
  if (!errorCode) {
    return null;
  }

  const normalized = errorCode.trim();
  if (!normalized) {
    return null;
  }

  return (
    OAUTH_ERROR_MESSAGES[normalized] ??
    `Sign-in could not be completed (${normalized}). Please try again.`
  );
}
