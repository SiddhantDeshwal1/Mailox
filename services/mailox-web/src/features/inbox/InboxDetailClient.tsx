"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { LogoutButton } from "@/features/auth/LogoutButton";
import { ComposerModal } from "@/features/composer/ComposerModal";
import { EmailDetailView } from "@/features/inbox/EmailDetailView";
import { ThreadReaderPane } from "@/features/mail/ThreadReaderPane";
import { UndoSendToast, type UndoSendJob } from "@/features/mail/UndoSendToast";
import {
  fetchAuthCapabilities,
  getMailPreferences,
  getMailThread,
  listMailAccounts,
  mutateMailThread,
  updateMailPreferences,
} from "@/lib/apiClient";
import type {
  MailAccount,
  MailMessage,
  MailThreadDetail,
  SendMailResponse,
  ThreadActionType,
} from "@/lib/mail/types";
import type { MockEmail } from "@/lib/mock-data/emails";
import { AuthGuard } from "@/providers/AuthGuard";
import { useAuthStore } from "@/stores/authStore";
import { useMailStore } from "@/stores/mailStore";

export interface InboxDetailClientProps {
  email?: MockEmail;
  threadId?: string;
  gmailConnectEnabled?: boolean;
  aiEnabled?: boolean;
}

const EMPTY_RECIPIENTS: Array<{ email: string; name?: string | null }> = [];

function formatReplySubject(subject: string, prefix: "Re:" | "Fwd:"): string {
  const trimmed = subject.trim();
  const pattern = prefix === "Re:" ? /^re:/i : /^(fwd|fw):/i;
  if (pattern.test(trimmed)) {
    return trimmed;
  }
  return trimmed ? `${prefix} ${trimmed}` : prefix;
}

