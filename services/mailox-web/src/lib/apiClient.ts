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
import type {
  AiComposeInput,
  AiComposeResponse,
  AiThreadSummary,
  BatchThreadMutationInput,
  EmailAddress,
  MailAccount,
  MailAttachment,
  MailClassification,
  MailDraft,
  MailFolderCounts,
  MailLabel,
  MailMessage,
  MailPreferences,
  MailSseEvent,
  MailThreadDetail,
  MailThreadListParams,
  MailThreadListResponse,
  MailThreadSummary,
  SaveDraftInput,
  ScheduledMessage,
  SendMailInput,
  SendMailResponse,
  ThreadActionType,
  ThreadMutationInput,
} from "@/lib/mail/types";
import { useAuthStore } from "@/stores/authStore";
import {
  ClientTtlCache,
  clearAllClientCaches,
  isClientCacheEnabled,
  registerClientCache,
} from "@/lib/cache";

export { clearAllClientCaches };

const authCapabilitiesCache = registerClientCache(
  new ClientTtlCache<AuthCapabilities>({ maxEntries: 4, defaultTtlMs: 30_000 })
);
const mailApiCache = registerClientCache(
  new ClientTtlCache<unknown>({ maxEntries: 250, defaultTtlMs: 15_000 })
);

const AUTH_CAPABILITIES_TTL_MS = 30_000;
const MAIL_ACCOUNTS_TTL_MS = 15_000;
const MAIL_LABELS_TTL_MS = 15_000;
const MAIL_COUNTS_TTL_MS = 15_000;
const MAIL_PREFERENCES_TTL_MS = 30_000;
const MAIL_THREADS_TTL_MS = 8_000;
const MAIL_THREAD_DETAIL_TTL_MS = 30_000;

export function invalidateMailCache(options?: { threadId?: string }): void {
  mailApiCache.invalidate("accounts");
  mailApiCache.invalidatePrefix("labels:");
  mailApiCache.invalidatePrefix("counts:");
  mailApiCache.invalidatePrefix("threads:");
  if (options?.threadId) {
    mailApiCache.invalidate(`thread:${options.threadId}`);
  } else {
    mailApiCache.invalidatePrefix("thread:");
  }
}

async function cachedMailGet<T>(
  key: string,
  ttlMs: number,
  fetcher: () => Promise<T>
): Promise<T> {
  if (!isClientCacheEnabled()) {
    return fetcher();
  }
  return mailApiCache.getOrFetch<T>(key, ttlMs, fetcher);
}

export type { StartSignupInput };

export const DEFAULT_AUTH_CAPABILITIES: AuthCapabilities = Object.freeze({
  email_signup_enabled: false,
  google_oauth_enabled: false,
  github_oauth_enabled: false,
  gmail_connect_enabled: false,
  ai_enabled: false,
});

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds?: number;
  readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    options: {
      status: number;
      code?: string;
      retryAfterSeconds?: number;
      details?: Record<string, unknown>;
    }
  ) {
    super(message);
    this.name = "ApiError";
    this.status = options.status;
    this.code = options.code ?? "API_ERROR";
    this.retryAfterSeconds = options.retryAfterSeconds;
    if (options.details !== undefined) {
      this.details = options.details;
    }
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

  let details: Record<string, unknown> | undefined;
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    details = record;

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
        details = detailObj;
        if (typeof detailObj.code === "string" && detailObj.code.trim()) {
          code = detailObj.code.trim();
        }
        if (typeof detailObj.message === "string" && detailObj.message.trim()) {
          message = detailObj.message.trim();
        }
      }
    } else if (record.error && typeof record.error === "object") {
      const errorObj = record.error as Record<string, unknown>;
      details = errorObj;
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
    details,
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
  const fetchUncached = async (): Promise<{
    capabilities: AuthCapabilities;
    ok: boolean;
  }> => {
    try {
      const response = await fetch("/api/v1/auth/capabilities", {
        method: "GET",
        credentials: "include",
        cache: "no-store",
      });

      if (!response.ok) {
        return { capabilities: DEFAULT_AUTH_CAPABILITIES, ok: false };
      }

      const payload = await safeReadJson(response);
      if (!payload || typeof payload !== "object") {
        return { capabilities: DEFAULT_AUTH_CAPABILITIES, ok: false };
      }

      const data = payload as Record<string, unknown>;
      return {
        ok: true,
        capabilities: {
          email_signup_enabled: Boolean(data.email_signup_enabled),
          google_oauth_enabled: Boolean(data.google_oauth_enabled),
          github_oauth_enabled: Boolean(data.github_oauth_enabled),
          ...(data.login_otp_required !== undefined
            ? { login_otp_required: Boolean(data.login_otp_required) }
            : {}),
          ...(data.gmail_connect_enabled !== undefined
            ? { gmail_connect_enabled: Boolean(data.gmail_connect_enabled) }
            : {}),
          ...(data.ai_enabled !== undefined
            ? { ai_enabled: Boolean(data.ai_enabled) }
            : {}),
        },
      };
    } catch {
      return { capabilities: DEFAULT_AUTH_CAPABILITIES, ok: false };
    }
  };

  if (!isClientCacheEnabled()) {
    const result = await fetchUncached();
    return result.capabilities;
  }

  let shouldPersist = false;
  const capabilities = await authCapabilitiesCache.getOrFetch(
    "auth-capabilities",
    AUTH_CAPABILITIES_TTL_MS,
    async () => {
      const result = await fetchUncached();
      shouldPersist = result.ok;
      return result.capabilities;
    },
    { shouldCache: () => shouldPersist }
  );
  return capabilities;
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
    clearAllClientCaches();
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

// ---------------------------------------------------------------------------
// Mail & AI API Helpers (same-origin /api/v1/mail/* via apiFetch)
// ---------------------------------------------------------------------------

async function apiJson<T>(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  fallbackError: string
): Promise<T> {
  const response = await apiFetch(input, init);
  if (!response.ok) {
    throw await parseApiError(response, fallbackError);
  }
  const payload = await safeReadJson(response);
  return payload as T;
}

function normalizeEmailAddress(raw: unknown): EmailAddress | null {
  if (!raw) {
    return null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) {
      return null;
    }
    const match = /^(?:"?([^"]*)"?\s*)?<([^<>@\s]+@[^<>@\s]+)>$/.exec(trimmed);
    if (match) {
      return {
        email: match[2].trim(),
        name: match[1]?.trim() || null,
      };
    }
    return { email: trimmed };
  }
  if (typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    const email = typeof obj.email === "string" ? obj.email.trim() : "";
    if (!email) {
      return null;
    }
    return {
      email,
      name: typeof obj.name === "string" ? obj.name : null,
    };
  }
  return null;
}

