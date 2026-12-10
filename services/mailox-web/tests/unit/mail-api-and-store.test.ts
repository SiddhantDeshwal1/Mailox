import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  batchMutateMailThreads,
  cancelScheduledMessage,
  createMailDraft,
  disconnectMailAccount,
  generateAiCompose,
  getMailPreferences,
  getMailThread,
  listMailAccounts,
  listMailThreads,
  listScheduledMessages,
  mutateMailThread,
  sendMailMessage,
  setDefaultMailAccount,
  startGmailConnect,
  subscribeMailEvents,
  summarizeMailThread,
  triggerMailSync,
  updateMailAccount,
  updateMailDraft,
  updateMailPreferences,
} from "@/lib/apiClient";
import type { MailAccount, MailThreadSummary } from "@/lib/mail/types";
import { useAuthStore } from "@/stores/authStore";
import { useMailStore } from "@/stores/mailStore";

const SAMPLE_ACCOUNT: MailAccount = {
  id: "acc-1",
  provider: "gmail",
  email: "owner@gmail.com",
  display_name: "Owner Gmail",
  is_default: true,
  is_primary: true,
  status: "active",
  sync_status: "idle",
};

const SAMPLE_THREAD: MailThreadSummary = {
  id: "thr-1",
  account_id: "acc-1",
  subject: "Quarterly roadmap review",
  snippet: "Please review the Q2 deliverables before Thursday.",
  participants: [{ name: "Elena Vance", email: "elena@example.com" }],
  last_message_at: "2026-12-10T09:00:00Z",
  message_count: 2,
  unread_count: 1,
  is_read: false,
  is_starred: false,
  has_attachments: true,
  folder: "inbox",
  classification: {
    category: "Work",
    subcategory: "Planning",
    confidence: 0.94,
    source: "ai",
  },
};

