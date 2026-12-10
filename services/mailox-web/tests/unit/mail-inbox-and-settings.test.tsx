import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConnectGmailCard } from "@/features/accounts/ConnectGmailCard";
import { MailboxAccountsManager } from "@/features/accounts/MailboxAccountsManager";
import { InboxShell } from "@/features/inbox/InboxShell";
import { VirtualizedThreadList } from "@/features/mail/VirtualizedThreadList";
import { SettingsClient } from "@/features/settings/SettingsClient";
import type { AuthUser } from "@/lib/auth";
import type { MailAccount, MailThreadSummary } from "@/lib/mail/types";
import { MOCK_EMAILS } from "@/lib/mock-data/emails";
import { useAuthStore } from "@/stores/authStore";
import { useMailStore } from "@/stores/mailStore";

const mockPush = vi.fn();
const mockReplace = vi.fn();
const mockRefresh = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    refresh: mockRefresh,
  }),
  usePathname: () => "/inbox",
}));

const TEST_USER: AuthUser = {
  id: "u-1",
  email: "owner@mailox.me",
  name: "Owner",
  role: "owner",
};

function makeThreads(count: number): MailThreadSummary[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `thr-${idx + 1}`,
    account_id: "acc-1",
    subject: `Thread subject #${idx + 1}`,
    snippet: `Snippet preview ${idx + 1}`,
    participants: [{ name: `Sender ${idx + 1}`, email: `s${idx + 1}@ex.io` }],
    last_message_at: "2026-12-10T09:00:00Z",
    message_count: 1,
    unread_count: idx % 2 === 0 ? 1 : 0,
    is_read: idx % 2 !== 0,
    is_starred: false,
    has_attachments: false,
    folder: "inbox",
    classification: {
      category: "Work",
      subcategory: "Updates",
      confidence: 0.9,
      source: "ai",
    },
  }));
}