function normalizeEmailAddressList(raw: unknown): EmailAddress[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .map(normalizeEmailAddress)
    .filter((item): item is EmailAddress => item !== null);
}

function formatAddressString(addr: EmailAddress | string): string {
  if (typeof addr === "string") {
    return addr.trim();
  }
  return addr.name ? `${addr.name} <${addr.email}>` : addr.email;
}

function normalizeMailAccount(raw: Record<string, unknown>): MailAccount {
  const isPrimary = Boolean(raw.is_primary ?? raw.is_default);
  return {
    id: String(raw.id ?? raw.account_id ?? ""),
    provider: String(raw.provider ?? "gmail"),
    email: String(raw.email ?? ""),
    display_name:
      typeof raw.display_name === "string" ? raw.display_name : null,
    is_default: isPrimary,
    is_primary: isPrimary,
    sync_enabled:
      raw.sync_enabled === undefined ? true : Boolean(raw.sync_enabled),
    needs_reauth: Boolean(raw.needs_reauth),
    status: String(
      raw.needs_reauth ? "needs_reauth" : (raw.status ?? "active")
    ),
    sync_status:
      typeof raw.sync_status === "string" ? raw.sync_status : undefined,
    last_synced_at:
      typeof raw.last_synced_at === "string" ? raw.last_synced_at : null,
    history_id: typeof raw.history_id === "string" ? raw.history_id : null,
    unread_count:
      typeof raw.unread_count === "number" ? raw.unread_count : undefined,
    signature: typeof raw.signature === "string" ? raw.signature : null,
    scopes: Array.isArray(raw.scopes) ? raw.scopes.map(String) : undefined,
    error_message:
      typeof raw.error_message === "string" ? raw.error_message : null,
    created_at: typeof raw.created_at === "string" ? raw.created_at : undefined,
  };
}

function normalizeAttachment(raw: Record<string, unknown>): MailAttachment {
  return {
    id: String(raw.id ?? raw.attachment_id ?? ""),
    message_id: typeof raw.message_id === "string" ? raw.message_id : undefined,
    draft_id: typeof raw.draft_id === "string" ? raw.draft_id : undefined,
    filename: String(raw.filename ?? "attachment"),
    content_type: String(raw.content_type ?? "application/octet-stream"),
    size_bytes: Number(raw.size_bytes ?? raw.size ?? 0),
    content_id:
      typeof raw.content_id === "string"
        ? raw.content_id
        : typeof raw.cid === "string"
          ? raw.cid
          : null,
    is_inline: Boolean(raw.is_inline),
    scan_status:
      typeof raw.scan_status === "string" ? raw.scan_status : undefined,
    download_url:
      typeof raw.download_url === "string" ? raw.download_url : null,
  };
}

function normalizeClassification(
  raw: Record<string, unknown>
): MailClassification | null {
  if (raw.classification && typeof raw.classification === "object") {
    const cls = raw.classification as Record<string, unknown>;
    if (typeof cls.category === "string" && cls.category) {
      return {
        category: cls.category,
        subcategory:
          typeof cls.subcategory === "string" ? cls.subcategory : null,
        confidence: typeof cls.confidence === "number" ? cls.confidence : null,
        source: typeof cls.source === "string" ? cls.source : undefined,
        is_spam: Boolean(cls.is_spam),
        updated_at: typeof cls.updated_at === "string" ? cls.updated_at : null,
      };
    }
  }
  if (typeof raw.category === "string" && raw.category) {
    return {
      category: raw.category,
      subcategory: typeof raw.subcategory === "string" ? raw.subcategory : null,
      confidence: typeof raw.confidence === "number" ? raw.confidence : null,
      source:
        typeof raw.classification_source === "string"
          ? raw.classification_source
          : undefined,
    };
  }
  return null;
}

function normalizeThreadSummary(
  raw: Record<string, unknown>
): MailThreadSummary {
  const isUnread =
    raw.unread !== undefined
      ? Boolean(raw.unread)
      : raw.is_unread !== undefined
        ? Boolean(raw.is_unread)
        : raw.is_read !== undefined
          ? !Boolean(raw.is_read)
          : false;

  const senderEmail =
    typeof raw.sender_email === "string" ? raw.sender_email : "";
  const senderName =
    typeof raw.sender_name === "string" ? raw.sender_name : null;
  const participants = Array.isArray(raw.participants)
    ? normalizeEmailAddressList(raw.participants)
    : senderEmail
      ? [{ email: senderEmail, name: senderName }]
      : [];

  const folder = raw.is_trashed
    ? "trash"
    : raw.is_archived
      ? "archive"
      : raw.snoozed_until
        ? "snoozed"
        : String(raw.folder ?? "inbox");

  return {
    id: String(raw.id ?? raw.thread_id ?? ""),
    account_id: String(raw.account_id ?? raw.mailbox_account_id ?? ""),
    subject: String(raw.subject ?? ""),
    snippet: String(raw.snippet ?? ""),
    participants,
    last_message_at: String(
      raw.last_message_at ?? raw.updated_at ?? raw.created_at ?? ""
    ),
    message_count: Number(raw.message_count ?? 1),
    unread_count:
      typeof raw.unread_count === "number"
        ? raw.unread_count
        : isUnread
          ? 1
          : 0,
    is_read: !isUnread,
    is_starred: Boolean(raw.starred ?? raw.is_starred),
    has_attachments: Boolean(raw.has_attachments),
    folder,
    labels: Array.isArray(raw.label_ids)
      ? raw.label_ids.map(String)
      : Array.isArray(raw.labels)
        ? raw.labels.map(String)
        : undefined,
    snoozed_until:
      typeof raw.snoozed_until === "string" ? raw.snoozed_until : null,
    classification: normalizeClassification(raw),
    ai_summary: typeof raw.ai_summary === "string" ? raw.ai_summary : null,
  };
}

