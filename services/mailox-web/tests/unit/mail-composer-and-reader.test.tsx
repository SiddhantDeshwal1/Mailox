import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ComposerModal } from "@/features/composer/ComposerModal";
import { AttachmentPreviewModal } from "@/features/mail/AttachmentPreviewModal";
import { SanitizedMessageFrame } from "@/features/mail/SanitizedMessageFrame";
import { ThreadReaderPane } from "@/features/mail/ThreadReaderPane";
import { UndoSendToast, type UndoSendJob } from "@/features/mail/UndoSendToast";
import type {
  MailAccount,
  MailAttachment,
  MailThreadDetail,
} from "@/lib/mail/types";
import { useAuthStore } from "@/stores/authStore";
import { useMailStore } from "@/stores/mailStore";

const TEST_ACCOUNT: MailAccount = {
  id: "acc-1",
  provider: "gmail",
  email: "owner@gmail.com",
  display_name: "Owner",
  is_default: true,
  is_primary: true,
  status: "active",
};

const TEST_TO = [{ email: "alice@example.com" }];
const EMPTY_RECIPIENTS: Array<{ email: string; name?: string | null }> = [];
const EMPTY_ATTACHMENTS: MailAttachment[] = [];
const TEST_ACCOUNTS: MailAccount[] = [TEST_ACCOUNT];

const TEST_THREAD: MailThreadDetail = {
  id: "thr-100",
  account_id: "acc-1",
  subject: "Architecture Review & Budget",
  snippet: "Please check the attached slides.",
  participants: [{ name: "Elena Vance", email: "elena@northstar.io" }],
  last_message_at: "2026-12-10T10:00:00Z",
  message_count: 2,
  unread_count: 1,
  is_read: false,
  is_starred: false,
  has_attachments: true,
  folder: "inbox",
  classification: {
    category: "Work",
    subcategory: "Meetings",
    confidence: 0.96,
    source: "ai",
  },
  messages: [
    {
      id: "msg-1",
      thread_id: "thr-100",
      account_id: "acc-1",
      from: { name: "Elena Vance", email: "elena@northstar.io" },
      to: [{ email: "owner@gmail.com" }],
      subject: "Architecture Review & Budget",
      snippet: "Earlier note",
      body_text: "Earlier message body",
      body_html: "<p>Earlier message body</p>",
      received_at: "2026-12-10T08:00:00Z",
      is_read: true,
      attachments: [],
    },
    {
      id: "msg-2",
      thread_id: "thr-100",
      account_id: "acc-1",
      from: { name: "Elena Vance", email: "elena@northstar.io" },
      to: [{ email: "owner@gmail.com" }],
      cc: [{ email: "finance@northstar.io" }],
      subject: "Architecture Review & Budget",
      snippet: "Latest message with remote image",
      body_text: "Latest message text",
      body_html:
        '<p>Hello</p><img src="https://tracker.example.com/pixel.png" alt="tracker" />',
      has_remote_images: true,
      received_at: "2026-12-10T10:00:00Z",
      is_read: false,
      attachments: [
        {
          id: "att-clean",
          filename: "notes.txt",
          content_type: "text/plain",
          size_bytes: 120,
          scan_status: "clean",
        },
        {
          id: "att-bad",
          filename: "payload.exe",
          content_type: "application/octet-stream",
          size_bytes: 512,
          scan_status: "infected",
        },
      ],
    },
  ],
};

