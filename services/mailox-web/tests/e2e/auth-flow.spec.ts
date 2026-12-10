import { expect, test, type Locator, type Page } from "@playwright/test";

const TEST_EMAIL = "owner@mailox.me";

function getMobileMenuButton(page: Page): Locator {
  return page.getByRole("button", {
    name: /^(?!.*close).*(menu|navigation|open.*nav|sidebar|drawer)/i,
  });
}

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const hasOverflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth
  );
  expect(hasOverflow).toBe(false);
}

async function ensureLocatorVisible(
  page: Page,
  locator: Locator
): Promise<void> {
  if (await locator.isVisible().catch(() => false)) {
    return;
  }

  const menuButton = getMobileMenuButton(page).first();
  if (await menuButton.isVisible().catch(() => false)) {
    await menuButton.click();
  }
}

interface MockAuthState {
  authenticated: boolean;
  capabilities: {
    email_signup_enabled: boolean;
    google_oauth_enabled: boolean;
    github_oauth_enabled: boolean;
  };
  capabilitiesStatus: number;
  refreshCalls: number;
  exchangeCalls: number;
  loginVerifyCalls: number;
  loginResendCalls: number;
  lastLoginChallengeToken: string | null;
  loginOtpRequired: boolean;
  oauthOtpRequired: boolean;
  loginResendCooldownSeconds: number;
  hasPassword: boolean;
  identities: Array<{ provider: string; email: string; connected: boolean }>;
}