function normalizeMailMessage(raw: Record<string, unknown>): MailMessage {
  const from = normalizeEmailAddress(
    raw.from ?? raw.from_addr ?? raw.sender
  ) ?? {
    email: typeof raw.sender_email === "string" ? raw.sender_email : "",
    name: typeof raw.sender_name === "string" ? raw.sender_name : null,
  };

  const to = normalizeEmailAddressList(raw.to ?? raw.to_addrs);
  const cc = normalizeEmailAddressList(raw.cc ?? raw.cc_addrs);
  const bcc = normalizeEmailAddressList(raw.bcc ?? raw.bcc_addrs);
  const replyTo = normalizeEmailAddressList(raw.reply_to ?? raw.reply_to_addrs);

  const isUnread =
    raw.is_unread !== undefined
      ? Boolean(raw.is_unread)
      : raw.unread !== undefined
        ? Boolean(raw.unread)
        : raw.is_read !== undefined
          ? !Boolean(raw.is_read)
          : false;

  const rawAttachments = Array.isArray(raw.attachments) ? raw.attachments : [];
  const attachments = rawAttachments
    .filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === "object"
    )
    .map(normalizeAttachment);

  return {
    id: String(raw.id ?? raw.message_id ?? ""),
    thread_id: String(raw.thread_id ?? ""),
    account_id: String(raw.account_id ?? raw.mailbox_account_id ?? ""),
    provider_message_id:
      typeof raw.external_message_id === "string"
        ? raw.external_message_id
        : typeof raw.provider_message_id === "string"
          ? raw.provider_message_id
          : null,
    from,
    to,
    cc,
    bcc,
    reply_to: replyTo,
    subject: String(raw.subject ?? ""),
    snippet: typeof raw.snippet === "string" ? raw.snippet : null,
    body_html:
      typeof raw.body_html_sanitized === "string"
        ? raw.body_html_sanitized
        : typeof raw.body_html === "string"
          ? raw.body_html
          : null,
    body_text: typeof raw.body_text === "string" ? raw.body_text : null,
    has_remote_images: Boolean(raw.has_remote_images),
    sent_at: typeof raw.sent_at === "string" ? raw.sent_at : null,
    received_at: String(
      raw.internal_date ?? raw.received_at ?? raw.sent_at ?? ""
    ),
    is_read: !isUnread,
    is_starred: Boolean(raw.is_starred ?? raw.starred),
    is_draft: Boolean(raw.is_draft),
    folder: typeof raw.folder === "string" ? raw.folder : undefined,
    labels: Array.isArray(raw.label_ids)
      ? raw.label_ids.map(String)
      : Array.isArray(raw.labels)
        ? raw.labels.map(String)
        : undefined,
    attachments,
    classification: normalizeClassification(raw),
  };
}

function normalizeDraft(raw: Record<string, unknown>): MailDraft {
  const rawAttachments = Array.isArray(raw.attachments) ? raw.attachments : [];
  return {
    id: String(raw.id ?? raw.draft_id ?? ""),
    account_id: String(raw.account_id ?? ""),
    thread_id: typeof raw.thread_id === "string" ? raw.thread_id : null,
    in_reply_to_message_id:
      typeof raw.in_reply_to === "string"
        ? raw.in_reply_to
        : typeof raw.in_reply_to_message_id === "string"
          ? raw.in_reply_to_message_id
          : null,
    to: normalizeEmailAddressList(raw.to),
    cc: normalizeEmailAddressList(raw.cc),
    bcc: normalizeEmailAddressList(raw.bcc),
    subject: String(raw.subject ?? ""),
    body_html: String(raw.body_html ?? ""),
    body_text: String(raw.body_text ?? ""),
    attachments: rawAttachments
      .filter(
        (item): item is Record<string, unknown> =>
          Boolean(item) && typeof item === "object"
      )
      .map(normalizeAttachment),
    revision: Number(raw.revision ?? 1),
    scheduled_at:
      typeof raw.scheduled_at === "string" ? raw.scheduled_at : null,
    updated_at: String(raw.updated_at ?? new Date().toISOString()),
    created_at: typeof raw.created_at === "string" ? raw.created_at : undefined,
  };
}

function normalizeBackendThreadAction(action: ThreadActionType): string {
  if (action === "restore") {
    return "untrash";
  }
  if (action === "move") {
    return "add_label";
  }
  return action;
}

export async function listMailAccounts(): Promise<MailAccount[]> {
  return cachedMailGet("accounts", MAIL_ACCOUNTS_TTL_MS, async () => {
    const payload = await apiJson<
      | Record<string, unknown>[]
      | {
          accounts?: Record<string, unknown>[];
          items?: Record<string, unknown>[];
        }
    >(
      "/api/v1/mail/accounts",
      { method: "GET", cache: "no-store" },
      "Unable to load connected mail accounts."
    );

    const rawList = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.accounts)
        ? payload.accounts
        : Array.isArray(payload?.items)
          ? payload.items
          : [];
    return rawList.map(normalizeMailAccount);
  });
}

export async function startGmailConnect(
  reconnectAccountId?: string
): Promise<StartOAuthLinkResult> {
  const payload = await apiJson<Record<string, unknown>>(
    "/api/v1/mail/accounts/google/start",
    {
      method: "POST",
      ...(reconnectAccountId
        ? {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ reconnect_account_id: reconnectAccountId }),
          }
        : {}),
    },
    "Unable to start Gmail account connection."
  );

  const authorizationUrl =
    typeof payload?.authorization_url === "string"
      ? payload.authorization_url
      : typeof payload?.url === "string"
        ? payload.url
        : "";

  if (!authorizationUrl) {
    throw new ApiError("Missing Gmail OAuth authorization URL.", {
      status: 500,
      code: "INVALID_RESPONSE",
    });
  }

  return { authorization_url: authorizationUrl };
}

export async function triggerMailSync(
  accountId: string
): Promise<{ status: string; job_id?: string }> {
  const result = await apiJson<{ status: string; job_id?: string }>(
    `/api/v1/mail/accounts/${encodeURIComponent(accountId)}/sync`,
    { method: "POST" },
    "Unable to trigger mailbox sync."
  );
  invalidateMailCache();
  return result;
}