describe("SanitizedMessageFrame, AttachmentPreviewModal, ThreadReaderPane, ComposerModal, and UndoSendToast", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    useAuthStore.setState({
      accessToken: "jwt-1",
      user: { id: "u-1", email: "owner@mailox.me" },
      workspace: { id: "ws-1", name: "Mailox", org_id: "org-1" },
      status: "authenticated",
    });
    useMailStore.getState().reset();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("blocks remote images in SanitizedMessageFrame until explicitly loaded", () => {
    render(
      <SanitizedMessageFrame
        messageId="msg-2"
        subject="Test"
        bodyHtml='<p>Hello</p><img src="https://evil.example/track.png" />'
        hasRemoteImages
        allowRemoteImages={false}
        attachments={EMPTY_ATTACHMENTS}
      />
    );

    expect(
      screen.getByText(/remote images are blocked for your privacy/i)
    ).toBeInTheDocument();

    const iframe = screen.getByTitle(/email content: test/i);
    expect(iframe).toHaveAttribute("sandbox", "");
    const initialDoc = iframe.getAttribute("srcdoc") || "";
    expect(initialDoc).toContain("img-src blob: data:");
    expect(initialDoc).toContain("data-blocked-src");

    fireEvent.click(
      screen.getByRole("button", { name: /load remote images/i })
    );
    const updatedDoc = iframe.getAttribute("srcdoc") || "";
    expect(updatedDoc).toContain("https://evil.example/track.png");
  });

  it("blocks infected attachments in AttachmentPreviewModal and previews text attachments", async () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <AttachmentPreviewModal
        attachment={{
          id: "att-bad",
          filename: "payload.exe",
          content_type: "application/octet-stream",
          size_bytes: 1024,
          scan_status: "infected",
        }}
        isOpen
        onClose={onClose}
      />
    );

    expect(
      screen.getByText(/attachment blocked by security scan/i)
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /download/i })
    ).not.toBeInTheDocument();

    fetchMock.mockResolvedValueOnce(
      new Response("Meeting notes line 1", {
        status: 200,
        headers: { "Content-Type": "text/plain" },
      })
    );

    rerender(
      <AttachmentPreviewModal
        attachment={{
          id: "att-txt",
          filename: "notes.txt",
          content_type: "text/plain",
          size_bytes: 20,
          scan_status: "clean",
        }}
        isOpen
        onClose={onClose}
      />
    );

    await waitFor(() => {
      expect(screen.getByText("Meeting notes line 1")).toBeInTheDocument();
    });
  });

  it("renders ThreadReaderPane, triggers actions, and gates AI summary on explicit consent", async () => {
    const onReply = vi.fn();
    const onAction = vi.fn();
    const onGrantAiConsent = vi.fn().mockResolvedValue(undefined);

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ summary: "Budget approved for Q1." }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );

    render(
      <ThreadReaderPane
        thread={TEST_THREAD}
        aiEnabled
        aiConsentGranted={false}
        onReply={onReply}
        onAction={onAction}
        onGrantAiConsent={onGrantAiConsent}
      />
    );

    expect(
      screen.getByRole("heading", { name: /architecture review & budget/i })
    ).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("button", { name: /^reply$/i })[0]);
    expect(onReply).toHaveBeenCalledWith(TEST_THREAD.messages[1]);

    fireEvent.click(screen.getByRole("button", { name: /archive/i }));
    expect(onAction).toHaveBeenCalledWith("archive", undefined);

    fireEvent.click(screen.getByRole("button", { name: /summarize thread/i }));
    expect(
      screen.getByRole("dialog", { name: /enable mailox ai assistance/i })
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: /enable ai & summarize/i })
    );

    await waitFor(() => {
      expect(onGrantAiConsent).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Budget approved for Q1.")).toBeInTheDocument();
    });
  });

  it("handles ComposerModal autosave 409 conflict resolution and scheduled send", async () => {
    const onSent = vi.fn();
    const onClose = vi.fn();

    // 1. First autosave creates draft-1
    // 2. Second autosave gets 409 REVISION_CONFLICT
    // 3. Keep mine saves with latest revision 2
    // 4. Scheduled send posts /api/v1/mail/send
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "draft-1",
            account_id: "acc-1",
            to: ["alice@example.com"],
            subject: "First draft",
            body_html: "<p>Local</p>",
            body_text: "Local",
            revision: 1,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: "REVISION_CONFLICT",
            detail: "Draft modified elsewhere",
            latest_draft: {
              id: "draft-1",
              account_id: "acc-1",
              to: ["alice@example.com"],
              subject: "Server title",
              body_html: "<p>Server</p>",
              body_text: "Server",
              revision: 2,
            },
          }),
          { status: 409, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "draft-1",
            account_id: "acc-1",
            to: ["alice@example.com"],
            subject: "Updated locally",
            body_html: "<p>Local</p>",
            body_text: "Local",
            revision: 3,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "send-sched-1",
            status: "scheduled",
            scheduled_at: "2026-12-11T08:00:00Z",
          }),
          { status: 202, headers: { "Content-Type": "application/json" } }
        )
      );

    render(
      <ComposerModal
        isOpen
        onClose={onClose}
        accounts={TEST_ACCOUNTS}
        defaultAccountId="acc-1"
        initialTo={TEST_TO}
        initialCc={EMPTY_RECIPIENTS}
        initialBcc={EMPTY_RECIPIENTS}
        initialSubject="First draft"
        onSent={onSent}
      />
    );

    // Wait for initialization timer (50ms)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 70));
    });

    // Switch to plain text and edit to trigger autosave
    fireEvent.click(screen.getByRole("button", { name: /plain text/i }));
    fireEvent.change(
      screen.getByRole("textbox", { name: /message body \(plain text\)/i }),
      { target: { value: "First body" } }
    );

    await waitFor(
      () => {
        expect(screen.getByText("Saved")).toBeInTheDocument();
      },
      { timeout: 3000 }
    );

    // Edit subject to trigger second autosave -> 409 conflict
    fireEvent.change(screen.getByLabelText(/^subject$/i), {
      target: { value: "Updated locally" },
    });

    await waitFor(
      () => {
        expect(
          screen.getByText(
            /updated elsewhere — reload server draft or keep mine/i
          )
        ).toBeInTheDocument();
      },
      { timeout: 3000 }
    );

    // Resolve conflict with "Keep mine"
    fireEvent.click(screen.getByRole("button", { name: /keep mine/i }));

    await waitFor(() => {
      expect(screen.getByText("Saved")).toBeInTheDocument();
    });

    // Trigger scheduled send
    fireEvent.click(screen.getByRole("button", { name: /^schedule$/i }));
    fireEvent.click(screen.getByRole("button", { name: /tomorrow morning/i }));

    await waitFor(() => {
      expect(onSent).toHaveBeenCalledWith(
        expect.objectContaining({ status: "scheduled" })
      );
      expect(onClose).toHaveBeenCalled();
    });
  });

  it("cancels undo_pending job on UndoSendToast click and restores draft", async () => {
    const onUndoSuccess = vi.fn();
    const onExpired = vi.fn();
    const onDismiss = vi.fn();

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));

    const job: UndoSendJob = {
      id: "job-undo-1",
      accountId: "acc-1",
      to: [{ email: "bob@example.com" }],
      subject: "Quick question",
      bodyText: "Hello Bob",
      undoSeconds: 10,
      createdAtMs: Date.now(),
    };

    render(
      <UndoSendToast
        job={job}
        onUndoSuccess={onUndoSuccess}
        onExpired={onExpired}
        onDismiss={onDismiss}
      />
    );

    expect(
      screen.getByText(/sending to bob@example\.com in/i)
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^undo$/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/mail/send-jobs/job-undo-1/cancel",
        expect.objectContaining({ method: "POST" })
      );
      expect(onUndoSuccess).toHaveBeenCalledWith(job);
    });
  });
});
