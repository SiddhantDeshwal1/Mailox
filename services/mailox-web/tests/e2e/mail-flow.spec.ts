import { expect, test, type Page } from "@playwright/test";

const TEST_EMAIL = "owner@mailox.me";

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const hasOverflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth
  );
  expect(hasOverflow).toBe(false);
}

interface MockMailState {
  authenticated: boolean;
  accounts: Array<{
    id: string;
    email: string;
    display_name: string;
    is_primary: boolean;
    needs_reauth: boolean;
    status: string;
    sync_status: string;
    signature: string;
  }>;
  preferences: {
    timezone: string;
    block_remote_images: boolean;
    ai_consent_granted: boolean;
    undo_send_seconds: number;
    signature: string;
    density: "comfortable" | "compact";
  };
  draftRevision: number;
  conflictOnce: boolean;
  scheduledJobs: Array<{
    id: string;
    account_id: string;
    to: string[];
    subject: string;
    scheduled_at: string;
    status: string;
  }>;
  sendCalls: number;
  cancelCalls: number;
  searchGmailCalls: number;
  syncCalls: number;
  disconnectCalls: number;
}

async function installMailRoutes(
  page: Page,
  initial: Partial<MockMailState> = {}
): Promise<MockMailState> {
  const state: MockMailState = {
    authenticated: true,
    accounts: [
      {
        id: "acc-1",
        email: "owner@gmail.com",
        display_name: "Owner Gmail",
        is_primary: true,
        needs_reauth: false,
        status: "active",
        sync_status: "idle",
        signature: "Best,\nOwner",
      },
      {
        id: "acc-2",
        email: "work@gmail.com",
        display_name: "Work Gmail",
        is_primary: false,
        needs_reauth: true,
        status: "needs_reauth",
        sync_status: "needs_reauth",
        signature: "",
      },
    ],
    preferences: {
      timezone: "UTC",
      block_remote_images: true,
      ai_consent_granted: false,
      undo_send_seconds: 10,
      signature: "Warm regards,",
      density: "comfortable",
    },
    draftRevision: 1,
    conflictOnce: false,
    scheduledJobs: [],
    sendCalls: 0,
    cancelCalls: 0,
    searchGmailCalls: 0,
    syncCalls: 0,
    disconnectCalls: 0,
    ...initial,
  };

  await page.route("**/api/v1/auth/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;
    const method = request.method();

    if (pathname === "/api/v1/auth/capabilities" && method === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          email_signup_enabled: true,
          google_oauth_enabled: true,
          github_oauth_enabled: false,
          gmail_connect_enabled: true,
          ai_enabled: true,
        }),
      });
      return;
    }

    if (pathname === "/api/v1/auth/refresh" && method === "POST") {
      if (!state.authenticated) {
        await route.fulfill({ status: 401, body: "{}" });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          access_token: "e2e-mail-jwt",
          user: { id: "u-1", email: TEST_EMAIL, role: "owner" },
          workspace: { id: "ws-1", name: "Mailox", org_id: "org-1" },
        }),
      });
      return;
    }

    if (pathname === "/api/v1/auth/identities" && method === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ has_password: true, identities: [] }),
      });
      return;
    }

    if (pathname === "/api/v1/auth/logout" && method === "POST") {
      state.authenticated = false;
      await route.fulfill({ status: 200, body: JSON.stringify({ ok: true }) });
      return;
    }

    await route.fulfill({ status: 404, body: "{}" });
  });

  await page.route("**/api/v1/mail/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;
    const method = request.method();

    if (pathname === "/api/v1/mail/events" && method === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: 'event: connected\ndata: {"type":"connected"}\n\n',
      });
      return;
    }

    if (pathname === "/api/v1/mail/accounts" && method === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ accounts: state.accounts }),
      });
      return;
    }

    if (
      pathname === "/api/v1/mail/accounts/google/start" &&
      method === "POST"
    ) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          authorization_url: "https://accounts.google.com/o/oauth2/v2/auth",
        }),
      });
      return;
    }

    if (
      pathname.startsWith("/api/v1/mail/accounts/") &&
      pathname.endsWith("/sync") &&
      method === "POST"
    ) {
      state.syncCalls += 1;
      await route.fulfill({
        status: 202,
        contentType: "application/json",
        body: JSON.stringify({ status: "queued", job_id: "sync-1" }),
      });
      return;
    }

    if (pathname.startsWith("/api/v1/mail/accounts/") && method === "PATCH") {
      const id = pathname.split("/").pop() || "";
      const body = request.postDataJSON() as Record<string, unknown>;
      state.accounts = state.accounts.map((acc) => {
        if (body.is_primary) {
          return {
            ...acc,
            is_primary: acc.id === id,
          };
        }
        if (acc.id === id) {
          return {
            ...acc,
            ...(typeof body.signature === "string"
              ? { signature: body.signature }
              : {}),
          };
        }
        return acc;
      });
      const updated = state.accounts.find((a) => a.id === id);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ account: updated }),
      });
      return;
    }

    if (pathname.startsWith("/api/v1/mail/accounts/") && method === "DELETE") {
      state.disconnectCalls += 1;
      const id = pathname.split("/").pop() || "";
      state.accounts = state.accounts.filter((a) => a.id !== id);
      await route.fulfill({ status: 204, body: "" });
      return;
    }

    if (pathname === "/api/v1/mail/preferences") {
      if (method === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(state.preferences),
        });
        return;
      }
      if (method === "PATCH") {
        const patch = request.postDataJSON() as Partial<
          MockMailState["preferences"]
        >;
        state.preferences = { ...state.preferences, ...patch };
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(state.preferences),
        });
        return;
      }
    }

    if (pathname === "/api/v1/mail/labels" && method === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          labels: [
            {
              id: "inbox",
              name: "Inbox",
              type: "system",
              unread_count: 1,
              total_count: 2,
            },
            {
              id: "lbl-receipts",
              name: "Receipts",
              type: "user",
              unread_count: 1,
              total_count: 1,
            },
          ],
        }),
      });
      return;
    }

    if (pathname === "/api/v1/mail/threads" && method === "GET") {
      const q = url.searchParams.get("q") || "";
      const items = [
        {
          id: "thr-live-1",
          account_id: "acc-1",
          subject: "Q4 Architecture Review",
          snippet: "Please review the attached RFC before Friday.",
          sender_name: "Elena Vance",
          sender_email: "elena@northstar.io",
          last_message_at: "2026-12-10T09:00:00Z",
          message_count: 1,
          unread: true,
          starred: false,
          has_attachments: false,
          folder: "inbox",
          category: "Work",
          subcategory: "Planning",
          confidence: 0.95,
        },
        {
          id: "thr-live-2",
          account_id: "acc-1",
          subject: "December Bank Statement",
          snippet: "Your statement is ready for review.",
          sender_name: "Clearwater Bank",
          sender_email: "alerts@clearwater.io",
          last_message_at: "2026-12-10T08:00:00Z",
          message_count: 1,
          unread: false,
          starred: true,
          has_attachments: false,
          folder: "inbox",
          category: "Finance",
          subcategory: "Banking",
          confidence: 0.98,
        },
      ].filter((item) =>
        q
          ? item.subject.toLowerCase().includes(q.toLowerCase()) ||
            item.snippet.toLowerCase().includes(q.toLowerCase())
          : true
      );

      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ threads: items, next_cursor: null }),
      });
      return;
    }

    if (pathname === "/api/v1/mail/search" && method === "GET") {
      state.searchGmailCalls += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          items: [
            {
              id: "thr-gmail-remote",
              account_id: "acc-1",
              subject: "Remote Gmail Search Match",
              snippet: "Fetched live from Gmail search API",
              participants: [
                { name: "Gmail Remote", email: "remote@example.com" },
              ],
              last_message_at: "2026-12-10T07:00:00Z",
              message_count: 1,
              unread_count: 0,
              is_read: true,
              is_starred: false,
              has_attachments: false,
              folder: "inbox",
              classification: {
                category: "Work",
                subcategory: "Archive",
                confidence: 0.91,
                source: "ai",
              },
            },
          ],
        }),
      });
      return;
    }

    if (pathname === "/api/v1/mail/threads/thr-live-1" && method === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          thread: {
            id: "thr-live-1",
            account_id: "acc-1",
            subject: "Q4 Architecture Review",
            message_count: 1,
            unread_count: 0,
            is_read: true,
            is_starred: false,
            category: "Work",
            subcategory: "Planning",
            confidence: 0.95,
          },
          messages: [
            {
              id: "msg-live-1",
              thread_id: "thr-live-1",
              account_id: "acc-1",
              from: { name: "Elena Vance", email: "elena@northstar.io" },
              to: [{ email: "owner@gmail.com" }],
              subject: "Q4 Architecture Review",
              body_html_sanitized:
                '<p>Review RFC notes</p><img src="https://tracker.example/pixel.png" />',
              body_text: "Review RFC notes",
              has_remote_images: true,
              received_at: "2026-12-10T09:00:00Z",
              is_read: true,
              attachments: [],
            },
          ],
        }),
      });
      return;
    }

    if (pathname === "/api/v1/mail/threads/batch" && method === "POST") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, updated_count: 1 }),
      });
      return;
    }

    if (pathname === "/api/v1/mail/drafts" && method === "POST") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: "draft-e2e-1",
          account_id: "acc-1",
          to: ["alice@example.com"],
          subject: "E2E Draft",
          body_html: "<p>Hello</p>",
          body_text: "Hello",
          revision: state.draftRevision,
        }),
      });
      return;
    }

    if (pathname.startsWith("/api/v1/mail/drafts/") && method === "PATCH") {
      if (state.conflictOnce) {
        state.conflictOnce = false;
        state.draftRevision = 2;
        await route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({
            code: "REVISION_CONFLICT",
            detail: "Updated elsewhere",
            latest_draft: {
              id: "draft-e2e-1",
              account_id: "acc-1",
              to: ["alice@example.com"],
              subject: "Server Subject",
              body_html: "<p>Server</p>",
              body_text: "Server",
              revision: 2,
            },
          }),
        });
        return;
      }
      state.draftRevision += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: "draft-e2e-1",
          account_id: "acc-1",
          to: ["alice@example.com"],
          subject: "E2E Draft",
          body_html: "<p>Hello</p>",
          body_text: "Hello",
          revision: state.draftRevision,
        }),
      });
      return;
    }

    if (pathname === "/api/v1/mail/send" && method === "POST") {
      state.sendCalls += 1;
      const body = request.postDataJSON() as {
        subject?: string;
        to?: string[];
        scheduled_at?: string;
      };
      if (body.scheduled_at) {
        const job = {
          id: `sched-${state.sendCalls}`,
          account_id: "acc-1",
          to: body.to ?? [],
          subject: body.subject ?? "",
          scheduled_at: body.scheduled_at,
          status: "scheduled",
        };
        state.scheduledJobs.push(job);
        await route.fulfill({
          status: 202,
          contentType: "application/json",
          body: JSON.stringify(job),
        });
        return;
      }
      await route.fulfill({
        status: 202,
        contentType: "application/json",
        body: JSON.stringify({
          id: `undo-job-${state.sendCalls}`,
          status: "undo_pending",
          thread_id: "thr-live-1",
        }),
      });
      return;
    }

    if (pathname === "/api/v1/mail/send-jobs" && method === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ send_jobs: state.scheduledJobs }),
      });
      return;
    }

    if (
      pathname.startsWith("/api/v1/mail/send-jobs/") &&
      pathname.endsWith("/cancel") &&
      method === "POST"
    ) {
      state.cancelCalls += 1;
      const id = pathname.split("/")[5] || "";
      state.scheduledJobs = state.scheduledJobs.filter((j) => j.id !== id);
      await route.fulfill({ status: 204, body: "" });
      return;
    }

    await route.fulfill({ status: 200, body: "{}" });
  });

  await page.route("**/api/v1/ai/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/api/v1/ai/summarize") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          summary: "RFC feedback due Friday before roadmap lock.",
        }),
      });
      return;
    }
    await route.fulfill({ status: 200, body: "{}" });
  });

  return state;
}

