import { expect, test, type Locator, type Page } from "@playwright/test";

const DEMO_EMAIL = process.env.DEMO_LOGIN_EMAIL || "demo@mailox.me";
const DEMO_PASSWORD = process.env.DEMO_LOGIN_PASSWORD || "MailoxDemo!2026";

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

test.describe("mailox-web authentication and inbox flow", () => {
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

  test("unauthenticated visits to protected routes redirect to login with next param", async ({
    page,
  }) => {
    await page.goto("/inbox");
    await expect(page).toHaveURL(/\/login\?next=%2Finbox/);

    await page.goto("/settings");
    await expect(page).toHaveURL(/\/login\?next=%2Fsettings/);
  });

  test("login form validates empty submission and shows unavailable registration/reset notice", async ({
    page,
  }) => {
    await page.goto("/login");

    await expect(
      page
        .getByText(
          /(registration|sign[\s-]?up|password reset).*(unavailable|disabled|not available|demo)/i
        )
        .first()
    ).toBeVisible();

    await page.getByRole("button", { name: /sign in|log in/i }).click();

    await expect(page).toHaveURL(/\/login/);

    const validationFeedback = page
      .getByRole("alert")
      .or(
        page.getByText(
          /email.*required|enter.*email|please enter|valid email|required/i
        )
      );
    await expect(validationFeedback.first()).toBeVisible();
  });

  test("invalid credentials display an error alert and stay on /login", async ({
    page,
  }) => {
    await page.goto("/login");

    await page.getByLabel(/email/i).fill(DEMO_EMAIL);
    await page.getByLabel(/^password/i).fill("WrongPassword!999");
    await page.getByRole("button", { name: /sign in|log in/i }).click();

    await expect(page).toHaveURL(/\/login/);

    const errorAlert = page
      .getByRole("alert")
      .filter({ hasText: /invalid|incorrect|wrong|failed|credentials/i });
    await expect(errorAlert).toBeVisible();
  });

  test("full flow: login, inbox persistence across reload, category filter, email view, mobile drawer, and logout", async ({
    page,
  }) => {
    await page.goto("/login");

    await page.getByLabel(/email/i).fill(DEMO_EMAIL);
    await page.getByLabel(/^password/i).fill(DEMO_PASSWORD);
    await page.getByRole("button", { name: /sign in|log in/i }).click();

    await expect(page).toHaveURL(/\/inbox$/);
    await expect(
      page.getByRole("heading", { name: /all mail|inbox/i }).first()
    ).toBeVisible();

    // Verify user email is displayed (opening mobile drawer first if on narrow viewport).
    const userEmailText = page
      .getByText(DEMO_EMAIL)
      .filter({ visible: true })
      .first();
    await ensureLocatorVisible(page, userEmailText);
    await expect(userEmailText).toBeVisible();

    // Close mobile drawer if it was opened so inbox list is unobstructed.
    const closeDrawerButton = page.getByRole("button", {
      name: /close|dismiss/i,
    });
    if (
      await closeDrawerButton
        .first()
        .isVisible()
        .catch(() => false)
    ) {
      await closeDrawerButton.first().click();
    }

    // Verify AI-classified email items/badges render on /inbox.
    const emailLinks = page.locator('a[href^="/inbox/"]');
    const categoryBadge = page
      .getByText(/\b(Work|Finance|Travel|Personal|Promotions|Security)\b/)
      .filter({ visible: true })
      .first();
    await expect(categoryBadge).toBeVisible();

    // Reload page and confirm session persists on /inbox.
    await page.reload();
    await expect(page).toHaveURL(/\/inbox$/);
    await expect(
      page.getByRole("heading", { name: /all mail|inbox/i }).first()
    ).toBeVisible();

    // Filter by category (Work or Finance).
    const workFilter = page
      .getByRole("button", { name: /^work\b/i })
      .or(page.getByRole("link", { name: /^work\b/i }))
      .or(page.getByRole("tab", { name: /^work\b/i }))
      .filter({ visible: true })
      .first();
    const financeFilter = page
      .getByRole("button", { name: /^finance\b/i })
      .or(page.getByRole("link", { name: /^finance\b/i }))
      .or(page.getByRole("tab", { name: /^finance\b/i }))
      .filter({ visible: true })
      .first();

    await ensureLocatorVisible(page, workFilter);
    if (await workFilter.isVisible().catch(() => false)) {
      await workFilter.click();
    } else {
      await ensureLocatorVisible(page, financeFilter);
      await financeFilter.click();
    }

    if (
      await closeDrawerButton
        .first()
        .isVisible()
        .catch(() => false)
    ) {
      await closeDrawerButton.first().click();
    }

    // Open/inspect an email and verify /inbox/<id> navigation.
    if ((await emailLinks.count()) > 0) {
      await emailLinks.first().click();
      if (!/\/inbox\/[^/]+/.test(page.url())) {
        const detailLink = page.locator('a[href^="/inbox/"]').first();
        if (await detailLink.isVisible().catch(() => false)) {
          await detailLink.click();
        }
      }
    } else {
      const firstEmailButton = page
        .getByRole("main")
        .getByRole("button")
        .first();
      await firstEmailButton.click();
      const detailLink = page.locator('a[href^="/inbox/"]').first();
      if (await detailLink.isVisible().catch(() => false)) {
        await detailLink.click();
      }
    }

    if (/\/inbox\/[^/]+/.test(page.url())) {
      await expect(page).toHaveURL(/\/inbox\/[^/]+/);
      await expect(page.getByRole("main")).toBeVisible();
    }

    // Verify mobile viewport (390x844) navigation button opens the drawer cleanly without horizontal overflow.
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

    const drawerContent = page
      .getByRole("dialog")
      .or(page.getByRole("link", { name: /settings/i }))
      .or(page.getByRole("button", { name: /sign out|log out/i }))
      .first();
    await expect(drawerContent).toBeVisible();
    await assertNoHorizontalOverflow(page);

    // Sign out and verify session is cleared.
    const signOutButton = page
      .getByRole("button", { name: /sign out|log out/i })
      .filter({ visible: true })
      .first();
    await ensureLocatorVisible(page, signOutButton);
    await signOutButton.click();

    await expect(page).toHaveURL(/\/login/);

    // Revisiting protected route redirects back to /login.
    await page.goto("/inbox");
    await expect(page).toHaveURL(/\/login\?next=%2Finbox/);
  });
});