export async function updateMailAccount(
  accountId: string,
  patch: {
    display_name?: string | null;
    sync_enabled?: boolean;
    is_primary?: boolean;
    signature?: string | null;
  }
): Promise<MailAccount> {
  const payload = await apiJson<
    Record<string, unknown> | { account?: Record<string, unknown> }
  >(
    `/api/v1/mail/accounts/${encodeURIComponent(accountId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    },
    "Unable to update mailbox settings."
  );
  mailApiCache.invalidate("accounts");
  const raw =
    payload &&
    typeof payload === "object" &&
    "account" in payload &&
    payload.account
      ? (payload.account as Record<string, unknown>)
      : (payload as Record<string, unknown>);
  return normalizeMailAccount(raw);
}

export async function setDefaultMailAccount(
  accountId: string
): Promise<MailAccount> {
  return updateMailAccount(accountId, { is_primary: true });
}

export async function disconnectMailAccount(accountId: string): Promise<void> {
  const response = await apiFetch(
    `/api/v1/mail/accounts/${encodeURIComponent(accountId)}`,
    { method: "DELETE" }
  );
  if (!response.ok) {
    throw await parseApiError(response, "Unable to disconnect Gmail account.");
  }
  invalidateMailCache();
}

export interface MailThreadQueryParams extends MailThreadListParams {
  searchMode?: "cached" | "gmail";
  mode?: "cached" | "gmail";
  sort?: "newest" | "oldest" | "default";
}

function buildMailThreadsUrl(params: MailThreadQueryParams): string {
  const isRemoteGmailSearch =
    params.searchMode === "gmail" || params.mode === "gmail";
  const useSearchEndpoint =
    isRemoteGmailSearch ||
    params.has_attachment !== undefined ||
    Boolean(params.from_email);

  const search = new URLSearchParams();
  if (params.folder) {
    search.set("folder", params.folder);
  }
  if (params.category && params.category !== "All" && !useSearchEndpoint) {
    search.set("category", params.category);
  }
  if (params.label && !useSearchEndpoint) {
    search.set("label", params.label);
  }
  if (params.account_id && params.account_id !== "all") {
    search.set("account_id", params.account_id);
  }
  if (params.q && params.q.trim()) {
    search.set("q", params.q.trim());
  }
  if (params.unread_only && !useSearchEndpoint) {
    search.set("unread", "true");
  }
  if (params.starred && !useSearchEndpoint) {
    search.set("starred", "true");
  }
  if (isRemoteGmailSearch) {
    search.set("mode", "gmail");
    search.set("remote", "true");
  }
  if (params.has_attachment !== undefined && useSearchEndpoint) {
    search.set("has_attachment", String(params.has_attachment));
  }
  if (params.from_email && useSearchEndpoint) {
    search.set("from_email", params.from_email);
  }
  if (params.sort && params.sort !== "default") {
    search.set("sort", params.sort);
  }
  if (params.cursor !== undefined && params.cursor !== null) {
    search.set("cursor", String(params.cursor));
  }
  if (typeof params.limit === "number") {
    search.set("limit", String(params.limit));
  }

  const basePath = useSearchEndpoint
    ? "/api/v1/mail/search"
    : "/api/v1/mail/threads";
  const query = search.toString();
  return query ? `${basePath}?${query}` : basePath;
}

async function fetchMailThreadsFromUrl(
  url: string,
  signal?: AbortSignal
): Promise<MailThreadListResponse> {
  const payload = await apiJson<
    | Record<string, unknown>[]
    | {
        threads?: Record<string, unknown>[];
        items?: Record<string, unknown>[];
        next_cursor?: string | number | null;
        total?: number;
        unread_total?: number;
      }
  >(
    url,
    { method: "GET", cache: "no-store", signal },
    "Unable to load mail threads."
  );

  if (Array.isArray(payload)) {
    return { items: payload.map(normalizeThreadSummary), next_cursor: null };
  }
  const rawList = Array.isArray(payload?.threads)
    ? payload.threads
    : Array.isArray(payload?.items)
      ? payload.items
      : [];
  return {
    items: rawList.map(normalizeThreadSummary),
    next_cursor: payload?.next_cursor ?? null,
    total: payload?.total,
    unread_total: payload?.unread_total,
  };
}

export async function listMailThreads(
  params: MailThreadQueryParams = {},
  signal?: AbortSignal
): Promise<MailThreadListResponse> {
  if (signal?.aborted) {
    throw new DOMException("The operation was aborted.", "AbortError");
  }

  const url = buildMailThreadsUrl(params);

  if (!isClientCacheEnabled()) {
    return fetchMailThreadsFromUrl(url, signal);
  }

  const cacheKey = `threads:${url}`;
  if (signal) {
    const activeSignal = signal;
    const cached = mailApiCache.get<MailThreadListResponse>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }
    return new Promise<MailThreadListResponse>((resolve, reject) => {
      const onAbort = () => {
        reject(new DOMException("The operation was aborted.", "AbortError"));
      };
      activeSignal.addEventListener("abort", onAbort, { once: true });
      mailApiCache
        .getOrFetch<MailThreadListResponse>(cacheKey, MAIL_THREADS_TTL_MS, () =>
          fetchMailThreadsFromUrl(url, activeSignal)
        )
        .then(
          (value) => {
            activeSignal.removeEventListener("abort", onAbort);
            if (!activeSignal.aborted) {
              resolve(value);
            }
          },
          (err) => {
            activeSignal.removeEventListener("abort", onAbort);
            if (!activeSignal.aborted) {
              reject(err);
            }
          }
        );
    });
  }

  return mailApiCache.getOrFetch<MailThreadListResponse>(
    cacheKey,
    MAIL_THREADS_TTL_MS,
    () => fetchMailThreadsFromUrl(url)
  );
}

export async function searchMailThreads(
  params: MailThreadQueryParams = {},
  signal?: AbortSignal
): Promise<MailThreadListResponse> {
  return listMailThreads(
    {
      ...params,
      searchMode: params.searchMode ?? params.mode ?? "cached",
    },
    signal
  );
}

function normalizeMailLabel(raw: Record<string, unknown>): MailLabel {
  const unreadCount = Number(
    raw.threads_unread ?? raw.unread_count ?? raw.messages_unread ?? 0
  );
  const totalCount = Number(
    raw.threads_total ?? raw.total_count ?? raw.messages_total ?? 0
  );
  return {
    id: String(raw.id ?? raw.external_label_id ?? ""),
    account_id:
      typeof raw.account_id === "string"
        ? raw.account_id
        : typeof raw.mailbox_account_id === "string"
          ? raw.mailbox_account_id
          : undefined,
    name: String(raw.name ?? raw.id ?? ""),
    type: typeof raw.type === "string" ? raw.type : undefined,
    unread_count: Number.isFinite(unreadCount) ? unreadCount : 0,
    total_count: Number.isFinite(totalCount) ? totalCount : 0,
  };
}

export async function getMailLabels(accountId?: string): Promise<MailLabel[]> {
  const scope = accountId && accountId !== "all" ? accountId : "all";
  return cachedMailGet(`labels:${scope}`, MAIL_LABELS_TTL_MS, async () => {
    const url =
      scope !== "all"
        ? `/api/v1/mail/labels?account_id=${encodeURIComponent(scope)}`
        : "/api/v1/mail/labels";
    const payload = await apiJson<
      { labels?: Record<string, unknown>[] } | Record<string, unknown>[]
    >(url, { method: "GET", cache: "no-store" }, "Unable to load mail labels.");
    const rawLabels = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.labels)
        ? payload.labels
        : [];
    return rawLabels.map(normalizeMailLabel);
  });
}

export async function getMailCounts(
  accountId?: string
): Promise<MailFolderCounts> {
  const scope = accountId && accountId !== "all" ? accountId : "all";
  return cachedMailGet(`counts:${scope}`, MAIL_COUNTS_TTL_MS, async () => {
    const labels = await getMailLabels(accountId);
    const folders: MailFolderCounts["folders"] = {};
    const categories: MailFolderCounts["categories"] = {};
    for (const label of labels) {
      const rawRecord = label as MailLabel & {
        threads_unread?: number;
        threads_total?: number;
        messages_unread?: number;
        messages_total?: number;
      };
      const unread = Number(
        rawRecord.threads_unread ??
          rawRecord.unread_count ??
          rawRecord.messages_unread ??
          0
      );
      const total = Number(
        rawRecord.threads_total ??
          rawRecord.total_count ??
          rawRecord.messages_total ??
          0
      );
      const key = label.name.toLowerCase();
      const prevFolder = folders[key] ?? { total: 0, unread: 0 };
      folders[key] = {
        total: prevFolder.total + total,
        unread: prevFolder.unread + unread,
      };
      if (key === "draft") {
        const prevDrafts = folders.drafts ?? { total: 0, unread: 0 };
        folders.drafts = {
          total: prevDrafts.total + total,
          unread: prevDrafts.unread + unread,
        };
      }
      const prevCategory = categories[label.name] ?? { total: 0, unread: 0 };
      categories[label.name] = {
        total: prevCategory.total + total,
        unread: prevCategory.unread + unread,
      };
    }
    return { folders, categories };
  });
}

export async function getMailThread(
  threadId: string
): Promise<MailThreadDetail> {
  return cachedMailGet(
    `thread:${threadId}`,
    MAIL_THREAD_DETAIL_TTL_MS,
    async () => {
      const payload = await apiJson<
        | {
            thread?: Record<string, unknown>;
            messages?: Record<string, unknown>[];
          }
        | Record<string, unknown>
      >(
        `/api/v1/mail/threads/${encodeURIComponent(threadId)}`,
        { method: "GET", cache: "no-store" },
        "Unable to load conversation thread."
      );

      if (
        payload &&
        typeof payload === "object" &&
        "thread" in payload &&
        payload.thread
      ) {
        const summary = normalizeThreadSummary(
          payload.thread as Record<string, unknown>
        );
        const messages = Array.isArray(payload.messages)
          ? (payload.messages as Record<string, unknown>[]).map(
              normalizeMailMessage
            )
          : [];
        return {
          ...summary,
          messages,
        };
      }

      const raw = payload as Record<string, unknown>;
      const summary = normalizeThreadSummary(raw);
      const messages = Array.isArray(raw.messages)
        ? (raw.messages as Record<string, unknown>[]).map(normalizeMailMessage)
        : [];
      return {
        ...summary,
        messages,
      };
    }
  );
}

export async function batchMutateMailThreads(
  input: BatchThreadMutationInput
): Promise<{ ok: boolean; updated_count: number }> {
  const result = await apiJson<{ ok: boolean; updated_count: number }>(
    "/api/v1/mail/threads/batch",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        thread_ids: input.thread_ids,
        action: normalizeBackendThreadAction(input.action),
        ...(input.label_id ? { label_id: input.label_id } : {}),
        ...(input.snoozed_until ? { snooze_until: input.snoozed_until } : {}),
      }),
    },
    "Unable to update selected conversations."
  );
  mailApiCache.invalidatePrefix("threads:");
  mailApiCache.invalidatePrefix("labels:");
  mailApiCache.invalidatePrefix("counts:");
  for (const tid of input.thread_ids) {
    mailApiCache.invalidate(`thread:${tid}`);
  }
  return result;
}

export async function mutateMailThread(
  threadId: string,
  input: ThreadMutationInput
): Promise<{ ok: boolean; updated_count: number }> {
  return batchMutateMailThreads({
    thread_ids: [threadId],
    action: input.action,
    label_id: input.label_id,
    snoozed_until: input.snoozed_until,
  });
}

export async function reclassifyMailThread(
  threadId: string
): Promise<MailClassification> {
  const result = await apiJson<MailClassification>(
    "/api/v1/ai/classify",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ thread_id: threadId }),
    },
    "Unable to classify conversation."
  );
  mailApiCache.invalidate(`thread:${threadId}`);
  mailApiCache.invalidatePrefix("threads:");
  return result;
}

function parseDispositionFilename(header: string | null): string | null {
  if (!header) {
    return null;
  }
  const utf8Match = /filename\*=UTF-8''([^;\n]+)/i.exec(header);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      return utf8Match[1].trim();
    }
  }
  const plainMatch = /filename="?([^";\n]+)"?/i.exec(header);
  return plainMatch?.[1]?.trim() ?? null;
}

export async function fetchAttachmentBlob(
  attachmentId: string,
  options: { inline?: boolean; signal?: AbortSignal } = {}
): Promise<{ blob: Blob; contentType: string; filename: string }> {
  const query = options.inline ? "?disposition=inline" : "";
  const response = await apiFetch(
    `/api/v1/mail/attachments/${encodeURIComponent(attachmentId)}${query}`,
    {
      method: "GET",
      signal: options.signal,
    }
  );

  if (!response.ok) {
    throw await parseApiError(response, "Unable to fetch attachment.");
  }

  const blob = await response.blob();
  const contentType =
    response.headers.get("Content-Type") ||
    blob.type ||
    "application/octet-stream";
  const filename =
    parseDispositionFilename(response.headers.get("Content-Disposition")) ||
    "attachment";

  return { blob, contentType, filename };
}

export async function fetchInlineCidBlob(
  messageId: string,
  cid: string,
  signal?: AbortSignal
): Promise<Blob> {
  const normalizedCid = cid.replace(/^cid:/i, "").replace(/^<|>$/g, "");
  const response = await apiFetch(
    `/api/v1/mail/attachments/${encodeURIComponent(normalizedCid)}?message_id=${encodeURIComponent(messageId)}`,
    {
      method: "GET",
      signal,
    }
  );

  if (!response.ok) {
    throw await parseApiError(response, "Unable to load inline image.");
  }

  return response.blob();
}

export async function uploadMailAttachment(
  file: File,
  options: {
    draftId?: string | null;
    accountId?: string | null;
    onProgress?: (percent: number) => void;
    signal?: AbortSignal;
  } = {}
): Promise<MailAttachment> {
  const formData = new FormData();
  formData.append("file", file, file.name);
  if (options.draftId) {
    formData.append("draft_id", options.draftId);
  }
  if (options.accountId) {
    formData.append("account_id", options.accountId);
  }

  options.onProgress?.(20);
  const response = await apiFetch("/api/v1/mail/attachments/upload", {
    method: "POST",
    body: formData,
    signal: options.signal,
  });

  if (!response.ok) {
    throw await parseApiError(response, `Unable to upload ${file.name}.`);
  }

  options.onProgress?.(100);
  const payload = (await safeReadJson(response)) as Record<
    string,
    unknown
  > | null;
  const raw =
    payload && "attachment" in payload && payload.attachment
      ? (payload.attachment as Record<string, unknown>)
      : (payload ?? {});
  return normalizeAttachment(raw);
}

export async function deleteMailAttachment(
  attachmentId: string
): Promise<void> {
  const response = await apiFetch(
    `/api/v1/mail/attachments/${encodeURIComponent(attachmentId)}`,
    { method: "DELETE" }
  );
  if (!response.ok) {
    throw await parseApiError(response, "Unable to remove attachment.");
  }
}

export async function listMailDrafts(accountId?: string): Promise<MailDraft[]> {
  const url =
    accountId && accountId !== "all"
      ? `/api/v1/mail/drafts?account_id=${encodeURIComponent(accountId)}`
      : "/api/v1/mail/drafts";
  const payload = await apiJson<
    | Record<string, unknown>[]
    | { drafts?: Record<string, unknown>[]; items?: Record<string, unknown>[] }
  >(url, { method: "GET", cache: "no-store" }, "Unable to load drafts.");

  const rawList = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.drafts)
      ? payload.drafts
      : Array.isArray(payload?.items)
        ? payload.items
        : [];
  return rawList.map(normalizeDraft);
}

export async function getMailDraft(draftId: string): Promise<MailDraft> {
  const drafts = await listMailDrafts();
  const match = drafts.find((d) => d.id === draftId);
  if (!match) {
    throw new ApiError("Draft not found.", {
      status: 404,
      code: "DRAFT_NOT_FOUND",
    });
  }
  return match;
}

export async function createMailDraft(
  input: SaveDraftInput
): Promise<MailDraft> {
  const payload = await apiJson<
    Record<string, unknown> | { draft?: Record<string, unknown> }
  >(
    "/api/v1/mail/drafts",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        account_id: input.account_id,
        to: input.to.map(formatAddressString),
        cc: (input.cc ?? []).map(formatAddressString),
        bcc: (input.bcc ?? []).map(formatAddressString),
        subject: input.subject,
        body_html: input.body_html,
        body_text: input.body_text,
        attachment_ids: input.attachment_ids ?? [],
        ...(input.thread_id ? { thread_id: input.thread_id } : {}),
        ...(input.in_reply_to_message_id
          ? { in_reply_to: input.in_reply_to_message_id }
          : {}),
      }),
    },
    "Unable to create draft."
  );

  const raw =
    payload && "draft" in payload && payload.draft
      ? (payload.draft as Record<string, unknown>)
      : (payload as Record<string, unknown>);
  mailApiCache.invalidatePrefix("threads:");
  mailApiCache.invalidatePrefix("labels:");
  mailApiCache.invalidatePrefix("counts:");
  return normalizeDraft(raw);
}

export async function updateMailDraft(
  draftId: string,
  input: SaveDraftInput
): Promise<MailDraft> {
  const payload = await apiJson<
    Record<string, unknown> | { draft?: Record<string, unknown> }
  >(
    `/api/v1/mail/drafts/${encodeURIComponent(draftId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        expected_revision: Math.max(1, input.revision ?? 1),
        to: input.to.map(formatAddressString),
        cc: (input.cc ?? []).map(formatAddressString),
        bcc: (input.bcc ?? []).map(formatAddressString),
        subject: input.subject,
        body_html: input.body_html,
        body_text: input.body_text,
        attachment_ids: input.attachment_ids ?? [],
      }),
    },
    "Unable to save draft."
  );

  const raw =
    payload && "draft" in payload && payload.draft
      ? (payload.draft as Record<string, unknown>)
      : (payload as Record<string, unknown>);
  mailApiCache.invalidatePrefix("threads:");
  return normalizeDraft(raw);
}

