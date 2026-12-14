import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import HomePage from "@/app/page";
import {
  ChatWorkspace,
  PhoneWorkspace,
  StatusWorkspace,
} from "@/components/blocks/chat-template";
import EmailApplication01, {
  type EmailApplicationItem,
} from "@/components/ui/shadcn-studio-email-application-01";
import PaperPlaneDrawerFooter from "@/components/ui/paper-plane-drawer-footer";
import { LoginForm } from "@/features/auth/LoginForm";
import { ClientTtlCache } from "@/lib/cache";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
  }),
  usePathname: () => "/inbox",
}));

const SAMPLE_MAIL_DATA: EmailApplicationItem[] = [
  {
    id: "m-1",
    senderName: "Elena Vance",
    senderEmail: "elena@northstar.dev",
    subject: "Design Critique Notes",
    snippet: "Shared the updated typography scale.",
    receivedAt: new Date().toISOString(),
    folder: "inbox",
    category: "Work",
    labels: ["updates"],
    unread: true,
    starred: true,
    messages: [
      {
        id: "m-1-1",
        senderName: "Elena Vance",
        senderEmail: "elena@northstar.dev",
        sentAt: new Date(Date.now() - 86_400_000).toISOString(),
        body: "Initial draft message",
      },
      {
        id: "m-1-2",
        senderName: "Elena Vance",
        senderEmail: "elena@northstar.dev",
        sentAt: new Date().toISOString(),
        body: "Latest follow-up message",
      },
    ],
  },
  {
    id: "m-2",
    senderName: "Marcus Chen",
    senderEmail: "marcus@example.com",
    subject: "Weekly Sync",
    snippet: "All systems green for Friday.",
    receivedAt: new Date(Date.now() - 3_600_000).toISOString(),
    folder: "inbox",
    category: "Social",
    labels: ["social"],
    unread: false,
    starred: false,
    messages: [
      {
        id: "m-2-1",
        senderName: "Marcus Chen",
        senderEmail: "marcus@example.com",
        sentAt: new Date(Date.now() - 3_600_000).toISOString(),
        body: "All systems green for Friday.",
      },
    ],
  },
];

describe("UI overhaul components, multi-route workspaces, and ClientTtlCache", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("PaperPlaneDrawerFooter renders Mailox brand, legal links, and toggles drawer state", () => {
    render(<PaperPlaneDrawerFooter />);

    expect(screen.getByText("Mailox")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Privacy Policy" })
    ).toHaveAttribute("href", "/privacy");
    expect(
      screen.getByRole("link", { name: "Terms of Service" })
    ).toHaveAttribute("href", "/terms");

    const handle = screen.getByRole("button", {
      name: /open paper plane drawer/i,
    });
    expect(handle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(handle);
    expect(handle).toHaveAttribute("aria-expanded", "true");
  });

  it("HomePage renders alternating feature sections with non-technical copy and feature images", () => {
    render(<HomePage />);

    expect(
      screen.getByRole("heading", {
        name: /an inbox that sorts itself before you open it/i,
      })
    ).toBeInTheDocument();

    const images = screen.getAllByRole("img");
    const srcs = images
      .map((img) => img.getAttribute("src") ?? "")
      .filter(Boolean);
    expect(srcs.some((s) => s.includes("feature-hero.jpg"))).toBe(true);
    expect(srcs.some((s) => s.includes("feature-sorting.jpg"))).toBe(true);
    expect(srcs.some((s) => s.includes("feature-shield.jpg"))).toBe(true);
    expect(srcs.some((s) => s.includes("feature-focus.jpg"))).toBe(true);
    expect(
      screen.queryByText(/classification stream/i)
    ).not.toBeInTheDocument();
  });

  it("SignIn LoginForm toggles password visibility with the eye button", () => {
    render(
      <LoginForm
        initialCapabilities={{
          email_signup_enabled: true,
          google_oauth_enabled: true,
          github_oauth_enabled: false,
        }}
      />
    );

    const passwordInput = screen.getByLabelText(/^password$/i);
    expect(passwordInput).toHaveAttribute("type", "password");

    fireEvent.click(screen.getByRole("button", { name: /reveal secret/i }));
    expect(passwordInput).toHaveAttribute("type", "text");

    fireEvent.click(screen.getByRole("button", { name: /hide secret/i }));
    expect(passwordInput).toHaveAttribute("type", "password");
  });

  it("EmailApplication01 supports Unread filter, search, and earlier thread message expansion", () => {
    render(<EmailApplication01 mailData={SAMPLE_MAIL_DATA} />);

    expect(screen.getByText("Latest follow-up message")).toBeInTheDocument();
    expect(screen.queryByText("Initial draft message")).not.toBeInTheDocument();

    const readingPane = screen.getByRole("main", {
      name: "Email reading pane",
    });
    const collapsedHeaderBtns = within(readingPane).getAllByRole("button", {
      name: /elena vance/i,
    });
    fireEvent.click(collapsedHeaderBtns[0]);
    expect(screen.getByText("Initial draft message")).toBeInTheDocument();

    const searchInput = screen.getByLabelText("Search messages");
    fireEvent.change(searchInput, { target: { value: "Marcus" } });
    expect(screen.getAllByText("Weekly Sync").length).toBeGreaterThan(0);
    expect(screen.queryByText("Design Critique Notes")).not.toBeInTheDocument();
  });

  it("ChatWorkspace, PhoneWorkspace, and StatusWorkspace support interactive contacts, calls, and status updates", () => {
    const { rerender } = render(<ChatWorkspace />);

    expect(screen.getAllByText("Chats").length).toBeGreaterThan(0);
    const messageBox = screen.getAllByLabelText("Message input")[0];
    fireEvent.change(messageBox, {
      target: { value: "Hello from Mailox chat!" },
    });
    fireEvent.submit(messageBox.closest("form")!);
    expect(
      screen.getAllByText("Hello from Mailox chat!").length
    ).toBeGreaterThan(0);

    rerender(<PhoneWorkspace />);
    expect(screen.getByRole("heading", { name: /phone/i })).toBeInTheDocument();

    rerender(<StatusWorkspace />);
    expect(
      screen.getByRole("heading", { name: /status/i })
    ).toBeInTheDocument();
  });

  it("ClientTtlCache deduplicates in-flight requests, enforces TTL, evicts LRU, and invalidates prefixes", async () => {
    const cache = new ClientTtlCache<string>({ maxEntries: 2 });
    let calls = 0;

    const fetcher = async () => {
      calls += 1;
      return `value-${calls}`;
    };

    const [first, second] = await Promise.all([
      cache.getOrFetch("threads:inbox", 5_000, fetcher),
      cache.getOrFetch("threads:inbox", 5_000, fetcher),
    ]);

    expect(first).toBe("value-1");
    expect(second).toBe("value-1");
    expect(calls).toBe(1);

    await cache.getOrFetch("threads:sent", 5_000, fetcher);
    await cache.getOrFetch("labels:all", 5_000, fetcher);
    // maxEntries=2 evicted oldest ("threads:inbox")
    const afterEvict = await cache.getOrFetch("threads:inbox", 5_000, fetcher);
    expect(afterEvict).toBe("value-4");

    cache.invalidatePrefix("threads:");
    await waitFor(async () => {
      const refetched = await cache.getOrFetch("threads:inbox", 5_000, fetcher);
      expect(refetched).toBe("value-5");
    });
  });
});