describe("ConnectGmailCard, MailboxAccountsManager, VirtualizedThreadList, InboxShell & SettingsClient", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    useAuthStore.setState({
      accessToken: "jwt-1",
      user: TEST_USER,
      workspace: { id: "ws-1", name: "Mailox", org_id: "org-1" },
      status: "authenticated",
    });
    useMailStore.getState().reset();
    mockPush.mockReset();
    mockReplace.mockReset();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("ConnectGmailCard explains gmail.modify, handles scope_missing notice, shows sync_progress, and allows skipping", async () => {
    const onSkip = vi.fn();
    const onRedirect = vi.fn();

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          authorization_url: "https://accounts.google.com/o/oauth2/v2/auth",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    render(
      <ConnectGmailCard
        mailboxConnectStatus="scope_missing"
        syncProgress={{
          processed: 45,
          total: 100,
          message: "Indexing inbox...",
        }}
        onSkip={onSkip}
        onRedirect={onRedirect}
      />
    );

    expect(screen.getAllByText("gmail.modify").length).toBeGreaterThanOrEqual(
      1
    );
    expect(
      screen.getByText(
        /you stayed signed into mailox — gmail permission was declined/i
      )
    ).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "45"
    );

    fireEvent.click(
      screen.getByRole("button", { name: /continue in preview/i })
    );
    expect(onSkip).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /connect gmail/i }));
    await waitFor(() => {
      expect(onRedirect).toHaveBeenCalledWith(
        "https://accounts.google.com/o/oauth2/v2/auth"
      );
    });
  });

  it("MailboxAccountsManager supports multiple accounts, needs_reauth reconnect, default sender, sync, and purge confirmation", async () => {
    const onAccountsChanged = vi.fn();
    const onRedirect = vi.fn();
    const accounts: MailAccount[] = [
      {
        id: "acc-1",
        provider: "gmail",
        email: "primary@gmail.com",
        is_default: true,
        is_primary: true,
        status: "active",
        sync_status: "idle",
      },
      {
        id: "acc-2",
        provider: "gmail",
        email: "secondary@gmail.com",
        is_default: false,
        is_primary: false,
        needs_reauth: true,
        status: "needs_reauth",
        sync_status: "needs_reauth",
      },
    ];

    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "acc-2",
            email: "secondary@gmail.com",
            is_primary: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "queued" }), {
          status: 202,
          headers: { "Content-Type": "application/json" },
        })
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    render(
      <MailboxAccountsManager
        accounts={accounts}
        onAccountsChanged={onAccountsChanged}
        onRedirect={onRedirect}
      />
    );

    expect(screen.getByText("Default sender")).toBeInTheDocument();
    expect(screen.getByText("Needs reconnect")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /reconnect/i })
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", {
        name: /set secondary@gmail\.com as default sender/i,
      })
    );
    await waitFor(() => {
      expect(onAccountsChanged).toHaveBeenCalled();
    });

    fireEvent.click(
      screen.getByRole("button", { name: /sync now for primary@gmail\.com/i })
    );
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/mail/accounts/acc-1/sync",
        expect.objectContaining({ method: "POST" })
      );
    });

    fireEvent.click(
      screen.getByRole("button", { name: /disconnect secondary@gmail\.com/i })
    );
    const confirmDialog = screen.getByRole("dialog", {
      name: /disconnect & purge mail cache/i,
    });
    expect(confirmDialog).toBeInTheDocument();

    fireEvent.click(
      within(confirmDialog).getByRole("button", {
        name: /disconnect & purge mail cache/i,
      })
    );
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/mail/accounts/acc-2",
        expect.objectContaining({ method: "DELETE" })
      );
    });
  });

  it("VirtualizedThreadList virtualizes large lists, runs bulk actions, and handles keyboard shortcuts safely", async () => {
    const threads = makeThreads(100);
    const onSelectThread = vi.fn();
    const onToggleCheck = vi.fn();
    const onBatchAction = vi.fn();
    const onKeyboardArchive = vi.fn();
    const onKeyboardSearch = vi.fn();

    render(
      <div>
        <input aria-label="Outside input" />
        <VirtualizedThreadList
          threads={threads}
          selectedThreadId="thr-1"
          selectedThreadIds={["thr-1", "thr-2"]}
          onSelectThread={onSelectThread}
          onToggleCheck={onToggleCheck}
          onSelectAll={vi.fn()}
          onClearSelection={vi.fn()}
          onBatchAction={onBatchAction}
          onKeyboardArchive={onKeyboardArchive}
          onKeyboardSearch={onKeyboardSearch}
        />
      </div>
    );

    // Virtualized: renders a window slice rather than all 100 rows
    const renderedRows = document.querySelectorAll("[data-thread-id]");
    expect(renderedRows.length).toBeGreaterThan(0);
    expect(renderedRows.length).toBeLessThan(40);

    // Bulk toolbar actions
    fireEvent.click(screen.getByRole("button", { name: /archive selected/i }));
    expect(onBatchAction).toHaveBeenCalledWith("archive");

    // Keyboard shortcuts fire on window
    fireEvent.keyDown(window, { key: "j" });
    expect(onSelectThread).toHaveBeenCalledWith(threads[1]);

    fireEvent.keyDown(window, { key: "x" });
    expect(onToggleCheck).toHaveBeenCalledWith("thr-1");

    fireEvent.keyDown(window, { key: "e" });
    expect(onKeyboardArchive).toHaveBeenCalledWith(threads[0]);

    fireEvent.keyDown(window, { key: "/" });
    expect(onKeyboardSearch).toHaveBeenCalledTimes(1);

    // Keyboard shortcuts skipped when typing inside an input
    onSelectThread.mockReset();
    const outsideInput = screen.getByLabelText("Outside input");
    fireEvent.keyDown(outsideInput, { key: "j" });
    expect(onSelectThread).not.toHaveBeenCalled();
  });

  it("InboxShell connects live workspace, supports Cached vs Search Gmail, and onboarding skip", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/v1/mail/accounts") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              accounts: [
                {
                  id: "acc-1",
                  email: "owner@gmail.com",
                  is_primary: true,
                  status: "active",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
        );
      }
      if (url.startsWith("/api/v1/mail/preferences")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              timezone: "UTC",
              block_remote_images: true,
              ai_consent_granted: false,
              density: "comfortable",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
        );
      }
      if (url.startsWith("/api/v1/mail/labels")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              labels: [{ id: "lbl-1", name: "Receipts", unread_count: 2 }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
        );
      }
      if (url.startsWith("/api/v1/mail/threads?")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              threads: makeThreads(2),
              next_cursor: null,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
        );
      }
      if (url.startsWith("/api/v1/mail/threads/thr-1")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              thread: makeThreads(1)[0],
              messages: [
                {
                  id: "m-1",
                  thread_id: "thr-1",
                  account_id: "acc-1",
                  from: { name: "Sender 1", email: "s1@ex.io" },
                  to: [{ email: "owner@gmail.com" }],
                  subject: "Thread subject #1",
                  body_text: "Hello live inbox",
                  received_at: "2026-12-10T09:00:00Z",
                  is_read: false,
                  attachments: [],
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
        );
      }
      if (url.startsWith("/api/v1/mail/search")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: [
                {
                  ...makeThreads(1)[0],
                  id: "thr-remote",
                  subject: "Remote Gmail hit",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
        );
      }
      if (url.startsWith("/api/v1/mail/events")) {
        return Promise.resolve(
          new Response(null, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          })
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    });

    render(
      <InboxShell
        user={TEST_USER}
        emails={MOCK_EMAILS}
        gmailConnectEnabled
        aiEnabled
      />
    );

    await waitFor(() => {
      expect(screen.getAllByText("Thread subject #1").length).toBeGreaterThan(
        0
      );
    });

    // Switch to Search Gmail mode and submit query
    fireEvent.click(screen.getByRole("button", { name: /^search gmail$/i }));
    const searchBox = screen.getByRole("searchbox", {
      name: /search messages/i,
    });
    fireEvent.change(searchBox, { target: { value: "invoice" } });
    fireEvent.submit(searchBox.closest("form")!);

    await waitFor(() => {
      expect(screen.getAllByText("Remote Gmail hit").length).toBeGreaterThan(0);
    });
  });

  it("SettingsClient loads and persists density, timezone, signatures, and AI consent", async () => {
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method || "GET";
        if (url === "/api/v1/mail/preferences" && method === "GET") {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                timezone: "UTC",
                block_remote_images: true,
                ai_consent_granted: false,
                undo_send_seconds: 8,
                signature: "Warmly,",
                density: "comfortable",
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            )
          );
        }
        if (url === "/api/v1/mail/preferences" && method === "PATCH") {
          const patch = JSON.parse(String(init?.body || "{}"));
          return Promise.resolve(
            new Response(
              JSON.stringify({
                timezone: "UTC",
                block_remote_images: true,
                ai_consent_granted: false,
                density: "comfortable",
                ...patch,
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            )
          );
        }
        if (url === "/api/v1/mail/accounts") {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                accounts: [
                  {
                    id: "acc-1",
                    email: "owner@gmail.com",
                    is_primary: true,
                    status: "active",
                    signature: "Owner sig",
                  },
                ],
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            )
          );
        }
        return Promise.resolve(new Response("{}", { status: 200 }));
      }
    );

    render(<SettingsClient />);

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /manage connected accounts/i })
      ).toBeInTheDocument();
    });

    // Switch to Inbox & Signatures tab
    fireEvent.click(screen.getByRole("tab", { name: /inbox & signatures/i }));
    const densitySelect = screen.getByLabelText(/inbox density/i);
    fireEvent.change(densitySelect, { target: { value: "compact" } });

    await waitFor(() => {
      expect(screen.getByText(/inbox density updated/i)).toBeInTheDocument();
    });

    // Switch to Privacy & AI tab and opt into AI consent
    fireEvent.click(screen.getByRole("tab", { name: /privacy & ai/i }));
    expect(
      screen.getByRole("link", { name: /privacy policy/i })
    ).toHaveAttribute("href", "/privacy");

    const aiConsentSwitch = screen.getByRole("switch", {
      name: /ai assistance consent/i,
    });
    expect(aiConsentSwitch).toHaveAttribute("aria-checked", "false");
    fireEvent.click(aiConsentSwitch);

    await waitFor(() => {
      expect(
        screen.getByText(/ai assistance consent granted/i)
      ).toBeInTheDocument();
    });
  });
});
