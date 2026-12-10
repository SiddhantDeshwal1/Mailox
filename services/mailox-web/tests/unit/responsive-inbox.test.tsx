import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InboxShell } from "@/features/inbox/InboxShell";
import type { AuthUser } from "@/lib/auth";
import { MAIL_CATEGORIES, MOCK_EMAILS } from "@/lib/mock-data/emails";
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
}));

const TEST_USER: AuthUser = {
  id: "demo-user",
  email: "demo@mailox.local",
  name: "Mailox Demo",
  role: "demo",
};

describe("InboxShell responsive inbox", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    useMailStore.getState().reset();
    mockPush.mockReset();
    mockReplace.mockReset();
    mockRefresh.mockReset();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders user email, category filters, and AI category badges", () => {
    render(<InboxShell user={TEST_USER} emails={MOCK_EMAILS} />);

    expect(screen.getAllByText("demo@mailox.local").length).toBeGreaterThan(0);

    const desktopNav = screen.getByRole("navigation", {
      name: "Inbox categories",
    });
    for (const category of MAIL_CATEGORIES) {
      expect(
        within(desktopNav).getByRole("button", {
          name: new RegExp(`^${category}(?:\\s*\\d+)*$`, "i"),
        })
      ).toBeInTheDocument();
    }

    const emailList = screen.getByRole("region", { name: "Email list" });
    expect(within(emailList).getAllByText("Work").length).toBeGreaterThan(0);
    expect(within(emailList).getAllByText("Finance").length).toBeGreaterThan(0);

    const readingPane = screen.getByRole("main", {
      name: "Email reading pane",
    });
    expect(
      within(readingPane).getByLabelText("AI Classification summary")
    ).toBeInTheDocument();
  });

  it("filters the visible email list when clicking a category such as Finance", () => {
    render(<InboxShell user={TEST_USER} emails={MOCK_EMAILS} />);

    const emailList = screen.getByRole("region", { name: "Email list" });
    expect(
      within(emailList).getByText(
        "Q1 Architecture Review & Roadmap Sync — Agenda"
      )
    ).toBeInTheDocument();
    expect(
      within(emailList).getByText(
        "Monthly Checking Statement Ready — Account •••• 4829"
      )
    ).toBeInTheDocument();

    const desktopNav = screen.getByRole("navigation", {
      name: "Inbox categories",
    });
    fireEvent.click(
      within(desktopNav).getByRole("button", {
        name: /^Finance(?:\s*\d+)*$/i,
      })
    );

    expect(
      within(emailList).getByRole("heading", { name: "Finance" })
    ).toBeInTheDocument();
    expect(
      within(emailList).getByText(
        "Monthly Checking Statement Ready — Account •••• 4829"
      )
    ).toBeInTheDocument();
    expect(
      within(emailList).getByText(
        "November Electricity Bill Due Dec 15 — $84.20"
      )
    ).toBeInTheDocument();
    expect(
      within(emailList).queryByText(
        "Q1 Architecture Review & Roadmap Sync — Agenda"
      )
    ).not.toBeInTheDocument();
    expect(
      within(emailList).queryByText(
        "Your order #KC-89412 has shipped via DHL Express"
      )
    ).not.toBeInTheDocument();
  });

  it("opens the mobile navigation drawer when clicking Open navigation", () => {
    render(<InboxShell user={TEST_USER} emails={MOCK_EMAILS} />);

    const openButton = screen.getByRole("button", { name: "Open navigation" });
    expect(openButton).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.queryByRole("dialog", { name: "Category navigation drawer" })
    ).not.toBeInTheDocument();

    fireEvent.click(openButton);

    expect(openButton).toHaveAttribute("aria-expanded", "true");
    const drawer = screen.getByRole("dialog", {
      name: "Category navigation drawer",
    });
    expect(drawer).toBeInTheDocument();
    expect(
      within(drawer).getByRole("navigation", {
        name: "Mobile category navigation",
      })
    ).toBeInTheDocument();

    fireEvent.click(
      within(drawer).getByRole("button", { name: "Close navigation" })
    );
    expect(
      screen.queryByRole("dialog", { name: "Category navigation drawer" })
    ).not.toBeInTheDocument();
  });

  it("displays Preview markers on preview-only controls", () => {
    render(<InboxShell user={TEST_USER} emails={MOCK_EMAILS} />);

    const previewBadges = screen.getAllByText("Preview");
    expect(previewBadges.length).toBeGreaterThanOrEqual(3);

    expect(screen.getByRole("button", { name: /compose/i })).toBeDisabled();
    expect(
      screen.getByRole("searchbox", { name: /search messages/i })
    ).toBeDisabled();
  });

  it("renders ConnectGmailCard when gmailConnectEnabled is true with no accounts and supports Continue in preview", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/v1/mail/accounts") {
        return Promise.resolve(
          new Response(JSON.stringify({ accounts: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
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
        mailboxConnectStatus="scope_missing"
      />
    );

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: /connect your gmail mailbox/i })
      ).toBeInTheDocument();
    });

    expect(
      screen.getByText(
        /you stayed signed into mailox — gmail permission was declined/i
      )
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: /continue in preview/i })
    );
    expect(
      screen.getByRole("region", { name: "Email list" })
    ).toBeInTheDocument();
  });
});