function AuthenticatedEmailDetail({
  email,
  threadId: explicitThreadId,
  gmailConnectEnabled: initialGmailEnabled,
  aiEnabled: initialAiEnabled,
}: InboxDetailClientProps) {
  const router = useRouter();
  const params = useParams<{ id?: string }>();
  const user = useAuthStore((state) => state.user);

  const preferences = useMailStore((s) => s.preferences);
  const setPreferences = useMailStore((s) => s.setPreferences);
  const composer = useMailStore((s) => s.composer);
  const openComposer = useMailStore((s) => s.openComposer);
  const closeComposer = useMailStore((s) => s.closeComposer);

  const resolvedThreadId =
    explicitThreadId ??
    (typeof params?.id === "string" ? params.id : (email?.id ?? ""));

  const [gmailEnabled, setGmailEnabled] = useState<boolean>(
    initialGmailEnabled ?? !email
  );
  const [aiEnabled, setAiEnabled] = useState<boolean>(
    initialAiEnabled ?? false
  );
  const [thread, setThread] = useState<MailThreadDetail | null>(null);
  const [accounts, setAccounts] = useState<MailAccount[]>([]);
  const [loading, setLoading] = useState<boolean>(
    Boolean(initialGmailEnabled ?? !email)
  );
  const [error, setError] = useState<string | null>(null);
  const [undoSendJob, setUndoSendJob] = useState<UndoSendJob | null>(null);
  const lastSavedDraftRef = useRef<{
    id?: string;
    to: Array<{ email: string; name?: string | null }>;
    cc: Array<{ email: string; name?: string | null }>;
    bcc: Array<{ email: string; name?: string | null }>;
    subject: string;
    bodyHtml: string;
    bodyText: string;
  } | null>(null);

  useEffect(() => {
    if (initialGmailEnabled !== undefined && initialAiEnabled !== undefined) {
      return;
    }
    let cancelled = false;
    void fetchAuthCapabilities().then((caps) => {
      if (cancelled) {
        return;
      }
      if (initialGmailEnabled === undefined) {
        setGmailEnabled(Boolean(caps.gmail_connect_enabled) || !email);
      }
      if (initialAiEnabled === undefined) {
        setAiEnabled(Boolean(caps.ai_enabled));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [email, initialAiEnabled, initialGmailEnabled]);

  useEffect(() => {
    if (!gmailEnabled || !resolvedThreadId) {
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);

    void Promise.all([
      getMailThread(resolvedThreadId),
      listMailAccounts().catch(() => [] as MailAccount[]),
      getMailPreferences().catch(() => null),
    ])
      .then(([threadRes, accountsRes, prefsRes]) => {
        if (cancelled) {
          return;
        }
        setThread(threadRes);
        setAccounts(accountsRes);
        if (prefsRes) {
          setPreferences(prefsRes);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "Unable to load conversation thread."
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [gmailEnabled, resolvedThreadId, setPreferences]);

  const defaultAccount = useMemo(
    () =>
      accounts.find((a) => a.is_default || a.is_primary) ?? accounts[0] ?? null,
    [accounts]
  );

  if (!user) {
    return null;
  }

  function handleOpenReply(
    message: MailMessage,
    mode: "reply" | "reply_all" | "forward"
  ) {
    openComposer({
      mode,
      accountId: message.account_id,
      threadId: message.thread_id,
      inReplyToMessageId: message.id,
      initialTo:
        mode === "forward"
          ? []
          : message.reply_to && message.reply_to.length > 0
            ? message.reply_to
            : [message.from],
      initialCc: mode === "reply_all" ? (message.cc ?? []) : [],
      initialSubject: formatReplySubject(
        message.subject,
        mode === "forward" ? "Fwd:" : "Re:"
      ),
      initialBodyText: message.body_text
        ? `\n\n> ${message.body_text.split("\n").join("\n> ")}`
        : "",
    });
  }

  async function handleAction(
    action: ThreadActionType,
    options?: { snoozedUntil?: string; folder?: string }
  ) {
    if (!thread) {
      return;
    }
    await mutateMailThread(thread.id, {
      action,
      snoozed_until: options?.snoozedUntil,
      folder: options?.folder,
    });
    if (
      action === "archive" ||
      action === "trash" ||
      action === "snooze" ||
      action === "mark_spam"
    ) {
      router.push("/inbox");
      return;
    }
    if (action === "star") {
      setThread({ ...thread, is_starred: true });
    } else if (action === "unstar") {
      setThread({ ...thread, is_starred: false });
    } else if (action === "mark_read") {
      setThread({ ...thread, is_read: true, unread_count: 0 });
    } else if (action === "mark_unread") {
      setThread({ ...thread, is_read: false, unread_count: 1 });
    }
  }

  function handleSentResult(result: SendMailResponse) {
    if (
      !result.scheduled_at &&
      (result.status === "undo_pending" || result.status === "queued")
    ) {
      const undoSeconds = preferences.undo_send_seconds ?? 8;
      if (undoSeconds > 0 && result.id) {
        const saved = lastSavedDraftRef.current;
        const subjectEl =
          typeof document !== "undefined"
            ? (document.getElementById(
                "composer-subject"
              ) as HTMLInputElement | null)
            : null;
        const plainBodyEl =
          typeof document !== "undefined"
            ? (document.querySelector(
                'textarea[aria-label="Message body (plain text)"]'
              ) as HTMLTextAreaElement | null)
            : null;
        const chipButtons =
          typeof document !== "undefined"
            ? Array.from(
                document.querySelectorAll(
                  '[aria-labelledby="composer-modal-title"] button[aria-label^="Remove "]'
                )
              )
            : [];
        const domTo = chipButtons
          .map((btn) =>
            (btn.getAttribute("aria-label") || "")
              .replace(/^Remove\s+/i, "")
              .trim()
          )
          .filter((email) => email.includes("@"))
          .map((email) => ({ email }));

        setUndoSendJob({
          id: result.id,
          accountId: composer.accountId || defaultAccount?.id || "",
          draftId: saved?.id ?? composer.draftId ?? null,
          threadId: composer.threadId ?? result.thread_id ?? null,
          inReplyToMessageId: composer.inReplyToMessageId ?? null,
          to:
            domTo.length > 0
              ? domTo
              : saved?.to?.length
                ? saved.to
                : (composer.initialTo ?? []),
          cc: saved?.cc ?? composer.initialCc ?? [],
          bcc: saved?.bcc ?? composer.initialBcc ?? [],
          subject:
            subjectEl?.value ?? saved?.subject ?? composer.initialSubject ?? "",
          bodyHtml: saved?.bodyHtml ?? composer.initialBodyHtml ?? "",
          bodyText:
            plainBodyEl?.value ??
            saved?.bodyText ??
            composer.initialBodyText ??
            "",
          undoSeconds,
          createdAtMs: Date.now(),
        });
      }
    }
    lastSavedDraftRef.current = null;
  }

  return (
    <div className="bg-paper text-ink flex min-h-screen flex-col">
      <header className="border-hairline bg-card h-14 border-b">
        <div className="mx-auto flex h-full w-full max-w-5xl items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-center gap-4">
            <Link
              href="/inbox"
              className="border-hairline bg-paper text-ink-secondary hover:border-hairline-strong hover:bg-raised hover:text-ink focus-visible:ring-accent inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
            >
              <ArrowLeft
                className="text-ink-muted h-4 w-4"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span>Back to Inbox</span>
            </Link>
            <Link
              href="/inbox"
              className="focus-visible:ring-accent hidden items-center rounded-md focus-visible:ring-2 focus-visible:outline-none sm:inline-flex"
            >
              <BrandLogo size="sm" />
            </Link>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-ink-muted hidden font-mono text-xs md:inline">
              {user.email}
            </span>
            <LogoutButton />
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-4 py-6 sm:px-6">
        <div className="border-hairline bg-card flex flex-1 flex-col overflow-hidden rounded-xl border">
          {gmailEnabled ? (
            <ThreadReaderPane
              thread={thread}
              isLoading={loading}
              error={error}
              timezone={preferences.timezone}
              blockRemoteImages={preferences.block_remote_images}
              aiEnabled={aiEnabled}
              aiConsentGranted={preferences.ai_consent_granted}
              onBack={() => router.push("/inbox")}
              onRetry={() => {
                if (resolvedThreadId) {
                  setLoading(true);
                  void getMailThread(resolvedThreadId)
                    .then((res) => setThread(res))
                    .catch((err) =>
                      setError(
                        err instanceof Error
                          ? err.message
                          : "Unable to load thread."
                      )
                    )
                    .finally(() => setLoading(false));
                }
              }}
              onReply={(msg) => handleOpenReply(msg, "reply")}
              onReplyAll={(msg) => handleOpenReply(msg, "reply_all")}
              onForward={(msg) => handleOpenReply(msg, "forward")}
              onAction={handleAction}
              onGrantAiConsent={async () => {
                const updated = await updateMailPreferences({
                  ai_consent_granted: true,
                });
                setPreferences(updated);
              }}
            />
          ) : email ? (
            <EmailDetailView email={email} />
          ) : null}
        </div>
      </main>

      <ComposerModal
        isOpen={composer.isOpen}
        onClose={closeComposer}
        accounts={accounts}
        defaultAccountId={composer.accountId ?? defaultAccount?.id ?? null}
        mode={composer.mode}
        draftId={composer.draftId}
        threadId={composer.threadId}
        inReplyToMessageId={composer.inReplyToMessageId}
        initialTo={composer.initialTo ?? EMPTY_RECIPIENTS}
        initialCc={composer.initialCc ?? EMPTY_RECIPIENTS}
        initialBcc={composer.initialBcc ?? EMPTY_RECIPIENTS}
        initialSubject={composer.initialSubject}
        initialBodyText={composer.initialBodyText}
        initialBodyHtml={composer.initialBodyHtml}
        timezone={preferences.timezone}
        aiEnabled={aiEnabled}
        aiConsentGranted={preferences.ai_consent_granted}
        onGrantAiConsent={async () => {
          const updated = await updateMailPreferences({
            ai_consent_granted: true,
          });
          setPreferences(updated);
        }}
        onDraftSaved={(draft) => {
          lastSavedDraftRef.current = {
            id: draft.id,
            to: draft.to,
            cc: draft.cc,
            bcc: draft.bcc,
            subject: draft.subject,
            bodyHtml: draft.body_html,
            bodyText: draft.body_text,
          };
        }}
        onSent={handleSentResult}
      />

      <UndoSendToast
        job={undoSendJob}
        onUndoSuccess={(job) => {
          setUndoSendJob(null);
          openComposer({
            mode: job.draftId ? "draft" : "new",
            accountId: job.accountId,
            draftId: job.draftId ?? null,
            threadId: job.threadId ?? null,
            inReplyToMessageId: job.inReplyToMessageId ?? null,
            initialTo: job.to,
            initialCc: job.cc,
            initialBcc: job.bcc,
            initialSubject: job.subject,
            initialBodyHtml: job.bodyHtml,
            initialBodyText: job.bodyText,
          });
        }}
        onExpired={() => setUndoSendJob(null)}
        onDismiss={() => setUndoSendJob(null)}
      />
    </div>
  );
}

export function InboxDetailClient(props: InboxDetailClientProps) {
  return (
    <AuthGuard mode="protected">
      <AuthenticatedEmailDetail {...props} />
    </AuthGuard>
  );
}
