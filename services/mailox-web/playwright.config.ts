import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.PLAYWRIGHT_BASE_URL || "http://127.0.0.1:3105";
const useBuild = process.env.PLAYWRIGHT_USE_BUILD === "1";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "mobile-chrome",
      use: {
        ...devices["Pixel 5"],
        viewport: { width: 390, height: 844 },
      },
    },
  ],
  webServer: process.env.PLAYWRIGHT_BASE_URL
    ? undefined
    : {
        command: useBuild
          ? "pnpm start -- --port 3105"
          : "pnpm exec next dev --port 3105",
        url: "http://127.0.0.1:3105/api/health",
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        env: {
          DEMO_LOGIN_EMAIL: process.env.DEMO_LOGIN_EMAIL || "demo@mailox.me",
          DEMO_LOGIN_PASSWORD:
            process.env.DEMO_LOGIN_PASSWORD || "MailoxDemo!2026",
          AUTH_SESSION_SECRET:
            process.env.AUTH_SESSION_SECRET ||
            "playwright-test-session-secret-key-32bytes",
          AUTH_COOKIE_SECURE: "false",
        },
      },
});
