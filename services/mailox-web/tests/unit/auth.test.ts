import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  DEFAULT_AUTH_CAPABILITIES,
  apiFetch,
  exchangeOAuthCode,
  fetchAuthCapabilities,
  loginWithPassword,
  logoutSession,
  refreshSession,
  resendLoginOtp,
  verifyLoginOtp,
} from "@/lib/apiClient";
import { useAuthStore } from "@/stores/authStore";

const TEST_USER = {
  id: "user-01",
  email: "owner@mailox.me",
  name: "Mailox Owner",
  role: "owner",
};

const TEST_WORKSPACE = {
  id: "ws-01",
  name: "Mailox Workspace",
  org_id: "org-01",
};

describe("authStore and hybrid apiClient", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    useAuthStore.setState({
      accessToken: null,
      user: null,
      workspace: null,
      status: "unknown",
    });
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps auth state purely in memory without touching Web Storage or JS cookies", () => {
    const localSetSpy = vi.spyOn(Storage.prototype, "setItem");

    useAuthStore.getState().setSession({
      accessToken: "jwt-token-123",
      user: TEST_USER,
      workspace: TEST_WORKSPACE,
    });

    const state = useAuthStore.getState();
    expect(state.status).toBe("authenticated");
    expect(state.accessToken).toBe("jwt-token-123");
    expect(state.user).toEqual(TEST_USER);
    expect(state.workspace).toEqual(TEST_WORKSPACE);
    expect(localSetSpy).not.toHaveBeenCalled();
    expect(document.cookie).toBe("");

    useAuthStore.getState().clearAuth();
    expect(useAuthStore.getState()).toMatchObject({
      accessToken: null,
      user: null,
      workspace: null,
      status: "unauthenticated",
    });

    localSetSpy.mockRestore();
  });

  it("coalesces concurrent refreshSession() calls onto a single POST /api/v1/auth/refresh request", async () => {
    let resolveRefresh!: (value: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveRefresh = resolve;
        })
    );

    const p1 = refreshSession();
    const p2 = refreshSession();
    const p3 = refreshSession();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/refresh",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
      })
    );

    resolveRefresh(
      new Response(
        JSON.stringify({
          access_token: "fresh-jwt-1",
          user: TEST_USER,
          workspace: TEST_WORKSPACE,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const results = await Promise.all([p1, p2, p3]);
    expect(results).toEqual([true, true, true]);
    expect(useAuthStore.getState().accessToken).toBe("fresh-jwt-1");
    expect(useAuthStore.getState().status).toBe("authenticated");
  });

  it("sets status to unauthenticated when refreshSession receives 401", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: "Invalid refresh cookie" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      })
    );

    const ok = await refreshSession();
    expect(ok).toBe(false);
    expect(useAuthStore.getState().status).toBe("unauthenticated");
    expect(useAuthStore.getState().accessToken).toBeNull();
  });

  it("apiFetch attaches auth/workspace/org headers and retries once after 401 refresh", async () => {
    useAuthStore.getState().setSession({
      accessToken: "expired-jwt",
      user: TEST_USER,
      workspace: TEST_WORKSPACE,
    });

    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: "Expired token" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: "refreshed-jwt",
            user: TEST_USER,
            workspace: TEST_WORKSPACE,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );

    const response = await apiFetch("/api/v1/messages");
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    const firstInit = fetchMock.mock.calls[0][1] as RequestInit;
    const firstHeaders = new Headers(firstInit.headers);
    expect(firstHeaders.get("Authorization")).toBe("Bearer expired-jwt");
    expect(firstHeaders.get("X-Workspace-Id")).toBe("ws-01");
    expect(firstHeaders.get("X-Org-Id")).toBe("org-01");

    expect(fetchMock.mock.calls[1][0]).toBe("/api/v1/auth/refresh");

    const retryInit = fetchMock.mock.calls[2][1] as RequestInit;
    const retryHeaders = new Headers(retryInit.headers);
    expect(retryHeaders.get("Authorization")).toBe("Bearer refreshed-jwt");
    expect(retryHeaders.get("X-Workspace-Id")).toBe("ws-01");
    expect(retryHeaders.get("X-Org-Id")).toBe("org-01");
  });

  it("fetchAuthCapabilities fails closed when capabilities endpoint errors", async () => {
    fetchMock.mockRejectedValueOnce(new Error("Network error"));
    const networkFailureResult = await fetchAuthCapabilities();
    expect(networkFailureResult).toEqual(DEFAULT_AUTH_CAPABILITIES);

    fetchMock.mockResolvedValueOnce(new Response("error", { status: 503 }));
    const serverErrorResult = await fetchAuthCapabilities();
    expect(serverErrorResult).toEqual(DEFAULT_AUTH_CAPABILITIES);

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          email_signup_enabled: true,
          google_oauth_enabled: true,
          github_oauth_enabled: false,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    const enabledResult = await fetchAuthCapabilities();
    expect(enabledResult).toEqual({
      email_signup_enabled: true,
      google_oauth_enabled: true,
      github_oauth_enabled: false,
    });
  });

  it("loginWithPassword surfaces 429 lockout with Retry-After seconds", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: "Account temporarily locked." }), {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          "Retry-After": "120",
        },
      })
    );

    await expect(
      loginWithPassword({ email: "owner@mailox.me", password: "bad" })
    ).rejects.toMatchObject({
      name: "ApiError",
      status: 429,
      code: "RATE_LIMITED",
      retryAfterSeconds: 120,
      message: "Account temporarily locked.",
    } satisfies Partial<ApiError>);
  });

  it("loginWithPassword returns authenticated session and populates authStore on direct login", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          access_token: "direct-login-jwt",
          user: TEST_USER,
          workspace: TEST_WORKSPACE,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const result = await loginWithPassword({
      email: "owner@mailox.me",
      password: "valid-password",
    });

    expect(result).toEqual({
      status: "authenticated",
      session: {
        accessToken: "direct-login-jwt",
        user: TEST_USER,
        workspace: TEST_WORKSPACE,
      },
    });
    expect(useAuthStore.getState()).toMatchObject({
      accessToken: "direct-login-jwt",
      user: TEST_USER,
      workspace: TEST_WORKSPACE,
      status: "authenticated",
    });
  });

  it("loginWithPassword returns LoginOtpChallenge without populating authStore when otp_required", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: "otp_required",
          challenge_token: "chal-password-01",
          email: "owner@mailox.me",
          auth_method: "password",
          provider: null,
          intent: "authenticate",
          resend_cooldown_seconds: 60,
          expires_in_seconds: 600,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const result = await loginWithPassword({
      email: "owner@mailox.me",
      password: "valid-password",
    });

    expect(result).toMatchObject({
      status: "otp_required",
      challengeToken: "chal-password-01",
      email: "owner@mailox.me",
      authMethod: "password",
      provider: null,
      intent: "authenticate",
      resendCooldownSeconds: 60,
      expiresInSeconds: 600,
    });
    expect(useAuthStore.getState()).toMatchObject({
      accessToken: null,
      user: null,
      workspace: null,
      status: "unknown",
    });
  });

  it("verifyLoginOtp posts challenge token and code, populates authStore, and propagates errors", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          access_token: "otp-verified-jwt",
          user: TEST_USER,
          workspace: TEST_WORKSPACE,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const session = await verifyLoginOtp({
      challengeToken: "chal-password-01",
      code: "123456",
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/login/verify",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
      })
    );
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      challenge_token: "chal-password-01",
      code: "123456",
    });
    expect(session).toEqual({
      accessToken: "otp-verified-jwt",
      user: TEST_USER,
      workspace: TEST_WORKSPACE,
    });
    expect(useAuthStore.getState()).toMatchObject({
      accessToken: "otp-verified-jwt",
      user: TEST_USER,
      workspace: TEST_WORKSPACE,
      status: "authenticated",
    });

    useAuthStore.getState().clearAuth();
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: "Invalid verification code." }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      })
    );

    await expect(
      verifyLoginOtp({ challengeToken: "chal-password-01", code: "000000" })
    ).rejects.toMatchObject({
      name: "ApiError",
      status: 400,
      message: "Invalid verification code.",
    } satisfies Partial<ApiError>);
    expect(useAuthStore.getState().accessToken).toBeNull();
  });

  it("resendLoginOtp posts challenge_token and surfaces 429 Retry-After", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          message: "Verification code resent.",
          resend_cooldown_seconds: 45,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const resendResult = await resendLoginOtp({
      challengeToken: "chal-password-01",
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/login/resend",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
      })
    );
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      challenge_token: "chal-password-01",
    });
    expect(resendResult).toMatchObject({
      resend_cooldown_seconds: 45,
    });

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ detail: "Please wait before resending." }),
        {
          status: 429,
          headers: {
            "Content-Type": "application/json",
            "Retry-After": "30",
          },
        }
      )
    );

    await expect(
      resendLoginOtp({ challengeToken: "chal-password-01" })
    ).rejects.toMatchObject({
      name: "ApiError",
      status: 429,
      code: "RATE_LIMITED",
      retryAfterSeconds: 30,
      message: "Please wait before resending.",
    } satisfies Partial<ApiError>);
  });

  it("exchangeOAuthCode returns otpChallenge without populating authStore when otp_required", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: "otp_required",
          challenge_token: "chal-google-01",
          email: "owner@gmail.com",
          auth_method: "google",
          provider: "google",
          intent: "authenticate",
          resend_cooldown_seconds: 60,
          expires_in_seconds: 600,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const challengeResult = await exchangeOAuthCode({
      code: "oauth-code-123",
      provider: "google",
      intent: "authenticate",
    });

    expect(challengeResult.session).toBeNull();
    expect(challengeResult.provider).toBe("google");
    expect(challengeResult.intent).toBe("authenticate");
    expect(challengeResult.otpChallenge).toMatchObject({
      status: "otp_required",
      challengeToken: "chal-google-01",
      email: "owner@gmail.com",
      authMethod: "google",
      provider: "google",
      intent: "authenticate",
      resendCooldownSeconds: 60,
      expiresInSeconds: 600,
    });
    expect(useAuthStore.getState()).toMatchObject({
      accessToken: null,
      status: "unknown",
    });

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          intent: "authenticate",
          provider: "google",
          linked: false,
          access_token: "oauth-direct-jwt",
          user: TEST_USER,
          workspace: TEST_WORKSPACE,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const sessionResult = await exchangeOAuthCode({
      code: "oauth-code-direct",
      provider: "google",
    });

    expect(sessionResult.otpChallenge ?? null).toBeNull();
    expect(sessionResult.session).toEqual({
      accessToken: "oauth-direct-jwt",
      user: TEST_USER,
      workspace: TEST_WORKSPACE,
    });
    expect(useAuthStore.getState()).toMatchObject({
      accessToken: "oauth-direct-jwt",
      status: "authenticated",
    });
  });

  it("logoutSession clears authStore even if logout fetch rejects", async () => {
    useAuthStore.getState().setSession({
      accessToken: "active-jwt",
      user: TEST_USER,
      workspace: TEST_WORKSPACE,
    });
    fetchMock.mockRejectedValueOnce(new Error("Offline"));

    await expect(logoutSession()).rejects.toThrow("Offline");
    expect(useAuthStore.getState()).toMatchObject({
      accessToken: null,
      user: null,
      workspace: null,
      status: "unauthenticated",
    });
  });
});