async function installAuthRoutes(
  page: Page,
  initial: Partial<MockAuthState> = {}
): Promise<MockAuthState> {
  const state: MockAuthState = {
    authenticated: false,
    capabilities: {
      email_signup_enabled: true,
      google_oauth_enabled: true,
      github_oauth_enabled: true,
    },
    capabilitiesStatus: 200,
    refreshCalls: 0,
    exchangeCalls: 0,
    loginVerifyCalls: 0,
    loginResendCalls: 0,
    lastLoginChallengeToken: null,
    loginOtpRequired: false,
    oauthOtpRequired: false,
    loginResendCooldownSeconds: 60,
    hasPassword: true,
    identities: [
      { provider: "google", email: "owner@gmail.com", connected: true },
    ],
    ...initial,
  };

  await page.route("**/api/v1/auth/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;
    const method = request.method();

    if (pathname === "/api/v1/auth/capabilities" && method === "GET") {
      if (state.capabilitiesStatus !== 200) {
        await route.fulfill({
          status: state.capabilitiesStatus,
          contentType: "application/json",
          body: JSON.stringify({ detail: "Unavailable" }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(state.capabilities),
      });
      return;
    }

    if (pathname === "/api/v1/auth/refresh" && method === "POST") {
      state.refreshCalls += 1;
      if (!state.authenticated) {
        await route.fulfill({
          status: 401,
          contentType: "application/json",
          body: JSON.stringify({ detail: "No valid refresh session" }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          access_token: "e2e-refreshed-jwt",
          user: { id: "u-e2e", email: TEST_EMAIL, role: "owner" },
          workspace: {
            id: "ws-e2e",
            name: "Mailox Workspace",
            org_id: "org-e2e",
          },
        }),
      });
      return;
    }

    if (pathname === "/api/v1/auth/login" && method === "POST") {
      const body = request.postDataJSON() as {
        email?: string;
        password?: string;
      };
      if (body.password === "LockedPassword!1") {
        await route.fulfill({
          status: 429,
          headers: { "Retry-After": "900" },
          contentType: "application/json",
          body: JSON.stringify({ detail: "Too many failed sign-in attempts." }),
        });
        return;
      }
      if (body.email !== TEST_EMAIL || body.password !== "MailoxSecret!2026") {
        await route.fulfill({
          status: 401,
          contentType: "application/json",
          body: JSON.stringify({ detail: "Invalid email or password." }),
        });
        return;
      }
      if (state.loginOtpRequired) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            status: "otp_required",
            challenge_token: "e2e-login-chal-1",
            email: TEST_EMAIL,
            auth_method: "password",
            provider: null,
            intent: "authenticate",
            resend_cooldown_seconds: state.loginResendCooldownSeconds,
            expires_in_seconds: 600,
          }),
        });
        return;
      }
      state.authenticated = true;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          access_token: "e2e-login-jwt",
          user: { id: "u-e2e", email: TEST_EMAIL, role: "owner" },
          workspace: {
            id: "ws-e2e",
            name: "Mailox Workspace",
            org_id: "org-e2e",
          },
        }),
      });
      return;
    }

    if (pathname === "/api/v1/auth/login/verify" && method === "POST") {
      state.loginVerifyCalls += 1;
      const body = request.postDataJSON() as {
        challenge_token?: string;
        code?: string;
      };
      state.lastLoginChallengeToken = body.challenge_token ?? null;
      if (!body.challenge_token || body.code !== "654321") {
        await route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({
            detail: "Invalid or expired verification code.",
          }),
        });
        return;
      }
      state.authenticated = true;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          access_token: "e2e-login-otp-jwt",
          user: { id: "u-e2e", email: TEST_EMAIL, role: "owner" },
          workspace: {
            id: "ws-e2e",
            name: "Mailox Workspace",
            org_id: "org-e2e",
          },
        }),
      });
      return;
    }

    if (pathname === "/api/v1/auth/login/resend" && method === "POST") {
      state.loginResendCalls += 1;
      const body = request.postDataJSON() as { challenge_token?: string };
      state.lastLoginChallengeToken = body.challenge_token ?? null;
      if (!body.challenge_token) {
        await route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({ detail: "Invalid challenge token." }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          message: "Verification code resent.",
          resend_cooldown_seconds: 45,
        }),
      });
      return;
    }

    if (pathname === "/api/v1/auth/signup/start" && method === "POST") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ resend_cooldown_seconds: 60 }),
      });
      return;
    }

    if (pathname === "/api/v1/auth/signup/verify" && method === "POST") {
      const body = request.postDataJSON() as { email?: string; code?: string };
      if (body.code !== "654321") {
        await route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({ detail: "Invalid verification code." }),
        });
        return;
      }
      state.authenticated = true;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          access_token: "e2e-signup-jwt",
          user: { id: "u-new", email: body.email || TEST_EMAIL, role: "user" },
          workspace: {
            id: "ws-new",
            name: "Personal Workspace",
            org_id: "org-new",
          },
        }),
      });
      return;
    }

    if (pathname === "/api/v1/auth/oauth/exchange" && method === "POST") {
      state.exchangeCalls += 1;
      const body = request.postDataJSON() as {
        code?: string;
        provider?: string;
        intent?: string;
      };
      if (body.code === "collision-code") {
        await route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({
            code: "email_collision",
            detail: "Email belongs to an existing account.",
          }),
        });
        return;
      }
      if (state.oauthOtpRequired && body.intent !== "link") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            status: "otp_required",
            challenge_token: "e2e-oauth-chal-1",
            email: TEST_EMAIL,
            auth_method: body.provider || "google",
            provider: body.provider || "google",
            intent: body.intent || "authenticate",
            resend_cooldown_seconds: state.loginResendCooldownSeconds,
            expires_in_seconds: 600,
          }),
        });
        return;
      }
      state.authenticated = true;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          intent: body.intent || "login",
          provider: body.provider || "google",
          linked: body.intent === "link",
          access_token: "e2e-oauth-jwt",
          user: { id: "u-e2e", email: TEST_EMAIL, role: "owner" },
          workspace: {
            id: "ws-e2e",
            name: "Mailox Workspace",
            org_id: "org-e2e",
          },
        }),
      });
      return;
    }

    if (pathname === "/api/v1/auth/identities" && method === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          has_password: state.hasPassword,
          identities: state.identities,
        }),
      });
      return;
    }

    if (
      pathname.startsWith("/api/v1/auth/identities/") &&
      method === "DELETE"
    ) {
      const provider = pathname.split("/").pop() || "";
      const total = (state.hasPassword ? 1 : 0) + state.identities.length;
      if (total <= 1) {
        await route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({
            code: "LAST_SIGN_IN_METHOD",
            detail: "Cannot disconnect your last sign-in method.",
          }),
        });
        return;
      }
      state.identities = state.identities.filter(
        (item) => item.provider !== provider
      );
      await route.fulfill({ status: 204, body: "" });
      return;
    }

    if (pathname === "/api/v1/auth/logout" && method === "POST") {
      state.authenticated = false;
      await route.fulfill({ status: 200, body: JSON.stringify({ ok: true }) });
      return;
    }

    await route.fulfill({ status: 404, body: "{}" });
  });

  return state;
}