test.describe("mailox-web live Gmail, composer, reader & settings flows", () => {
  test("renders ConnectGmailCard on ?mailbox_connect=scope_missing and allows Continue in preview", async ({
    page,
  }) => {
    await installMailRoutes(page, { accounts: [] });

    await page.goto("/inbox?mailbox_connect=scope_missing");
    await expect(
      page.getByRole("heading", { name: /connect your gmail mailbox/i })
    ).toBeVisible();
    await expect(
      page.getByText(
        /you stayed signed into mailox — gmail permission was declined/i
      )
    ).toBeVisible();
    await expect(page.getByText("gmail.modify").first()).toBeVisible();

    await page.getByRole("button", { name: /continue in preview/i }).click();
    await expect(
      page.getByRole("region", { name: "Email list" })
    ).toBeVisible();
  });

  test("desktop flow: live inbox, Cached vs Search Gmail, remote image gate, AI consent, Undo Send, and Scheduled send", async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name === "mobile-chrome",
      "Desktop split-pane test runs on desktop viewport"
    );
    const state = await installMailRoutes(page, { conflictOnce: true });

    await page.goto("/inbox");
    await expect(
      page.getByText("Q4 Architecture Review").first()
    ).toBeVisible();

    // Verify reading pane blocks remote images initially and summarizes after explicit AI consent
    await expect(
      page.getByText(/remote images are blocked for your privacy/i)
    ).toBeVisible();
    await page.getByRole("button", { name: /summarize thread/i }).click();
    await expect(
      page.getByRole("dialog", { name: /enable mailox ai assistance/i })
    ).toBeVisible();
    await page.getByRole("button", { name: /enable ai & summarize/i }).click();
    await expect(
      page.getByText("RFC feedback due Friday before roadmap lock.")
    ).toBeVisible();

    // Switch to Search Gmail mode
    await page.getByRole("button", { name: /^search gmail$/i }).click();
    const searchInput = page.getByRole("searchbox", {
      name: /search messages/i,
    });
    await searchInput.fill("remote");
    await searchInput.press("Enter");
    await expect(
      page.getByText("Remote Gmail Search Match").first()
    ).toBeVisible();
    expect(state.searchGmailCalls).toBe(1);

    // Open composer, add recipient, send and test Undo Send restoring draft
    await page.getByRole("button", { name: /^compose$/i }).click();
    const composer = page.getByRole("dialog", { name: /new message/i });
    await expect(composer).toBeVisible();
    await composer.getByLabel(/^to$/i).fill("alice@example.com");
    await composer.getByLabel(/^to$/i).press("Enter");
    await composer.getByLabel(/^subject$/i).fill("E2E Draft");
    await composer.getByRole("button", { name: /plain text/i }).click();
    await composer
      .getByRole("textbox", { name: /message body \(plain text\)/i })
      .fill("Hello from E2E");

    // Send and click Undo
    await composer.getByRole("button", { name: /^send$/i }).click();
    const undoBtn = page.getByRole("button", { name: /^undo$/i });
    await expect(undoBtn).toBeVisible();
    await undoBtn.click();
    expect(state.cancelCalls).toBe(1);
    await expect(
      page.getByRole("dialog", { name: /edit draft|new message/i })
    ).toBeVisible();

    // Schedule send instead and verify in Scheduled folder
    const restoredComposer = page.getByRole("dialog", {
      name: /edit draft|new message/i,
    });
    await restoredComposer.getByRole("button", { name: /^schedule$/i }).click();
    await restoredComposer
      .getByRole("button", { name: /tomorrow morning/i })
      .click();

    await page.getByRole("button", { name: /^scheduled$/i }).click();
    await expect(page.getByText("E2E Draft")).toBeVisible();
  });

  test("mobile (390x844) inbox & composer render without horizontal overflow", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installMailRoutes(page);

    await page.goto("/inbox");
    await expect(
      page.getByText("Q4 Architecture Review").first()
    ).toBeVisible();
    await assertNoHorizontalOverflow(page);

    await page.getByRole("button", { name: /compose message/i }).click();
    await expect(
      page.getByRole("dialog", { name: /new message/i })
    ).toBeVisible();
    await assertNoHorizontalOverflow(page);
  });

  test("settings manages density, AI consent, Gmail accounts disconnect confirmation, and legal links", async ({
    page,
  }) => {
    const state = await installMailRoutes(page);

    await page.goto("/settings");
    await expect(
      page.getByRole("button", { name: /manage connected accounts/i })
    ).toBeVisible();

    await page.getByRole("tab", { name: /inbox & signatures/i }).click();
    await page.getByLabel(/inbox density/i).selectOption("compact");
    await expect(page.getByText(/inbox density updated/i)).toBeVisible();

    await page.getByRole("tab", { name: /privacy & ai/i }).click();
    await expect(
      page.getByRole("link", { name: /privacy policy/i })
    ).toHaveAttribute("href", "/privacy");
    await expect(
      page.getByRole("link", { name: /terms of service/i })
    ).toHaveAttribute("href", "/terms");
    await page.getByRole("switch", { name: /ai assistance consent/i }).click();
    await expect(
      page.getByText(/ai assistance consent granted/i)
    ).toBeVisible();

    await page.getByRole("tab", { name: /gmail mailboxes/i }).click();
    await expect(page.getByText("Needs reconnect")).toBeVisible();
    await page
      .getByRole("button", { name: /disconnect work@gmail\.com/i })
      .click();

    const confirmDialog = page.getByRole("dialog", {
      name: /disconnect & purge mail cache/i,
    });
    await expect(confirmDialog).toBeVisible();
    await confirmDialog
      .getByRole("button", { name: /disconnect & purge mail cache/i })
      .click();
    expect(state.disconnectCalls).toBe(1);

    await page.goto("/privacy");
    await expect(
      page.getByRole("heading", { name: /privacy policy/i })
    ).toBeVisible();
    await page.goto("/terms");
    await expect(
      page.getByRole("heading", { name: /terms of service/i })
    ).toBeVisible();
  });

  test("workspace sidebar switches cleanly between /inbox, /chat, /phone, and /status URLs", async ({
    page,
  }) => {
    await installMailRoutes(page);

    await page.goto("/inbox");
    await expect(
      page.getByText("Q4 Architecture Review").first()
    ).toBeVisible();
    await assertNoHorizontalOverflow(page);

    await page.goto("/chat");
    await expect(page).toHaveURL(/\/chat$/);
    await expect(
      page.getByText("Chats").filter({ visible: true }).first()
    ).toBeVisible();
    await assertNoHorizontalOverflow(page);

    await page.goto("/phone");
    await expect(page).toHaveURL(/\/phone$/);
    await expect(
      page.getByRole("heading", { name: /phone/i }).first()
    ).toBeVisible();
    await assertNoHorizontalOverflow(page);

    await page.goto("/status");
    await expect(page).toHaveURL(/\/status$/);
    await expect(
      page.getByRole("heading", { name: /status/i }).first()
    ).toBeVisible();
    await assertNoHorizontalOverflow(page);
  });
});
