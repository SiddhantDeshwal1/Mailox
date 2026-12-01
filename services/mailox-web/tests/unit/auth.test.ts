import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DemoAuthAdapter,
  timingSafeEqualStrings,
} from "@/lib/auth/demo-adapter";
import {
  SESSION_COOKIE_NAME,
  createSessionToken,
  verifySessionToken,
} from "@/lib/auth/session";
import type { AuthUser } from "@/lib/auth/types";
import { AuthConfigError, getServerAuthConfig } from "@/lib/env/server";

const TEST_SECRET = "test-session-secret-at-least-32-chars";
const TEST_USER: AuthUser = {
  id: "demo-user",
  email: "demo@mailox.local",
  name: "Mailox Demo",
  role: "demo",
};

describe("session tokens and demo auth adapter", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("exposes a non-empty session cookie name", () => {
    expect(SESSION_COOKIE_NAME).toBe("mailox_session");
  });

  it("round-trips createSessionToken and verifySessionToken with user and timestamps", async () => {
    const token = await createSessionToken(TEST_USER, TEST_SECRET, 3600);
    const verified = await verifySessionToken(token, TEST_SECRET);

    expect(verified).not.toBeNull();
    expect(verified?.user).toEqual(TEST_USER);
    expect(typeof verified?.issuedAt).toBe("number");
    expect(typeof verified?.expiresAt).toBe("number");
    expect(verified!.expiresAt - verified!.issuedAt).toBe(3600);
  });

  it("returns null for a tampered token", async () => {
    const token = await createSessionToken(TEST_USER, TEST_SECRET, 3600);
    const [payload, signature] = token.split(".");
    const tamperedPayload = `${payload.slice(0, -1)}${payload.endsWith("A") ? "B" : "A"}`;
    const tamperedToken = `${tamperedPayload}.${signature}`;

    const verified = await verifySessionToken(tamperedToken, TEST_SECRET);
    expect(verified).toBeNull();
  });

  it("returns null when verified with the wrong secret", async () => {
    const token = await createSessionToken(TEST_USER, TEST_SECRET, 3600);
    const verified = await verifySessionToken(
      token,
      "different-secret-that-does-not-match-32"
    );

    expect(verified).toBeNull();
  });

  it("returns null for an expired token", async () => {
    const token = await createSessionToken(TEST_USER, TEST_SECRET, -10);
    const verified = await verifySessionToken(token, TEST_SECRET);

    expect(verified).toBeNull();
  });

  it("compares strings reliably with timingSafeEqualStrings", async () => {
    expect(await timingSafeEqualStrings("alpha-secret", "alpha-secret")).toBe(
      true
    );
    expect(await timingSafeEqualStrings("alpha-secret", "beta-secret")).toBe(
      false
    );
    expect(await timingSafeEqualStrings("short", "much-longer-string")).toBe(
      false
    );
  });

  it("DemoAuthAdapter.login succeeds with valid credentials including case-insensitive email", async () => {
    vi.stubEnv("AUTH_SESSION_SECRET", TEST_SECRET);
    vi.stubEnv("DEMO_LOGIN_EMAIL", "demo@mailox.local");
    vi.stubEnv("DEMO_LOGIN_PASSWORD", "correct-horse-battery");

    const adapter = new DemoAuthAdapter();

    const exactResult = await adapter.login({
      email: "demo@mailox.local",
      password: "correct-horse-battery",
    });
    expect(exactResult).toEqual({
      ok: true,
      user: {
        id: "demo-user",
        email: "demo@mailox.local",
        name: "Mailox Demo",
        role: "demo",
      },
    });

    const caseInsensitiveResult = await adapter.login({
      email: "  DEMO@Mailox.LOCAL  ",
      password: "correct-horse-battery",
    });
    expect(caseInsensitiveResult.ok).toBe(true);
    if (caseInsensitiveResult.ok) {
      expect(caseInsensitiveResult.user.email).toBe("demo@mailox.local");
    }
  });

  it("DemoAuthAdapter.login returns INVALID_CREDENTIALS on wrong password or wrong email", async () => {
    vi.stubEnv("AUTH_SESSION_SECRET", TEST_SECRET);
    vi.stubEnv("DEMO_LOGIN_EMAIL", "demo@mailox.local");
    vi.stubEnv("DEMO_LOGIN_PASSWORD", "correct-horse-battery");

    const adapter = new DemoAuthAdapter();

    const wrongPassword = await adapter.login({
      email: "demo@mailox.local",
      password: "wrong-password",
    });
    expect(wrongPassword.ok).toBe(false);
    if (!wrongPassword.ok) {
      expect(wrongPassword.code).toBe("INVALID_CREDENTIALS");
    }

    const wrongEmail = await adapter.login({
      email: "other@mailox.local",
      password: "correct-horse-battery",
    });
    expect(wrongEmail.ok).toBe(false);
    if (!wrongEmail.ok) {
      expect(wrongEmail.code).toBe("INVALID_CREDENTIALS");
    }
  });

  it("triggers CONFIG_ERROR when required env vars are missing", async () => {
    vi.stubEnv("AUTH_SESSION_SECRET", "");
    vi.stubEnv("DEMO_LOGIN_EMAIL", "");
    vi.stubEnv("DEMO_LOGIN_PASSWORD", "");

    expect(() => getServerAuthConfig()).toThrow(AuthConfigError);

    const adapter = new DemoAuthAdapter();
    const result = await adapter.login({
      email: "demo@mailox.local",
      password: "any-password",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("CONFIG_ERROR");
    }
  });
});