export async function deleteMailDraft(draftId: string): Promise<void> {
  const response = await apiFetch(
    `/api/v1/mail/drafts/${encodeURIComponent(draftId)}`,
    { method: "DELETE" }
  );
  if (!response.ok) {
    throw await parseApiError(response, "Unable to discard draft.");
  }
  mailApiCache.invalidatePrefix("threads:");
  mailApiCache.invalidatePrefix("labels:");
  mailApiCache.invalidatePrefix("counts:");
}

export async function sendMailMessage(
  input: SendMailInput
): Promise<SendMailResponse> {
  const payload = await apiJson<
    Record<string, unknown> | { send_job?: Record<string, unknown> }
  >(
    "/api/v1/mail/send",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": input.idempotency_key,
      },
      body: JSON.stringify({
        account_id: input.account_id,
        ...(input.draft_id ? { draft_id: input.draft_id } : {}),
        to: input.to.map(formatAddressString),
        cc: (input.cc ?? []).map(formatAddressString),
        bcc: (input.bcc ?? []).map(formatAddressString),
        subject: input.subject,
        body_html: input.body_html,
        body_text: input.body_text,
        attachment_ids: input.attachment_ids ?? [],
        ...(input.thread_id ? { thread_id: input.thread_id } : {}),
        ...(input.in_reply_to_message_id
          ? { in_reply_to: input.in_reply_to_message_id }
          : {}),
        ...(input.scheduled_at ? { scheduled_at: input.scheduled_at } : {}),
      }),
    },
    "Unable to send message."
  );

  const raw =
    payload && "send_job" in payload && payload.send_job
      ? (payload.send_job as Record<string, unknown>)
      : (payload as Record<string, unknown>);
  const resolvedThreadId =
    typeof raw.thread_id === "string"
      ? raw.thread_id
      : (input.thread_id ?? null);
  mailApiCache.invalidatePrefix("threads:");
  mailApiCache.invalidatePrefix("labels:");
  mailApiCache.invalidatePrefix("counts:");
  if (resolvedThreadId) {
    mailApiCache.invalidate(`thread:${resolvedThreadId}`);
  }
  return {
    id: String(raw.id ?? raw.job_id ?? ""),
    status: String(raw.status ?? "queued"),
    thread_id: typeof raw.thread_id === "string" ? raw.thread_id : null,
    message_id:
      typeof raw.gmail_message_id === "string" ? raw.gmail_message_id : null,
    scheduled_at:
      typeof raw.scheduled_at === "string" ? raw.scheduled_at : null,
  };
}