test.describe("mailox-web hybrid authentication and inbox flow", () => {
  test("GET /api/health returns 200 and service status payload", async ({
    request,
  }) => {
    const response = await request.get("/api/health");
    expect(response.status()).toBe(200);

    const payload = await response.json();
    expect(payload).toMatchObject({
      status: "ok",
      service: "mailox-web",
    });
  });

  test("landing page stays public and protected routes redirect to login with next param", async ({
    page,
  }) => {
    await installAuthRoutes(page);

    await page.goto("/");
    await expect(page).toHaveURL(/\/$/);
    await expect(
      page.getByRole("heading", {
        name: /an inbox that sorts itself before you open it/i,
      })
    ).toBeVisible();

    await page.goto("/inbox");
    await expect(page).toHaveURL(/\/login\?next=%2Finbox/);

    await page.goto("/settings");
    await expect(page).toHaveURL(/\/login\?next=%2Fsettings/);
  });

  test("capabilities fail closed when /api/v1/auth/capabilities fails or disables providers", async ({
    page,
  }) => {
    await installAuthRoutes(page, { capabilitiesStatus: 503 });

    await page.goto("/login");
    await expect(
      page.getByText(/new email registration is currently disabled/i)
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: /create an account/i })
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /continue with google/i })
    ).toHaveCount(0);

    await page.goto("/signup");
    await expect(
      page.getByText(/email registration is currently unavailable/i)
    ).toBeVisible();
  });

  test("login form validates inputs, handles 401 and 429 lockout, and displays enabled capabilities", async ({
    page,
  }) => {
    await installAuthRoutes(page);

    await page.goto("/login");

    await expect(
      page.getByRole("link", { name: /create an account/i })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /continue with google/i })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /continue with github/i })
    ).toBeVisible();

    await page.getByRole("button", { name: /^sign in$/i }).click();
    await expect(
      page.getByText(/please enter a valid email address/i)
    ).toBeVisible();

    await page.getByLabel(/email/i).fill(TEST_EMAIL);
    await page.getByLabel(/^password/i).fill("WrongPassword!999");
    await page.getByRole("button", { name: /^sign in$/i }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: /invalid email or password/i })
    ).toBeVisible();

    await page.getByLabel(/^password/i).fill("LockedPassword!1");
    await page.getByRole("button", { name: /^sign in$/i }).click();
    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: /too many failed sign-in attempts.*900s/i })
    ).toBeVisible();
  });

  test("full flow: login, reload single-flight refresh, category filter, detail view, mobile drawer, and logout", async ({
    page,
  }) => {
    const authState = await installAuthRoutes(page);

    await page.goto("/login");
    await page.getByLabel(/email/i).fill(TEST_EMAIL);
    await page.getByLabel(/^password/i).fill("MailoxSecret!2026");
    await page.getByRole("button", { name: /^sign in$/i }).click();

    await expect(page).toHaveURL(/\/inbox$/);
    await expect(
      page.getByRole("heading", { name: /all mail|inbox/i }).first()
    ).toBeVisible();

    const userEmailText = page
      .getByText(TEST_EMAIL)
      .filter({ visible: true })
      .first();
    await ensureLocatorVisible(page, userEmailText);
    await expect(userEmailText).toBeVisible();

    const closeDrawerButton = page.getByRole("button", {
      name: /close navigation/i,
    });
    if (
      await closeDrawerButton
        .first()
        .isVisible()
        .catch(() => false)
    ) {
      await closeDrawerButton.first().click();
    }

    // Reload wipes in-memory Zustand store and triggers single-flight /api/v1/auth/refresh
    const callsBeforeReload = authState.refreshCalls;
    await page.reload();
    await expect(page).toHaveURL(/\/inbox$/);
    await expect(
      page.getByRole("heading", { name: /all mail|inbox/i }).first()
    ).toBeVisible();
    expect(authState.refreshCalls - callsBeforeReload).toBe(1);

    // Filter by Finance category
    const financeFilter = page
      .getByRole("button", { name: /^finance\b/i })
      .filter({ visible: true })
      .first();
    await ensureLocatorVisible(page, financeFilter);
    await financeFilter.click();

    if (
      await closeDrawerButton
        .first()
        .isVisible()
        .catch(() => false)
    ) {
      await closeDrawerButton.first().click();
    }

    // Open full email detail view
    const emailLinks = page.locator('a[href^="/inbox/"]');
    await emailLinks.first().click();
    await expect(page).toHaveURL(/\/inbox\/[^/]+/);
    await expect(page.getByRole("main")).toBeVisible();

    // Mobile drawer + zero horizontal overflow
    const previousViewport = page.viewportSize();
    if (!previousViewport || previousViewport.width >= 768) {
      await page.setViewportSize({ width: 390, height: 844 });
    }

    await page.goto("/inbox");
    await expect(page).toHaveURL(/\/inbox$/);
    await assertNoHorizontalOverflow(page);

    const mobileMenuButton = getMobileMenuButton(page).first();
    await expect(mobileMenuButton).toBeVisible();
    await mobileMenuButton.click();

    await expect(
      page.getByRole("dialog", { name: /category navigation drawer/i })
    ).toBeVisible();
    await assertNoHorizontalOverflow(page);

    // Sign out clears store + refresh session
    const signOutButton = page
      .getByRole("button", { name: /sign out/i })
      .filter({ visible: true })
      .first();
    await signOutButton.click();

    await expect(page).toHaveURL(/\/login/);

    await page.goto("/inbox");
    await expect(page).toHaveURL(/\/login\?next=%2Finbox/);
  });

  test("OTP signup flow creates session and enters /inbox", async ({
    page,
  }) => {
    await installAuthRoutes(page);

    await page.goto("/signup");
    await page.getByLabel(/email address/i).fill("newuser@mailox.me");
    await page.getByLabel(/^password$/i).fill("SecurePass123!");
    await page.getByLabel(/confirm password/i).fill("SecurePass123!");
    await page.getByRole("button", { name: /create account/i }).click();

    await expect(page.getByLabel(/verification code/i)).toBeVisible();
    await expect(
      page.getByRole("button", { name: /resend code in \d+s/i })
    ).toBeDisabled();

    await page.getByLabel(/verification code/i).fill("654321");
    await page.getByRole("button", { name: /verify & open inbox/i }).click();

    await expect(page).toHaveURL(/\/inbox$/);
    await expect(
      page.getByRole("heading", { name: /all mail|inbox/i }).first()
    ).toBeVisible();
  });

  test("OAuth callback handles email_collision and exchanges code into /inbox or /settings", async ({
    page,
  }) => {
    const authState = await installAuthRoutes(page);

    await page.goto("/auth/callback?error=email_collision&provider=google");
    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: /account email already exists/i })
    ).toBeVisible();

    await page.goto("/auth/callback?code=oauth-code-1&provider=google");
    await expect(page).toHaveURL(/\/inbox$/);
    expect(authState.exchangeCalls).toBe(1);

    await page.goto(
      "/auth/callback?code=oauth-link-2&provider=github&intent=link"
    );
    await expect(page).toHaveURL(/\/settings\?connected=github/);
    await expect(
      page.getByText(/github account connected to your mailox profile/i)
    ).toBeVisible();
  });

  test("Connected accounts modal enforces LAST_SIGN_IN_METHOD guard and disconnects when safe", async ({
    page,
  }) => {
    const authState = await installAuthRoutes(page, {
      authenticated: true,
      hasPassword: false,
      identities: [
        { provider: "google", email: "sole@gmail.com", connected: true },
      ],
    });

    await page.goto("/settings");
    await page
      .getByRole("button", { name: /manage connected accounts/i })
      .click();

    const dialog = page.getByRole("dialog", {
      name: /connected sign-in accounts/i,
    });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: /disconnect google/i })
    ).toBeDisabled();
    await expect(dialog.getByText(/last sign-in method/i)).toBeVisible();

    // Now test safe disconnect when user also has a password
    authState.hasPassword = true;
    authState.identities = [
      { provider: "google", email: "linked@gmail.com", connected: true },
    ];

    await page.reload();
    await page
      .getByRole("button", { name: /manage connected accounts/i })
      .click();

    const disconnectButton = page
      .getByRole("dialog", { name: /connected sign-in accounts/i })
      .getByRole("button", { name: /disconnect google/i });
    await expect(disconnectButton).toBeEnabled();
    await disconnectButton.click();

    await expect(page.getByText(/google account disconnected/i)).toBeVisible();
  });

  test("/login renders clear alert feedback for ?error=email_collision", async ({
    page,
  }) => {
    await installAuthRoutes(page);

    await page.goto("/login?error=email_collision");

    const alert = page
      .getByRole("alert")
      .filter({
        hasText: /already exists|existing.*account|different sign-in method/i,
      })
      .first();
    await expect(alert).toBeVisible();
  });

  test("/login displays Google OAuth button and supports Sign in / Sign up tab switching with OTP verification", async ({
    page,
  }) => {
    await installAuthRoutes(page, {
      capabilities: {
        email_signup_enabled: true,
        google_oauth_enabled: true,
        github_oauth_enabled: false,
      },
    });

    await page.goto("/login");

    await expect(
      page.getByRole("button", { name: /continue with google/i })
    ).toBeVisible();

    const tablist = page.getByRole("tablist");
    await expect(tablist).toBeVisible();

    const signInTab = tablist.getByRole("tab", { name: /sign in/i });
    const signUpTab = tablist.getByRole("tab", { name: /sign up/i });

    await expect(signInTab).toHaveAttribute("aria-selected", "true");
    await signUpTab.click();
    await expect(signUpTab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByLabel(/confirm password/i)).toBeVisible();

    await signInTab.click();
    await expect(signInTab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByLabel(/confirm password/i)).toHaveCount(0);

    await signUpTab.click();
    await page.getByLabel(/full name/i).fill("Tab Signup User");
    await page.getByLabel(/email address/i).fill("tab-signup@mailox.me");
    await page.getByLabel(/^password$/i).fill("SecurePass123!");
    await page.getByLabel(/confirm password/i).fill("SecurePass123!");
    await page.getByRole("button", { name: /create account/i }).click();

    await expect(page.getByLabel(/verification code/i)).toBeVisible();
    await page.getByLabel(/verification code/i).fill("654321");
    await page.getByRole("button", { name: /verify & open inbox/i }).click();

    await expect(page).toHaveURL(/\/inbox$/);
    await expect(
      page.getByRole("heading", { name: /all mail|inbox/i }).first()
    ).toBeVisible();
  });

  test("password login OTP challenge verifies code, supports resend cooldown and back button, and enters /inbox", async ({
    page,
  }) => {
    const authState = await installAuthRoutes(page, {
      loginOtpRequired: true,
      loginResendCooldownSeconds: 2,
    });

    await page.goto("/login");
    await page.getByLabel(/email/i).fill(TEST_EMAIL);
    await page.getByLabel(/^password/i).fill("MailoxSecret!2026");
    await page.getByRole("button", { name: /^sign in$/i }).click();

    await expect(page.getByLabel(/verification code/i)).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
    await expect(
      page.getByRole("button", { name: /back to sign in/i })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /resend code in 2s/i })
    ).toBeDisabled();

    const resendButton = page.getByRole("button", { name: /^resend code$/i });
    await expect(resendButton).toBeEnabled({ timeout: 5000 });
    await resendButton.click();

    await expect(
      page.getByRole("button", { name: /resend code in 45s/i })
    ).toBeDisabled();
    expect(authState.loginResendCalls).toBe(1);
    expect(authState.lastLoginChallengeToken).toBe("e2e-login-chal-1");

    await page.getByLabel(/verification code/i).fill("000000");
    await page.getByRole("button", { name: /verify & open inbox/i }).click();
    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: /invalid or expired verification code/i })
    ).toBeVisible();
    expect(authState.loginVerifyCalls).toBe(1);

    await page.getByRole("button", { name: /back to sign in/i }).click();
    await expect(page.getByLabel(/verification code/i)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /^sign in$/i })
    ).toBeVisible();

    await page.getByLabel(/email/i).fill(TEST_EMAIL);
    await page.getByLabel(/^password/i).fill("MailoxSecret!2026");
    await page.getByRole("button", { name: /^sign in$/i }).click();

    await expect(page.getByLabel(/verification code/i)).toBeVisible();
    await page.getByLabel(/verification code/i).fill("654321");
    await page.getByRole("button", { name: /verify & open inbox/i }).click();

    await expect(page).toHaveURL(/\/inbox$/);
    await expect(
      page.getByRole("heading", { name: /all mail|inbox/i }).first()
    ).toBeVisible();
    expect(authState.loginVerifyCalls).toBe(2);
    expect(authState.lastLoginChallengeToken).toBe("e2e-login-chal-1");
  });

  test("Google OAuth exchange OTP challenge renders verification on /auth/callback and redirects to next or /inbox", async ({
    page,
  }) => {
    const authState = await installAuthRoutes(page, {
      oauthOtpRequired: true,
      loginResendCooldownSeconds: 2,
    });

    await page.goto("/auth/callback?code=oauth-otp-code&provider=google");

    await expect(
      page.getByRole("heading", { name: /confirm google sign-in/i })
    ).toBeVisible();
    await expect(page.getByLabel(/verification code/i)).toBeVisible();
    expect(authState.exchangeCalls).toBe(1);

    await expect(
      page.getByRole("button", { name: /resend code in 2s/i })
    ).toBeDisabled();
    const resendButton = page.getByRole("button", { name: /^resend code$/i });
    await expect(resendButton).toBeEnabled({ timeout: 5000 });
    await resendButton.click();

    await expect(
      page.getByRole("button", { name: /resend code in 45s/i })
    ).toBeDisabled();
    expect(authState.loginResendCalls).toBe(1);
    expect(authState.lastLoginChallengeToken).toBe("e2e-oauth-chal-1");

    await page.getByLabel(/verification code/i).fill("654321");
    await page.getByRole("button", { name: /verify & open inbox/i }).click();

    await expect(page).toHaveURL(/\/inbox$/);
    await expect(
      page.getByRole("heading", { name: /all mail|inbox/i }).first()
    ).toBeVisible();
    expect(authState.loginVerifyCalls).toBe(1);
    expect(authState.lastLoginChallengeToken).toBe("e2e-oauth-chal-1");

    // Verify custom next parameter after Google OAuth OTP verification
    await page.goto(
      "/auth/callback?code=oauth-otp-code-next&provider=google&next=%2Fsettings"
    );
    await expect(
      page.getByRole("heading", { name: /confirm google sign-in/i })
    ).toBeVisible();
    await page.getByLabel(/verification code/i).fill("654321");
    await page.getByRole("button", { name: /verify & open inbox/i }).click();
    await expect(page).toHaveURL(/\/settings$/);
  });

  test("public legal pages (/privacy, /terms, /legal), home footer links, sitemap.xml, and robots.txt are accessible without login", async ({
    page,
    request,
  }) => {
    await page.goto("/");

    const footerNav = page.getByRole("navigation", {
      name: "Footer navigation",
    });
    await expect(
      footerNav.getByRole("link", { name: "Privacy Policy" })
    ).toHaveAttribute("href", "/privacy");
    await expect(
      footerNav.getByRole("link", { name: "Terms of Service" })
    ).toHaveAttribute("href", "/terms");
    await expect(
      footerNav.getByRole("link", { name: "Legal Index" })
    ).toHaveAttribute("href", "/legal");

    await footerNav.getByRole("link", { name: "Privacy Policy" }).click();
    await expect(page).toHaveURL(/\/privacy$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Privacy Policy" })
    ).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Privacy Policy section index" })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", {
        level: 2,
        name: /3\. Google Sign-In & API Data Usage/i,
      })
    ).toBeVisible();

    await page.getByRole("link", { name: "Read Terms of Service" }).click();
    await expect(page).toHaveURL(/\/terms$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Terms of Service" })
    ).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Terms of Service section index" })
    ).toBeVisible();

    await page.goto("/legal");
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: /Mailox Legal & Policy Index/i,
      })
    ).toBeVisible();

    const sitemapResp = await request.get("/sitemap.xml");
    expect(sitemapResp.status()).toBe(200);
    const sitemapText = await sitemapResp.text();
    expect(sitemapText).toContain("https://mailox.me/privacy");
    expect(sitemapText).toContain("https://mailox.me/terms");
    expect(sitemapText).toContain("https://mailox.me/legal");

    const robotsResp = await request.get("/robots.txt");
    expect(robotsResp.status()).toBe(200);
    const robotsText = await robotsResp.text();
    expect(robotsText).toContain("Sitemap: https://mailox.me/sitemap.xml");
  });
});