describe("useMailStore and mail apiClient helpers", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    useAuthStore.setState({
      accessToken: "jwt-access-1",
      user: { id: "u-1", email: "owner@mailox.me", role: "owner" },
      workspace: { id: "ws-1", name: "Mailox", org_id: "org-1" },
      status: "authenticated",
    });
    useMailStore.getState().reset();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("manages accounts, threads, selection, composer, and SSE events in useMailStore", () => {
    const store = useMailStore.getState();

    store.setAccounts([SAMPLE_ACCOUNT]);
    expect(useMailStore.getState().accounts).toHaveLength(1);

    store.setThreads([SAMPLE_THREAD], "cursor-2");
    expect(useMailStore.getState().threads).toHaveLength(1);
    expect(useMailStore.getState().nextCursor).toBe("cursor-2");

    // Deduplicates threads on append
    store.appendThreads(
      [
        SAMPLE_THREAD,
        { ...SAMPLE_THREAD, id: "thr-2", subject: "Follow-up invoice" },
      ],
      null
    );
    expect(useMailStore.getState().threads.map((t) => t.id)).toEqual([
      "thr-1",
      "thr-2",
    ]);

    store.setSelectedThreadId("thr-1");
    store.toggleThreadSelection("thr-1");
    expect(useMailStore.getState().selectedThreadIds).toEqual(["thr-1"]);

    store.selectAllThreads();
    expect(useMailStore.getState().selectedThreadIds).toEqual([
      "thr-1",
      "thr-2",
    ]);

    // Removing active thread advances selectedThreadId cleanly
    store.removeThreads(["thr-1"]);
    expect(useMailStore.getState().selectedThreadId).toBe("thr-2");
    expect(useMailStore.getState().selectedThreadIds).toEqual(["thr-2"]);

    // SSE events update account sync status and thread classification
    store.applySseEvent({ type: "sync.started", account_id: "acc-1" });
    expect(useMailStore.getState().accounts[0].status).toBe("syncing");

    store.applySseEvent({
      type: "sync.completed",
      account_id: "acc-1",
      timestamp: "2026-12-10T09:05:00Z",
    });
    expect(useMailStore.getState().accounts[0].status).toBe("connected");

    store.applySseEvent({
      type: "classification.updated",
      thread_id: "thr-2",
      data: {
        classification: {
          category: "Finance",
          subcategory: "Invoices",
          confidence: 0.98,
        },
      },
    });
    expect(useMailStore.getState().threads[0].classification?.category).toBe(
      "Finance"
    );

    store.openComposer({
      mode: "reply",
      accountId: "acc-1",
      initialSubject: "Re: Follow-up invoice",
    });
    expect(useMailStore.getState().composer.isOpen).toBe(true);
    expect(useMailStore.getState().composer.mode).toBe("reply");
    store.closeComposer();
    expect(useMailStore.getState().composer.isOpen).toBe(false);
  });

  it("normalizes accounts, triggers sync, sets default, and disconnects", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            accounts: [
              {
                account_id: "acc-9",
                email: "work@gmail.com",
                is_primary: true,
                needs_reauth: false,
                status: "active",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            authorization_url: "https://accounts.google.com/o/oauth2/v2/auth",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "queued", job_id: "job-1" }), {
          status: 202,
          headers: { "Content-Type": "application/json" },
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            account: {
              id: "acc-9",
              email: "work@gmail.com",
              is_primary: true,
              signature: "Best, Team",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    const accounts = await listMailAccounts();
    expect(accounts[0]).toMatchObject({
      id: "acc-9",
      email: "work@gmail.com",
      is_default: true,
    });

    const start = await startGmailConnect("acc-9");
    expect(start.authorization_url).toContain("accounts.google.com");

    const syncRes = await triggerMailSync("acc-9");
    expect(syncRes.status).toBe("queued");

    const updated = await updateMailAccount("acc-9", {
      signature: "Best, Team",
    });
    expect(updated.signature).toBe("Best, Team");

    await disconnectMailAccount("acc-9");

    const setDefaultSpy = fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: "acc-9",
          email: "work@gmail.com",
          is_primary: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    await setDefaultMailAccount("acc-9");
    expect(setDefaultSpy).toHaveBeenCalled();
  });

  it("fetches threads, searches, mutates threads, and handles draft 409 conflicts", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            threads: [
              {
                id: "thr-10",
                account_id: "acc-1",
                subject: "Invoice 2026",
                snippet: "Attached PDF",
                sender_email: "billing@vendor.io",
                sender_name: "Vendor Billing",
                unread: true,
                starred: true,
                category: "Finance",
                subcategory: "Billing",
                confidence: 0.96,
              },
            ],
            next_cursor: "cur-2",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ threads: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            thread: { id: "thr-10", subject: "Invoice 2026" },
            messages: [
              {
                id: "msg-1",
                thread_id: "thr-10",
                account_id: "acc-1",
                from: { email: "billing@vendor.io", name: "Vendor" },
                to: [{ email: "owner@gmail.com" }],
                subject: "Invoice 2026",
                body_html_sanitized: "<p>Hello</p>",
                received_at: "2026-12-10T08:00:00Z",
                is_read: true,
                attachments: [],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, updated_count: 1 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, updated_count: 2 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "draft-1",
            account_id: "acc-1",
            to: ["alice@example.com"],
            subject: "Hello",
            body_html: "<p>Hi</p>",
            body_text: "Hi",
            revision: 1,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: "REVISION_CONFLICT",
            detail: "Draft updated in another tab",
            latest_draft: {
              id: "draft-1",
              account_id: "acc-1",
              to: ["alice@example.com"],
              subject: "Server Subject",
              body_html: "<p>Server</p>",
              body_text: "Server",
              revision: 2,
            },
          }),
          { status: 409, headers: { "Content-Type": "application/json" } }
        )
      );

    const listRes = await listMailThreads({
      folder: "inbox",
      category: "Finance",
      q: "Invoice",
    });
    expect(listRes.items[0]).toMatchObject({
      id: "thr-10",
      is_read: false,
      is_starred: true,
      classification: { category: "Finance", subcategory: "Billing" },
    });

    await listMailThreads({ has_attachment: true, q: "receipt" });
    expect(String(fetchMock.mock.calls[1][0])).toContain("/api/v1/mail/search");

    const detail = await getMailThread("thr-10");
    expect(detail.messages).toHaveLength(1);
    expect(detail.messages[0].body_html).toBe("<p>Hello</p>");

    await mutateMailThread("thr-10", { action: "restore" });
    expect(JSON.parse(String(fetchMock.mock.calls[3][1]?.body))).toMatchObject({
      action: "untrash",
    });

    await batchMutateMailThreads({
      thread_ids: ["thr-10", "thr-11"],
      action: "archive",
    });

    const createdDraft = await createMailDraft({
      account_id: "acc-1",
      to: [{ email: "alice@example.com" }],
      subject: "Hello",
      body_html: "<p>Hi</p>",
      body_text: "Hi",
    });
    expect(createdDraft.revision).toBe(1);

    await expect(
      updateMailDraft("draft-1", {
        account_id: "acc-1",
        to: [{ email: "alice@example.com" }],
        subject: "Stale",
        body_html: "<p>Stale</p>",
        body_text: "Stale",
        revision: 1,
      })
    ).rejects.toMatchObject({
      status: 409,
      code: "REVISION_CONFLICT",
    });
  });

  it("sends messages with Idempotency-Key, handles preferences, AI endpoints, and SSE", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "send-1",
            status: "undo_pending",
            thread_id: "thr-1",
          }),
          { status: 202, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            send_jobs: [
              {
                id: "sched-1",
                account_id: "acc-1",
                to: ["bob@example.com"],
                subject: "Tomorrow update",
                scheduled_at: "2026-12-11T08:00:00Z",
                status: "scheduled",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            timezone: "Europe/Zurich",
            block_remote_images: true,
            ai_consent_granted: false,
            density: "compact",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            timezone: "Europe/Zurich",
            block_remote_images: true,
            ai_consent_granted: true,
            density: "compact",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ summary: "Key takeaway." }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ rewritten_text: "Concise reply." }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );

    const sendRes = await sendMailMessage({
      account_id: "acc-1",
      to: [{ email: "bob@example.com" }],
      subject: "Hi",
      body_html: "<p>Hi</p>",
      body_text: "Hi",
      idempotency_key: "idem-key-123",
    });
    expect(sendRes.status).toBe("undo_pending");
    const sendHeaders = new Headers(fetchMock.mock.calls[0][1]?.headers);
    expect(sendHeaders.get("Idempotency-Key")).toBe("idem-key-123");

    const scheduled = await listScheduledMessages();
    expect(scheduled[0].id).toBe("sched-1");
    await cancelScheduledMessage("sched-1");

    const prefs = await getMailPreferences();
    expect(prefs.density).toBe("compact");
    const updatedPrefs = await updateMailPreferences({
      ai_consent_granted: true,
    });
    expect(updatedPrefs.ai_consent_granted).toBe(true);

    const summary = await summarizeMailThread("thr-1");
    expect(summary.summary).toBe("Key takeaway.");
    const rewrite = await generateAiCompose({
      action: "rewrite",
      current_text: "Long draft",
      tone: "concise",
    });
    expect(rewrite.body_text).toBe("Concise reply.");

    // Verify SSE uses Authorization header, never token in URL query
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            'id: ev-1\nevent: sync.completed\ndata: {"account_id":"acc-1"}\n\n'
          )
        );
        controller.close();
      },
    });

    fetchMock.mockResolvedValueOnce(
      new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      })
    );

    const receivedEvents: string[] = [];
    const unsubscribe = subscribeMailEvents({
      accountId: "acc-1",
      maxRetries: 0,
      onEvent: (ev) => receivedEvents.push(ev.type),
    });

    await new Promise((r) => setTimeout(r, 30));
    unsubscribe();

    const sseCall = fetchMock.mock.calls[fetchMock.mock.calls.length - 1];
    expect(String(sseCall[0])).toBe("/api/v1/mail/events?account_id=acc-1");
    expect(String(sseCall[0])).not.toContain("jwt-access-1");
    const sseHeaders = new Headers(sseCall[1]?.headers);
    expect(sseHeaders.get("Authorization")).toBe("Bearer jwt-access-1");
    expect(receivedEvents).toContain("sync.completed");
  });

  it("constructs ApiError with details", () => {
    const err = new ApiError("Conflict", {
      status: 409,
      code: "REVISION_CONFLICT",
      details: { revision: 4 },
    });
    expect(err.status).toBe(409);
    expect(err.details).toEqual({ revision: 4 });
  });
});