export async function listScheduledMessages(
  accountId?: string,
  signal?: AbortSignal
): Promise<ScheduledMessage[]> {
  const search = new URLSearchParams({
    status: "scheduled,reconciling,delivery_unknown",
  });
  if (accountId && accountId !== "all") {
    search.set("account_id", accountId);
  }
  const payload = await apiJson<
    | Record<string, unknown>[]
    | {
        send_jobs?: Record<string, unknown>[];
        items?: Record<string, unknown>[];
      }
  >(
    `/api/v1/mail/send-jobs?${search.toString()}`,
    { method: "GET", cache: "no-store", signal },
    "Unable to load scheduled messages."
  );

  const rawList = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.send_jobs)
      ? payload.send_jobs
      : Array.isArray(payload?.items)
        ? payload.items
        : [];
  return rawList.map((job) => {
    const content = (job.command ?? job.payload ?? job) as Record<
      string,
      unknown
    >;
    return {
      id: String(job.id ?? job.job_id ?? ""),
      account_id: String(job.mailbox_account_id ?? job.account_id ?? ""),
      to: normalizeEmailAddressList(content.to),
      subject: String(content.subject ?? ""),
      scheduled_at: String(
        job.scheduled_at ?? job.send_at ?? job.send_after ?? ""
      ),
      status: String(job.status ?? "scheduled"),
    };
  });
}

export async function cancelScheduledMessage(
  scheduledId: string
): Promise<void> {
  const response = await apiFetch(
    `/api/v1/mail/send-jobs/${encodeURIComponent(scheduledId)}/cancel`,
    { method: "POST" }
  );
  if (!response.ok) {
    throw await parseApiError(response, "Unable to cancel scheduled send.");
  }
  mailApiCache.invalidatePrefix("threads:");
}

export async function getMailPreferences(): Promise<MailPreferences> {
  return cachedMailGet("preferences", MAIL_PREFERENCES_TTL_MS, async () => {
    const payload = await apiJson<
      Record<string, unknown> | { preferences?: Record<string, unknown> }
    >(
      "/api/v1/mail/preferences",
      { method: "GET", cache: "no-store" },
      "Unable to load workspace mail preferences."
    );
    const raw =
      payload && "preferences" in payload && payload.preferences
        ? (payload.preferences as Record<string, unknown>)
        : (payload as Record<string, unknown>);
    return {
      timezone:
        typeof raw.timezone === "string"
          ? raw.timezone
          : Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      block_remote_images:
        raw.block_remote_images === undefined
          ? true
          : Boolean(raw.block_remote_images),
      ai_consent_granted: Boolean(raw.ai_consent_granted),
      ai_auto_classify:
        raw.ai_auto_classify === undefined
          ? true
          : Boolean(raw.ai_auto_classify),
      ai_auto_summarize: Boolean(raw.ai_auto_summarize),
      ai_confidence_threshold:
        typeof raw.ai_confidence_threshold === "number"
          ? raw.ai_confidence_threshold
          : undefined,
      undo_send_seconds:
        typeof raw.undo_send_seconds === "number"
          ? raw.undo_send_seconds
          : undefined,
      default_account_id:
        typeof raw.default_account_id === "string"
          ? raw.default_account_id
          : null,
      signature: typeof raw.signature === "string" ? raw.signature : null,
      density:
        raw.density === "compact" || raw.density === "comfortable"
          ? raw.density
          : "comfortable",
    };
  });
}

export async function updateMailPreferences(
  patch: Partial<MailPreferences>
): Promise<MailPreferences> {
  const body: Record<string, unknown> = {};
  if (patch.ai_consent_granted !== undefined) {
    body.ai_consent_granted = patch.ai_consent_granted;
  }
  if (patch.undo_send_seconds !== undefined) {
    body.undo_send_seconds = patch.undo_send_seconds;
  }
  if (patch.block_remote_images !== undefined) {
    body.block_remote_images = patch.block_remote_images;
  }
  if (patch.signature !== undefined) {
    body.signature = patch.signature;
  }
  if (patch.density !== undefined) {
    body.density = patch.density;
  }
  if (patch.default_account_id !== undefined) {
    body.default_account_id = patch.default_account_id;
  }

  const payload = await apiJson<
    Record<string, unknown> | { preferences?: Record<string, unknown> }
  >(
    "/api/v1/mail/preferences",
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    "Unable to save mail preferences."
  );
  mailApiCache.invalidate("preferences");

  const raw =
    payload && "preferences" in payload && payload.preferences
      ? (payload.preferences as Record<string, unknown>)
      : (payload as Record<string, unknown>);
  return {
    timezone:
      patch.timezone ??
      (typeof raw.timezone === "string"
        ? raw.timezone
        : Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"),
    block_remote_images:
      raw.block_remote_images === undefined
        ? true
        : Boolean(raw.block_remote_images),
    ai_consent_granted: Boolean(raw.ai_consent_granted),
    ai_auto_classify: true,
    ai_auto_summarize: false,
    undo_send_seconds:
      typeof raw.undo_send_seconds === "number"
        ? raw.undo_send_seconds
        : undefined,
    default_account_id:
      typeof raw.default_account_id === "string"
        ? raw.default_account_id
        : null,
    signature: typeof raw.signature === "string" ? raw.signature : null,
    density:
      raw.density === "compact" || raw.density === "comfortable"
        ? raw.density
        : "comfortable",
  };
}

export async function summarizeMailThread(
  threadId: string,
  options: { subject?: string; include_attachment_ids?: string[] } = {}
): Promise<AiThreadSummary> {
  const payload = await apiJson<{ summary?: string }>(
    "/api/v1/ai/summarize",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        thread_id: threadId,
        ...(options.subject ? { subject: options.subject } : {}),
        ...(options.include_attachment_ids?.length
          ? { include_attachment_ids: options.include_attachment_ids }
          : {}),
      }),
    },
    "Unable to summarize conversation."
  );
  mailApiCache.invalidate(`thread:${threadId}`);

  return {
    thread_id: threadId,
    summary: String(payload?.summary ?? ""),
    generated_at: new Date().toISOString(),
  };
}

export async function generateAiCompose(
  input: AiComposeInput
): Promise<AiComposeResponse> {
  if (input.action === "rewrite" || input.action === "tone") {
    const payload = await apiJson<{ rewritten_text?: string }>(
      "/api/v1/ai/rewrite",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject: input.subject ?? "",
          draft_text: input.current_text ?? "",
          tone: input.tone ?? "concise",
          instructions: input.prompt ?? "",
        }),
      },
      "Unable to rewrite draft with AI."
    );
    return {
      body_text: String(payload?.rewritten_text ?? ""),
    };
  }

  const payload = await apiJson<{ draft_text?: string }>(
    "/api/v1/ai/draft",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(input.thread_id ? { thread_id: input.thread_id } : {}),
        subject: input.subject ?? "",
        instructions: input.prompt ?? "",
        tone: input.tone ?? "professional",
      }),
    },
    "Unable to generate AI draft."
  );
  return {
    body_text: String(payload?.draft_text ?? ""),
  };
}

export interface SubscribeMailEventsOptions {
  accountId?: string | null;
  onEvent: (event: MailSseEvent) => void;
  onStatusChange?: (
    status: "connecting" | "open" | "reconnecting" | "disconnected"
  ) => void;
  onError?: (error: unknown) => void;
  maxRetries?: number;
}

function parseSseFrame(
  rawBlock: string
): { eventName?: string; id?: string; data: string } | null {
  const lines = rawBlock.split(/\r?\n/);
  let eventName: string | undefined;
  let id: string | undefined;
  const dataLines: string[] = [];

  for (const line of lines) {
    if (!line || line.startsWith(":")) {
      continue;
    }
    const colonIdx = line.indexOf(":");
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
    const rawValue = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
    const value = rawValue.startsWith(" ") ? rawValue.slice(1) : rawValue;

    if (field === "event") {
      eventName = value;
    } else if (field === "id") {
      id = value;
    } else if (field === "data") {
      dataLines.push(value);
    }
  }

  if (dataLines.length === 0 && !eventName) {
    return null;
  }

  return {
    eventName,
    id,
    data: dataLines.join("\n"),
  };
}

/**
 * Authenticated fetch-based Server-Sent Events client for /api/v1/mail/events.
 * Sends Authorization: Bearer + workspace/org headers (never tokens in URL query).
 */
export function subscribeMailEvents(
  options: SubscribeMailEventsOptions
): () => void {
  let closed = false;
  let activeController: AbortController | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let lastEventId: string | undefined;
  let retryAttempt = 0;

  const maxRetries = options.maxRetries ?? 12;

  const scheduleReconnect = () => {
    if (closed || retryAttempt >= maxRetries) {
      options.onStatusChange?.("disconnected");
      return;
    }
    const baseDelayMs = Math.min(30_000, 1000 * 2 ** retryAttempt);
    const jitterMs = Math.floor(Math.random() * 500);
    retryAttempt += 1;
    options.onStatusChange?.("reconnecting");
    reconnectTimer = setTimeout(() => {
      void connect();
    }, baseDelayMs + jitterMs);
  };

  const connect = async () => {
    if (closed) {
      return;
    }

    activeController = new AbortController();
    options.onStatusChange?.(
      retryAttempt === 0 ? "connecting" : "reconnecting"
    );

    const url =
      options.accountId && options.accountId !== "all"
        ? `/api/v1/mail/events?account_id=${encodeURIComponent(options.accountId)}`
        : "/api/v1/mail/events";

    try {
      const headers: Record<string, string> = {
        Accept: "text/event-stream",
        "Cache-Control": "no-cache",
      };
      if (lastEventId) {
        headers["Last-Event-ID"] = lastEventId;
      }

      const response = await apiFetch(url, {
        method: "GET",
        headers,
        cache: "no-store",
        signal: activeController.signal,
      });

      if (!response.ok || !response.body) {
        throw await parseApiError(response, "Mail event stream unavailable.");
      }

      retryAttempt = 0;
      options.onStatusChange?.("open");

      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";

      while (!closed) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        buffer += decoder.decode(value, { stream: true });

        let boundaryIndex = buffer.search(/\r?\n\r?\n/);
        while (boundaryIndex !== -1) {
          const rawBlock = buffer.slice(0, boundaryIndex);
          const sepMatch = /^\r?\n\r?\n/.exec(buffer.slice(boundaryIndex));
          buffer = buffer.slice(
            boundaryIndex + (sepMatch ? sepMatch[0].length : 2)
          );

          const frame = parseSseFrame(rawBlock);
          if (frame) {
            if (frame.id) {
              lastEventId = frame.id;
            }
            if (frame.data) {
              try {
                const parsed = JSON.parse(frame.data) as Record<
                  string,
                  unknown
                >;
                const eventPayload: MailSseEvent = {
                  ...parsed,
                  type:
                    typeof parsed.type === "string"
                      ? parsed.type
                      : (frame.eventName ?? "message"),
                };
                options.onEvent(eventPayload);
              } catch {
                options.onEvent({
                  type: frame.eventName ?? "message",
                  data: { raw: frame.data },
                });
              }
            } else if (frame.eventName) {
              options.onEvent({ type: frame.eventName });
            }
          }

          boundaryIndex = buffer.search(/\r?\n\r?\n/);
        }
      }

      if (!closed) {
        scheduleReconnect();
      }
    } catch (error) {
      if (closed) {
        return;
      }
      options.onError?.(error);
      scheduleReconnect();
    }
  };

  void connect();

  return () => {
    closed = true;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
    options.onStatusChange?.("disconnected");
  };
}
