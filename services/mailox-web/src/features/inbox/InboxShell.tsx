"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Archive,
  Briefcase,
  CalendarClock,
  Clock,
  ExternalLink,
  FileEdit,
  GraduationCap,
  Inbox,
  Landmark,
  Link2,
  Loader2,
  Mail,
  Menu,
  PenSquare,
  Plane,
  RefreshCw,
  Search,
  Send,
  Settings,
  ShieldAlert,
  ShieldBan,
  ShoppingBag,
  Sparkles,
  Star,
  Tag,
  Trash2,
  User,
  Users,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { CategoryBadge } from "@/components/CategoryBadge";
import { PreviewBadge } from "@/components/PreviewBadge";
import {
  ConnectGmailCard,
  type SyncProgressState,
} from "@/features/accounts/ConnectGmailCard";
import { MailboxAccountsManager } from "@/features/accounts/MailboxAccountsManager";
import { ConnectedAccountsModal } from "@/features/auth/ConnectedAccountsModal";
import { LogoutButton } from "@/features/auth/LogoutButton";
import { ComposerModal } from "@/features/composer/ComposerModal";
import { EmailDetailView } from "@/features/inbox/EmailDetailView";
import { ThreadReaderPane } from "@/features/mail/ThreadReaderPane";
import { UndoSendToast, type UndoSendJob } from "@/features/mail/UndoSendToast";
import { VirtualizedThreadList } from "@/features/mail/VirtualizedThreadList";
import {
  apiFetch,
  batchMutateMailThreads,
  cancelScheduledMessage,
  getMailCounts,
  getMailLabels,
  getMailPreferences,
  getMailThread,
  listMailAccounts,
  listMailThreads,
  listScheduledMessages,
  mutateMailThread,
  subscribeMailEvents,
  triggerMailSync,
  updateMailPreferences,
} from "@/lib/apiClient";
import type { AuthUser, AuthWorkspace } from "@/lib/auth";
import type {
  EmailAddress,
  MailFolder,
  MailLabel,
  MailMessage,
  MailSseEvent,
  MailThreadSummary,
  ScheduledMessage,
  SendMailResponse,
  ThreadActionType,
} from "@/lib/mail/types";
import {
  MAIL_CATEGORIES,
  type MailCategory,
  type MockEmail,
} from "@/lib/mock-data/emails";
import { useMailStore } from "@/stores/mailStore";

export interface InboxShellProps {
  user: AuthUser;
  workspace?: AuthWorkspace | null;
  emails?: MockEmail[];
  initialCategory?: MailCategory;
  initialSelectedId?: string;
  gmailConnectEnabled?: boolean;
  aiEnabled?: boolean;
  mailboxConnectStatus?: string | null;
}

const CATEGORY_ICONS: Record<MailCategory, LucideIcon> = {
  All: Inbox,
  Work: Briefcase,
  Finance: Landmark,
  Purchases: ShoppingBag,
  Travel: Plane,
  Education: GraduationCap,
  Security: ShieldAlert,
  Social: Users,
  Promotions: Tag,
  Spam: ShieldBan,
  Personal: User,
};

const SYSTEM_FOLDERS: readonly {
  id: MailFolder;
  label: string;
  icon: LucideIcon;
}[] = [
  { id: "inbox", label: "Inbox", icon: Inbox },
  { id: "starred", label: "Starred", icon: Star },
  { id: "sent", label: "Sent", icon: Send },
  { id: "drafts", label: "Drafts", icon: FileEdit },
  { id: "scheduled", label: "Scheduled", icon: CalendarClock },
  { id: "snoozed", label: "Snoozed", icon: Clock },
  { id: "archive", label: "Archive", icon: Archive },
  { id: "spam", label: "Spam", icon: ShieldBan },
  { id: "trash", label: "Trash", icon: Trash2 },
] as const;

interface CategoryCounts {
  total: number;
  unread: number;
}

const EMPTY_RECIPIENTS: EmailAddress[] = [];

function formatReplySubject(subject: string, prefix: "Re:" | "Fwd:"): string {
  const trimmed = subject.trim();
  const pattern = prefix === "Re:" ? /^re:/i : /^(fwd|fw):/i;
  if (pattern.test(trimmed)) {
    return trimmed;
  }
  return trimmed ? `${prefix} ${trimmed}` : prefix;
}

function dedupeAddresses(
  list: EmailAddress[],
  excludeEmails: Set<string>
): EmailAddress[] {
  const seen = new Set<string>();
  const result: EmailAddress[] = [];
  for (const addr of list) {
    const normalized = addr.email.trim().toLowerCase();
    if (!normalized || excludeEmails.has(normalized) || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    result.push(addr);
  }
  return result;
}

function buildQuotedReplyText(message: MailMessage): string {
  const sender = message.from.name
    ? `${message.from.name} <${message.from.email}>`
    : message.from.email;
  const original = message.body_text || "";
  const quotedLines = original
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return `\n\nOn ${message.received_at}, ${sender} wrote:\n${quotedLines}`;
}

export function InboxShell({
  user,
  workspace,
  emails = [],
  initialCategory = "All",
  initialSelectedId,
  gmailConnectEnabled = false,
  aiEnabled = false,
  mailboxConnectStatus = null,
}: InboxShellProps) {
  const router = useRouter();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const lastSavedDraftRef = useRef<{
    id?: string;
    to: EmailAddress[];
    cc: EmailAddress[];
    bcc: EmailAddress[];
    subject: string;
    bodyHtml: string;
    bodyText: string;
  } | null>(null);

  // Preview state (used when gmailConnectEnabled is false or user chose preview fallback)
  const [previewFallbackActive, setPreviewFallbackActive] = useState(false);
  const [previewCategory, setPreviewCategory] =
    useState<MailCategory>(initialCategory);
  const [previewSelectedId, setPreviewSelectedId] = useState<string | null>(
    () => {
      if (
        initialSelectedId &&
        emails.some((email) => email.id === initialSelectedId)
      ) {
        return initialSelectedId;
      }
      return emails[0]?.id ?? null;
    }
  );

  // Live mail store state
  const accounts = useMailStore((s) => s.accounts);
  const accountsLoading = useMailStore((s) => s.accountsLoading);
  const activeAccountId = useMailStore((s) => s.activeAccountId);
  const activeFolder = useMailStore((s) => s.activeFolder);
  const activeCategory = useMailStore((s) => s.activeCategory);
  const searchQuery = useMailStore((s) => s.searchQuery);
  const unreadOnly = useMailStore((s) => s.unreadOnly);
  const threads = useMailStore((s) => s.threads);
  const threadsLoading = useMailStore((s) => s.threadsLoading);
  const threadsError = useMailStore((s) => s.threadsError);
  const nextCursor = useMailStore((s) => s.nextCursor);
  const selectedThreadId = useMailStore((s) => s.selectedThreadId);
  const selectedThreadIds = useMailStore((s) => s.selectedThreadIds);
  const threadDetailsById = useMailStore((s) => s.threadDetailsById);
  const threadDetailLoading = useMailStore((s) => s.threadDetailLoading);
  const threadDetailError = useMailStore((s) => s.threadDetailError);
  const counts = useMailStore((s) => s.counts);
  const preferences = useMailStore((s) => s.preferences);
  const sseStatus = useMailStore((s) => s.sseStatus);
  const composer = useMailStore((s) => s.composer);

  const setAccounts = useMailStore((s) => s.setAccounts);
  const setAccountsLoading = useMailStore((s) => s.setAccountsLoading);
  const setActiveAccountId = useMailStore((s) => s.setActiveAccountId);
  const setActiveFolder = useMailStore((s) => s.setActiveFolder);
  const setActiveCategory = useMailStore((s) => s.setActiveCategory);
  const setSearchQuery = useMailStore((s) => s.setSearchQuery);
  const setUnreadOnly = useMailStore((s) => s.setUnreadOnly);
  const setThreads = useMailStore((s) => s.setThreads);
  const appendThreads = useMailStore((s) => s.appendThreads);
  const upsertThread = useMailStore((s) => s.upsertThread);
  const removeThreads = useMailStore((s) => s.removeThreads);
  const setThreadsLoading = useMailStore((s) => s.setThreadsLoading);
  const setThreadsError = useMailStore((s) => s.setThreadsError);
  const setSelectedThreadId = useMailStore((s) => s.setSelectedThreadId);
  const toggleThreadSelection = useMailStore((s) => s.toggleThreadSelection);
  const selectAllThreads = useMailStore((s) => s.selectAllThreads);
  const clearThreadSelection = useMailStore((s) => s.clearThreadSelection);
  const setThreadDetail = useMailStore((s) => s.setThreadDetail);
  const setThreadDetailLoading = useMailStore((s) => s.setThreadDetailLoading);
  const setThreadDetailError = useMailStore((s) => s.setThreadDetailError);
  const setCounts = useMailStore((s) => s.setCounts);
  const setPreferences = useMailStore((s) => s.setPreferences);
  const setPreferencesLoaded = useMailStore((s) => s.setPreferencesLoaded);
  const setSseStatus = useMailStore((s) => s.setSseStatus);
  const openComposer = useMailStore((s) => s.openComposer);
  const closeComposer = useMailStore((s) => s.closeComposer);
  const applySseEvent = useMailStore((s) => s.applySseEvent);

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [connectedAccountsOpen, setConnectedAccountsOpen] = useState(false);
  const [mailboxManagerOpen, setMailboxManagerOpen] = useState(false);
  const [activeLabel, setActiveLabel] = useState<string | null>(null);
  const [labels, setLabels] = useState<MailLabel[]>([]);
  const [searchMode, setSearchMode] = useState<"cached" | "gmail">("cached");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  const [scheduledMessages, setScheduledMessages] = useState<
    ScheduledMessage[]
  >([]);
  const [scheduledLoading, setScheduledLoading] = useState(false);
  const [syncProgressByAccount, setSyncProgressByAccount] = useState<
    Record<string, SyncProgressState>
  >({});
  const [undoSendJob, setUndoSendJob] = useState<UndoSendJob | null>(null);
  const [liveBootstrapDone, setLiveBootstrapDone] = useState(false);

  const isPreviewMode = !gmailConnectEnabled || previewFallbackActive;
  const showConnectOnboarding =
    gmailConnectEnabled &&
    !previewFallbackActive &&
    liveBootstrapDone &&
    accounts.length === 0;

  // Bootstrap accounts, preferences, and labels when Gmail connect is enabled
  useEffect(() => {
    if (!gmailConnectEnabled) {
      return;
    }

    let cancelled = false;
    setAccountsLoading(true);

    void Promise.allSettled([
      listMailAccounts(),
      getMailPreferences(),
      getMailLabels(),
      getMailCounts(),
    ]).then(([accountsRes, prefsRes, labelsRes, countsRes]) => {
      if (cancelled) {
        return;
      }
      if (accountsRes.status === "fulfilled") {
        setAccounts(accountsRes.value);
      }
      if (prefsRes.status === "fulfilled") {
        setPreferences(prefsRes.value);
        setPreferencesLoaded(true);
      }
      if (labelsRes.status === "fulfilled") {
        setLabels(labelsRes.value);
      }
      if (countsRes.status === "fulfilled") {
        setCounts(countsRes.value);
      }
      setAccountsLoading(false);
      setLiveBootstrapDone(true);
    });

    return () => {
      cancelled = true;
    };
  }, [
    gmailConnectEnabled,
    setAccounts,
    setAccountsLoading,
    setCounts,
    setPreferences,
    setPreferencesLoaded,
  ]);

  const fetchThreads = useCallback(
    async (
      options: { cursor?: string | number | null; append?: boolean } = {}
    ) => {
      if (
        !gmailConnectEnabled ||
        previewFallbackActive ||
        accounts.length === 0
      ) {
        return;
      }

      if (activeFolder === "scheduled") {
        setScheduledLoading(true);
        try {
          const list = await listScheduledMessages(activeAccountId);
          setScheduledMessages(list);
        } catch (err) {
          setThreadsError(
            err instanceof Error
              ? err.message
              : "Unable to load scheduled messages."
          );
        } finally {
          setScheduledLoading(false);
        }
        return;
      }

      if (options.append) {
        setLoadingMore(true);
      } else {
        setThreadsLoading(true);
        setThreadsError(null);
      }

      try {
        const trimmedQ = submittedQuery.trim();
        if (trimmedQ && searchMode === "gmail") {
          const searchParams = new URLSearchParams({
            q: trimmedQ,
            mode: "gmail",
            remote: "true",
          });
          if (activeAccountId !== "all") {
            searchParams.set("account_id", activeAccountId);
          }
          const resp = await apiFetch(
            `/api/v1/mail/search?${searchParams.toString()}`,
            { method: "GET", cache: "no-store" }
          );
          if (!resp.ok) {
            throw new Error("Live Gmail search failed. Try Cached search.");
          }
          const payload = (await resp.json()) as {
            items?: MailThreadSummary[];
            threads?: MailThreadSummary[];
            next_cursor?: string | number | null;
          };
          const list = Array.isArray(payload.items)
            ? payload.items
            : Array.isArray(payload.threads)
              ? payload.threads
              : [];
          if (options.append) {
            appendThreads(list, payload.next_cursor ?? null);
          } else {
            setThreads(list, payload.next_cursor ?? null);
            if (list.length > 0) {
              setSelectedThreadId(list[0].id);
            }
          }
          return;
        }

        const result = await listMailThreads({
          folder: activeFolder,
          category: activeCategory !== "All" ? activeCategory : undefined,
          label: activeLabel ?? undefined,
          account_id: activeAccountId !== "all" ? activeAccountId : undefined,
          q: trimmedQ || undefined,
          unread_only: unreadOnly || undefined,
          cursor: options.cursor ?? undefined,
          limit: 50,
        });

        if (options.append) {
          appendThreads(result.items, result.next_cursor ?? null);
        } else {
          setThreads(result.items, result.next_cursor ?? null);
          const currentSelectedId = useMailStore.getState().selectedThreadId;
          if (
            result.items.length > 0 &&
            !result.items.some((t) => t.id === currentSelectedId)
          ) {
            setSelectedThreadId(result.items[0].id);
          } else if (result.items.length === 0) {
            setSelectedThreadId(null);
          }
        }
      } catch (err) {
        setThreadsError(
          err instanceof Error ? err.message : "Unable to load conversations."
        );
      } finally {
        setThreadsLoading(false);
        setLoadingMore(false);
      }
    },
    [
      accounts.length,
      activeAccountId,
      activeCategory,
      activeFolder,
      activeLabel,
      appendThreads,
      gmailConnectEnabled,
      previewFallbackActive,
      searchMode,
      setSelectedThreadId,
      setThreads,
      setThreadsError,
      setThreadsLoading,
      submittedQuery,
      unreadOnly,
    ]
  );

  const fetchThreadsRef = useRef(fetchThreads);
  fetchThreadsRef.current = fetchThreads;

  useEffect(() => {
    void fetchThreads();
  }, [fetchThreads]);

  // Fetch selected thread detail when selectedThreadId changes in live mode
  useEffect(() => {
    if (
      !gmailConnectEnabled ||
      previewFallbackActive ||
      accounts.length === 0 ||
      !selectedThreadId ||
      activeFolder === "drafts" ||
      activeFolder === "scheduled"
    ) {
      return;
    }

    if (useMailStore.getState().threadDetailsById[selectedThreadId]) {
      return;
    }

    let cancelled = false;
    setThreadDetailLoading(true);
    setThreadDetailError(null);

    void getMailThread(selectedThreadId)
      .then((detail) => {
        if (!cancelled) {
          setThreadDetail(detail);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setThreadDetailError(
            err instanceof Error ? err.message : "Unable to load conversation."
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setThreadDetailLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    accounts.length,
    activeFolder,
    gmailConnectEnabled,
    previewFallbackActive,
    selectedThreadId,
    setThreadDetail,
    setThreadDetailError,
    setThreadDetailLoading,
  ]);

  // Live SSE subscription
  useEffect(() => {
    if (!gmailConnectEnabled || previewFallbackActive) {
      return;
    }

    const unsubscribe = subscribeMailEvents({
      accountId: activeAccountId,
      onStatusChange: (status) => setSseStatus(status),
      onEvent: (event: MailSseEvent) => {
        applySseEvent(event);

        if (
          (event.type === "sync.progress" || event.type === "sync_progress") &&
          event.account_id
        ) {
          const data = event.data ?? {};
          setSyncProgressByAccount((prev) => ({
            ...prev,
            [event.account_id!]: {
              accountId: event.account_id,
              phase: typeof data.phase === "string" ? data.phase : undefined,
              processed:
                typeof data.processed === "number" ? data.processed : undefined,
              total: typeof data.total === "number" ? data.total : undefined,
              percent:
                typeof data.percent === "number" ? data.percent : undefined,
              message:
                typeof data.message === "string" ? data.message : undefined,
            },
          }));
        }

        if (event.type === "sync.completed" && event.account_id) {
          setSyncProgressByAccount((prev) => {
            const copy = { ...prev };
            delete copy[event.account_id!];
            return copy;
          });
        }

        if (
          event.type === "sync.completed" ||
          event.type === "thread.created" ||
          event.type === "thread.updated" ||
          event.type === "message.created" ||
          event.type === "send.completed"
        ) {
          void fetchThreadsRef.current();
          void getMailCounts(activeAccountId)
            .then((c) => setCounts(c))
            .catch(() => {});
        }
      },
    });

    return () => {
      unsubscribe();
    };
  }, [
    activeAccountId,
    applySseEvent,
    gmailConnectEnabled,
    previewFallbackActive,
    setCounts,
    setSseStatus,
  ]);

  // Preview mode computed values
  const countsByPreviewCategory = useMemo(() => {
    const map = new Map<MailCategory, CategoryCounts>();
    for (const category of MAIL_CATEGORIES) {
      map.set(category, { total: 0, unread: 0 });
    }

    for (const email of emails) {
      const allEntry = map.get("All");
      if (allEntry) {
        allEntry.total += 1;
        if (email.unread) {
          allEntry.unread += 1;
        }
      }
      const categoryEntry = map.get(email.category);
      if (categoryEntry) {
        categoryEntry.total += 1;
        if (email.unread) {
          categoryEntry.unread += 1;
        }
      }
    }

    return map;
  }, [emails]);

  const filteredPreviewEmails = useMemo(() => {
    if (previewCategory === "All") {
      return emails;
    }
    return emails.filter((email) => email.category === previewCategory);
  }, [emails, previewCategory]);

  const selectedPreviewEmail = useMemo(() => {
    if (!previewSelectedId) {
      return filteredPreviewEmails[0] ?? null;
    }
    return (
      filteredPreviewEmails.find((email) => email.id === previewSelectedId) ??
      filteredPreviewEmails[0] ??
      null
    );
  }, [filteredPreviewEmails, previewSelectedId]);

  const defaultAccount = useMemo(
    () =>
      accounts.find((a) => a.is_default || a.is_primary) ?? accounts[0] ?? null,
    [accounts]
  );

  const selectedThreadDetail = selectedThreadId
    ? (threadDetailsById[selectedThreadId] ?? null)
    : null;

  function handleSelectPreviewCategory(category: MailCategory) {
    setPreviewCategory(category);
    setMobileNavOpen(false);
    const nextList =
      category === "All"
        ? emails
        : emails.filter((email) => email.category === category);
    if (!nextList.some((email) => email.id === previewSelectedId)) {
      setPreviewSelectedId(nextList[0]?.id ?? null);
    }
  }

  function handleSelectPreviewEmail(email: MockEmail) {
    setPreviewSelectedId(email.id);
    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(max-width: 1023px)").matches
    ) {
      router.push(`/inbox/${email.id}`);
    }
  }

  function handleSelectLiveThread(thread: MailThreadSummary) {
    if (activeFolder === "drafts") {
      openComposer({
        mode: "draft",
        draftId: thread.id,
        accountId: thread.account_id,
      });
      return;
    }

    setSelectedThreadId(thread.id);
    if (!thread.is_read) {
      upsertThread({ ...thread, is_read: true, unread_count: 0 });
      void mutateMailThread(thread.id, { action: "mark_read" }).catch(() => {});
    }

    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(max-width: 1023px)").matches
    ) {
      router.push(`/inbox/${thread.id}`);
    }
  }

  async function handleThreadAction(
    threadId: string,
    action: ThreadActionType,
    options?: { snoozedUntil?: string; folder?: string }
  ) {
    await mutateMailThread(threadId, {
      action,
      snoozed_until: options?.snoozedUntil,
      folder: options?.folder,
    });

    if (
      action === "archive" ||
      action === "trash" ||
      action === "delete_forever" ||
      action === "mark_spam" ||
      action === "snooze"
    ) {
      removeThreads([threadId]);
      return;
    }

    const existing = threads.find((t) => t.id === threadId);
    if (existing) {
      if (action === "star") {
        upsertThread({ ...existing, is_starred: true });
      } else if (action === "unstar") {
        upsertThread({ ...existing, is_starred: false });
      } else if (action === "mark_read") {
        upsertThread({ ...existing, is_read: true, unread_count: 0 });
      } else if (action === "mark_unread") {
        upsertThread({ ...existing, is_read: false, unread_count: 1 });
      }
    }
  }

  async function handleBatchAction(action: ThreadActionType) {
    if (selectedThreadIds.length === 0) {
      return;
    }
    const targetIds = [...selectedThreadIds];
    await batchMutateMailThreads({ thread_ids: targetIds, action });

    if (
      action === "archive" ||
      action === "trash" ||
      action === "delete_forever" ||
      action === "mark_spam" ||
      action === "snooze"
    ) {
      removeThreads(targetIds);
      clearThreadSelection();
      return;
    }

    for (const id of targetIds) {
      const existing = threads.find((t) => t.id === id);
      if (!existing) {
        continue;
      }
      if (action === "star") {
        upsertThread({ ...existing, is_starred: true });
      } else if (action === "unstar") {
        upsertThread({ ...existing, is_starred: false });
      } else if (action === "mark_read") {
        upsertThread({ ...existing, is_read: true, unread_count: 0 });
      } else if (action === "mark_unread") {
        upsertThread({ ...existing, is_read: false, unread_count: 1 });
      }
    }
    clearThreadSelection();
  }

  function handleOpenReply(
    message: MailMessage,
    replyMode: "reply" | "reply_all" | "forward"
  ) {
    const accountEmail = accounts
      .find((a) => a.id === message.account_id)
      ?.email.toLowerCase();
    const exclude = new Set<string>(accountEmail ? [accountEmail] : []);

    if (replyMode === "reply") {
      const target =
        message.reply_to && message.reply_to.length > 0
          ? message.reply_to
          : [message.from];
      openComposer({
        mode: "reply",
        accountId: message.account_id,
        threadId: message.thread_id,
        inReplyToMessageId: message.id,
        initialTo: target,
        initialSubject: formatReplySubject(message.subject, "Re:"),
        initialBodyText: buildQuotedReplyText(message),
      });
      return;
    }

    if (replyMode === "reply_all") {
      const toList = dedupeAddresses(
        [
          ...(message.reply_to && message.reply_to.length > 0
            ? message.reply_to
            : [message.from]),
          ...message.to,
        ],
        exclude
      );
      const ccList = dedupeAddresses(message.cc ?? [], exclude);
      openComposer({
        mode: "reply_all",
        accountId: message.account_id,
        threadId: message.thread_id,
        inReplyToMessageId: message.id,
        initialTo: toList.length > 0 ? toList : [message.from],
        initialCc: ccList,
        initialSubject: formatReplySubject(message.subject, "Re:"),
        initialBodyText: buildQuotedReplyText(message),
      });
      return;
    }

    openComposer({
      mode: "forward",
      accountId: message.account_id,
      threadId: message.thread_id,
      inReplyToMessageId: message.id,
      initialTo: [],
      initialSubject: formatReplySubject(message.subject, "Fwd:"),
      initialBodyText: buildQuotedReplyText(message),
    });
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
        const richBodyEl =
          typeof document !== "undefined"
            ? (document.querySelector(
                'div[aria-label="Message body"][contenteditable="true"]'
              ) as HTMLElement | null)
            : null;
        const chipButtons =
          typeof document !== "undefined"
            ? Array.from(
                document.querySelectorAll(
                  '[aria-labelledby="composer-modal-title"] button[aria-label^="Remove "]'
                )
              )
            : [];
        const domTo: EmailAddress[] = chipButtons
          .map((btn) =>
            (btn.getAttribute("aria-label") || "")
              .replace(/^Remove\s+/i, "")
              .trim()
          )
          .filter((email) => email.includes("@"))
          .map((email) => ({ email }));

        const resolvedTo =
          domTo.length > 0
            ? domTo
            : saved?.to?.length
              ? saved.to
              : (composer.initialTo ?? []);
        const resolvedSubject =
          subjectEl?.value ?? saved?.subject ?? composer.initialSubject ?? "";
        const resolvedText =
          plainBodyEl?.value ??
          richBodyEl?.innerText ??
          saved?.bodyText ??
          composer.initialBodyText ??
          "";
        const resolvedHtml =
          richBodyEl?.innerHTML ??
          saved?.bodyHtml ??
          composer.initialBodyHtml ??
          "";

        setUndoSendJob({
          id: result.id,
          accountId: composer.accountId || defaultAccount?.id || "",
          draftId: saved?.id ?? composer.draftId ?? null,
          threadId: composer.threadId ?? result.thread_id ?? null,
          inReplyToMessageId: composer.inReplyToMessageId ?? null,
          to: resolvedTo,
          cc: saved?.cc ?? composer.initialCc ?? [],
          bcc: saved?.bcc ?? composer.initialBcc ?? [],
          subject: resolvedSubject,
          bodyHtml: resolvedHtml,
          bodyText: resolvedText,
          undoSeconds,
          createdAtMs: Date.now(),
        });
      }
    }
    lastSavedDraftRef.current = null;
    void fetchThreads();
  }

  function renderSidebarContent(isMobileDrawer: boolean) {
    return (
      <div className="bg-sidebar flex h-full flex-col">
        <div className="border-hairline flex h-14 shrink-0 items-center justify-between border-b px-4">
          <Link
            href="/inbox"
            className="focus-visible:ring-accent inline-flex items-center rounded-md focus-visible:ring-2 focus-visible:outline-none"
          >
            <BrandLogo size="sm" />
          </Link>
          {isMobileDrawer ? (
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              aria-label="Close navigation"
              className="text-ink-secondary hover:bg-raised hover:text-ink focus-visible:ring-accent inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
            >
              <X className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div className="px-3 pt-3 pb-1">
          {isPreviewMode ? (
            <button
              type="button"
              disabled
              aria-disabled="true"
              title="Preview — backend not connected"
              className="border-hairline bg-card text-ink-muted flex h-9 w-full cursor-not-allowed items-center justify-between gap-2 rounded-lg border px-3 text-sm font-medium"
            >
              <span className="inline-flex items-center gap-2">
                <PenSquare
                  className="text-ink-muted h-4 w-4"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span>Compose</span>
              </span>
              <PreviewBadge label="Preview" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setMobileNavOpen(false);
                openComposer({
                  mode: "new",
                  accountId:
                    activeAccountId !== "all"
                      ? activeAccountId
                      : (defaultAccount?.id ?? null),
                  initialBodyText:
                    defaultAccount?.signature || preferences.signature
                      ? `\n\n${defaultAccount?.signature || preferences.signature}`
                      : "",
                });
              }}
              className="bg-accent hover:bg-accent-hover focus-visible:ring-accent flex h-9 w-full items-center justify-center gap-2 rounded-lg px-3 text-sm font-medium text-white transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none motion-reduce:transition-none"
            >
              <PenSquare
                className="h-4 w-4"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>Compose</span>
            </button>
          )}
        </div>

        <nav
          aria-label={
            isMobileDrawer ? "Mobile category navigation" : "Inbox categories"
          }
          className="flex-1 overflow-y-auto px-3 pb-4"
        >
          {!isPreviewMode && accounts.length > 0 ? (
            <>
              <div className="flex items-center justify-between px-3 pt-3 pb-1.5">
                <p className="text-ink-muted text-xs font-medium">Mailboxes</p>
                <button
                  type="button"
                  onClick={() => {
                    setMobileNavOpen(false);
                    setMailboxManagerOpen(true);
                  }}
                  className="text-accent hover:text-accent-hover text-[11px] font-medium"
                >
                  Manage
                </button>
              </div>
              <div className="space-y-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setActiveAccountId("all");
                    setMobileNavOpen(false);
                  }}
                  aria-current={activeAccountId === "all" ? "true" : undefined}
                  className={`flex h-8 w-full items-center justify-between gap-2 rounded-lg border px-3 text-left text-xs transition-colors duration-150 ${
                    activeAccountId === "all"
                      ? "border-hairline bg-card text-ink font-medium"
                      : "text-ink-secondary hover:bg-raised/70 hover:text-ink border-transparent"
                  }`}
                >
                  <span className="truncate">Unified Inbox</span>
                  <span className="text-ink-muted font-mono text-[11px]">
                    {accounts.length}
                  </span>
                </button>
                {accounts.map((acc) => {
                  const isCurrent = activeAccountId === acc.id;
                  return (
                    <button
                      key={acc.id}
                      type="button"
                      onClick={() => {
                        setActiveAccountId(acc.id);
                        setMobileNavOpen(false);
                      }}
                      aria-current={isCurrent ? "true" : undefined}
                      className={`flex h-8 w-full items-center justify-between gap-2 rounded-lg border px-3 text-left text-xs transition-colors duration-150 ${
                        isCurrent
                          ? "border-hairline bg-card text-ink font-medium"
                          : "text-ink-secondary hover:bg-raised/70 hover:text-ink border-transparent"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            acc.needs_reauth
                              ? "bg-amber-600"
                              : acc.status === "syncing"
                                ? "bg-accent"
                                : "bg-positive"
                          }`}
                          aria-hidden="true"
                        />
                        <span className="truncate font-mono text-[11px]">
                          {acc.email}
                        </span>
                      </span>
                      {typeof acc.unread_count === "number" &&
                      acc.unread_count > 0 ? (
                        <span className="text-accent font-mono text-[11px] tabular-nums">
                          {acc.unread_count}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>

              <p className="text-ink-muted px-3 pt-4 pb-1.5 text-xs font-medium">
                Folders
              </p>
              <ul className="space-y-0.5">
                {SYSTEM_FOLDERS.map(({ id, label, icon: Icon }) => {
                  const isActive = activeFolder === id && !activeLabel;
                  const folderCount = counts.folders[id];

                  return (
                    <li key={id}>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveLabel(null);
                          setActiveFolder(id);
                          setMobileNavOpen(false);
                        }}
                        aria-current={isActive ? "page" : undefined}
                        className={`focus-visible:ring-accent flex h-8 w-full items-center justify-between gap-2 rounded-lg border px-3 text-left text-sm transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-none ${
                          isActive
                            ? "border-hairline bg-card text-ink font-medium"
                            : "text-ink-secondary hover:bg-raised/70 hover:text-ink border-transparent font-normal"
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <Icon
                            className={`h-4 w-4 shrink-0 ${
                              isActive ? "text-accent" : "text-ink-muted"
                            }`}
                            strokeWidth={1.5}
                            aria-hidden="true"
                          />
                          <span className="truncate">{label}</span>
                        </span>
                        {folderCount && folderCount.unread > 0 ? (
                          <span className="text-accent font-mono text-xs font-medium tabular-nums">
                            {folderCount.unread}
                          </span>
                        ) : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : null}

          <p className="text-ink-muted px-3 pt-4 pb-2 text-xs font-medium">
            Categories
          </p>
          <ul className="space-y-0.5">
            {MAIL_CATEGORIES.map((category) => {
              const Icon = CATEGORY_ICONS[category];
              const catCounts = isPreviewMode
                ? (countsByPreviewCategory.get(category) ?? {
                    total: 0,
                    unread: 0,
                  })
                : (counts.categories[category] ?? { total: 0, unread: 0 });
              const isActive = isPreviewMode
                ? previewCategory === category
                : activeCategory === category;

              return (
                <li key={category}>
                  <button
                    type="button"
                    onClick={() => {
                      if (isPreviewMode) {
                        handleSelectPreviewCategory(category);
                      } else {
                        setActiveLabel(null);
                        setActiveCategory(category);
                        setMobileNavOpen(false);
                      }
                    }}
                    aria-current={isActive ? "page" : undefined}
                    className={`focus-visible:ring-accent flex h-8 w-full items-center justify-between gap-2 rounded-lg border px-3 text-left text-sm transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none ${
                      isActive
                        ? "border-hairline bg-card text-ink font-medium"
                        : "text-ink-secondary hover:bg-raised/70 hover:text-ink border-transparent font-normal"
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Icon
                        className={`h-4 w-4 shrink-0 ${
                          isActive ? "text-accent" : "text-ink-muted"
                        }`}
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                      <span className="truncate">{category}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2 font-mono text-xs tabular-nums">
                      {catCounts.unread > 0 ? (
                        <span
                          className="text-accent font-medium"
                          title={`${catCounts.unread} unread`}
                        >
                          {catCounts.unread}
                        </span>
                      ) : null}
                      <span
                        className={
                          isActive ? "text-ink-secondary" : "text-ink-muted"
                        }
                        title={`${catCounts.total} total`}
                      >
                        {catCounts.total}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>

          {!isPreviewMode && labels.length > 0 ? (
            <>
              <p className="text-ink-muted px-3 pt-4 pb-1.5 text-xs font-medium">
                Gmail Labels
              </p>
              <ul className="space-y-0.5">
                {labels
                  .filter((l) => l.type !== "system")
                  .slice(0, 15)
                  .map((label) => {
                    const isActive = activeLabel === label.id;
                    return (
                      <li key={label.id}>
                        <button
                          type="button"
                          onClick={() => {
                            setActiveLabel(isActive ? null : label.id);
                            setMobileNavOpen(false);
                          }}
                          className={`flex h-7 w-full items-center justify-between gap-2 rounded-lg border px-3 text-left text-xs transition-colors duration-150 ${
                            isActive
                              ? "border-hairline bg-card text-ink font-medium"
                              : "text-ink-secondary hover:bg-raised/70 hover:text-ink border-transparent"
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <Tag
                              className="text-ink-muted h-3.5 w-3.5 shrink-0"
                              strokeWidth={1.5}
                              aria-hidden="true"
                            />
                            <span className="truncate">{label.name}</span>
                          </span>
                          {typeof label.unread_count === "number" &&
                          label.unread_count > 0 ? (
                            <span className="text-accent font-mono text-[11px] tabular-nums">
                              {label.unread_count}
                            </span>
                          ) : null}
                        </button>
                      </li>
                    );
                  })}
              </ul>
            </>
          ) : null}
        </nav>

        <div className="border-hairline space-y-2 border-t p-3">
          {gmailConnectEnabled && previewFallbackActive ? (
            <button
              type="button"
              onClick={() => {
                setMobileNavOpen(false);
                setPreviewFallbackActive(false);
              }}
              className="border-accent/25 bg-accent-soft text-accent hover:bg-accent-soft/80 flex h-9 w-full items-center gap-2 rounded-lg border px-3 text-xs font-medium"
            >
              <Mail className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
              <span>Connect Gmail mailbox</span>
            </button>
          ) : null}

          {!isPreviewMode ? (
            <button
              type="button"
              onClick={() => {
                setMobileNavOpen(false);
                setMailboxManagerOpen(true);
              }}
              className="text-ink-secondary hover:bg-raised hover:text-ink focus-visible:ring-accent flex h-9 w-full items-center gap-2.5 rounded-lg px-3 text-sm font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-none"
            >
              <Mail
                className="text-ink-muted h-4 w-4"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span>Gmail mailboxes</span>
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => {
              setMobileNavOpen(false);
              setConnectedAccountsOpen(true);
            }}
            className="text-ink-secondary hover:bg-raised hover:text-ink focus-visible:ring-accent flex h-9 w-full items-center gap-2.5 rounded-lg px-3 text-sm font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
          >
            <Link2
              className="text-ink-muted h-4 w-4"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span>Connected accounts</span>
          </button>

          <Link
            href="/settings"
            onClick={() => setMobileNavOpen(false)}
            className="text-ink-secondary hover:bg-raised hover:text-ink focus-visible:ring-accent flex h-9 w-full items-center gap-2.5 rounded-lg px-3 text-sm font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
          >
            <Settings
              className="text-ink-muted h-4 w-4"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span>Settings</span>
          </Link>

          <LogoutButton variant="sidebar" />

          <div className="border-hairline bg-card/80 rounded-lg border px-3 py-2">
            <p className="text-ink-muted text-xs font-medium">
              {workspace?.name ? workspace.name : "Signed in as"}
            </p>
            <p className="text-ink truncate font-mono text-xs">{user.email}</p>
          </div>
        </div>
      </div>
    );
  }

  const activePreviewCounts = countsByPreviewCategory.get(previewCategory) ?? {
    total: 0,
    unread: 0,
  };

  const liveHeading = activeLabel
    ? labels.find((l) => l.id === activeLabel)?.name || "Label"
    : activeCategory !== "All"
      ? activeCategory
      : (SYSTEM_FOLDERS.find((f) => f.id === activeFolder)?.label ?? "Inbox");

  return (
    <div className="bg-paper text-ink flex min-h-screen flex-col lg:h-screen lg:flex-row lg:overflow-hidden">
      <aside className="lg:border-hairline lg:bg-sidebar hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col lg:border-r">
        {renderSidebarContent(false)}
      </aside>

      {mobileNavOpen ? (
        <div
          className="fixed inset-0 z-50 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Category navigation drawer"
        >
          <div
            className="bg-ink/30 fixed inset-0"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <div className="border-hairline bg-sidebar relative z-10 flex w-72 max-w-[85vw] flex-col border-r shadow-lg">
            {renderSidebarContent(true)}
          </div>
        </div>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col lg:overflow-hidden">
        <header className="border-hairline bg-card flex h-14 shrink-0 items-center justify-between gap-2 border-b px-4 sm:gap-3 sm:px-6">
          <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
              aria-expanded={mobileNavOpen}
              className="border-hairline bg-card text-ink-secondary hover:bg-raised hover:text-ink focus-visible:ring-accent inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none lg:hidden"
            >
              <Menu className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            </button>

            {isPreviewMode ? (
              <div className="border-hairline bg-paper flex h-9 max-w-md min-w-0 flex-1 items-center gap-2 rounded-lg border px-3">
                <Search
                  className="text-ink-muted h-4 w-4 shrink-0"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <input
                  type="search"
                  disabled
                  aria-label="Search messages (preview)"
                  placeholder="Search"
                  title="Preview — backend not connected"
                  className="text-ink-muted placeholder:text-ink-muted min-w-0 flex-1 cursor-not-allowed bg-transparent text-sm focus:outline-none"
                />
                <span className="hidden shrink-0 sm:inline-flex">
                  <PreviewBadge label="Preview" />
                </span>
              </div>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setSubmittedQuery(searchQuery);
                }}
                className="flex min-w-0 flex-1 items-center gap-2"
              >
                <div className="border-hairline bg-paper flex h-9 max-w-lg min-w-0 flex-1 items-center gap-2 rounded-lg border px-3">
                  <Search
                    className="text-ink-muted h-4 w-4 shrink-0"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <input
                    ref={searchInputRef}
                    type="search"
                    value={searchQuery}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSearchQuery(val);
                      if (searchMode === "cached") {
                        setSubmittedQuery(val);
                      }
                    }}
                    aria-label="Search messages"
                    placeholder={
                      searchMode === "gmail"
                        ? "Search Gmail remotely (press Enter)..."
                        : "Search cached mail (press /)"
                    }
                    className="text-ink placeholder:text-ink-muted min-w-0 flex-1 bg-transparent text-sm focus:outline-none"
                  />
                  {searchQuery ? (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery("");
                        setSubmittedQuery("");
                      }}
                      aria-label="Clear search"
                      className="text-ink-muted hover:text-ink"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  ) : null}
                </div>

                <div
                  role="group"
                  aria-label="Search scope"
                  className="border-hairline bg-paper hidden items-center rounded-lg border p-0.5 sm:inline-flex"
                >
                  <button
                    type="button"
                    onClick={() => setSearchMode("cached")}
                    aria-pressed={searchMode === "cached"}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors duration-150 ${
                      searchMode === "cached"
                        ? "bg-card text-ink shadow-2xs"
                        : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    Cached
                  </button>
                  <button
                    type="button"
                    onClick={() => setSearchMode("gmail")}
                    aria-pressed={searchMode === "gmail"}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors duration-150 ${
                      searchMode === "gmail"
                        ? "bg-accent text-white"
                        : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    Search Gmail
                  </button>
                </div>
              </form>
            )}
          </div>

          {!isPreviewMode && accounts.length > 0 ? (
            <div className="hidden items-center gap-2 lg:flex">
              <span
                className="text-ink-muted inline-flex items-center gap-1.5 font-mono text-[11px]"
                title={`Live updates: ${sseStatus}`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    sseStatus === "open"
                      ? "bg-positive"
                      : sseStatus === "reconnecting" ||
                          sseStatus === "connecting"
                        ? "bg-amber-500"
                        : "bg-ink-muted"
                  }`}
                  aria-hidden="true"
                />
                <span>{sseStatus === "open" ? "Live" : sseStatus}</span>
              </span>

              <button
                type="button"
                onClick={() => setUnreadOnly(!unreadOnly)}
                aria-pressed={unreadOnly}
                className={`border-hairline rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                  unreadOnly
                    ? "border-accent bg-accent-soft text-accent"
                    : "bg-paper text-ink-secondary hover:bg-raised"
                }`}
              >
                Unread
              </button>

              <button
                type="button"
                onClick={() => {
                  const target =
                    activeAccountId !== "all"
                      ? activeAccountId
                      : defaultAccount?.id;
                  if (target) {
                    void triggerMailSync(target);
                  }
                  void fetchThreads();
                }}
                aria-label="Refresh mailbox"
                className="border-hairline bg-paper text-ink-secondary hover:bg-raised hover:text-ink inline-flex h-8 w-8 items-center justify-center rounded-lg border"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${
                    threadsLoading
                      ? "animate-spin motion-reduce:animate-none"
                      : ""
                  }`}
                  aria-hidden="true"
                />
              </button>
            </div>
          ) : null}

          <div className="flex shrink-0 items-center gap-2 lg:hidden">
            {!isPreviewMode ? (
              <button
                type="button"
                onClick={() =>
                  openComposer({
                    mode: "new",
                    accountId:
                      activeAccountId !== "all"
                        ? activeAccountId
                        : (defaultAccount?.id ?? null),
                  })
                }
                aria-label="Compose message"
                className="bg-accent hover:bg-accent-hover inline-flex h-9 w-9 items-center justify-center rounded-lg text-white"
              >
                <PenSquare className="h-4 w-4" aria-hidden="true" />
              </button>
            ) : null}
            <Link
              href="/settings"
              aria-label="Settings"
              className="border-hairline bg-card text-ink-secondary hover:bg-raised hover:text-ink focus-visible:ring-accent inline-flex h-9 w-9 items-center justify-center rounded-lg border transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
            >
              <Settings
                className="h-4 w-4"
                strokeWidth={1.5}
                aria-hidden="true"
              />
            </Link>
            <LogoutButton className="h-9 px-3 py-0 text-xs" />
          </div>
        </header>

        <div className="border-hairline bg-card flex gap-2 overflow-x-auto border-b px-4 py-2 lg:hidden">
          {MAIL_CATEGORIES.map((category) => {
            const catCounts = isPreviewMode
              ? (countsByPreviewCategory.get(category) ?? {
                  total: 0,
                  unread: 0,
                })
              : (counts.categories[category] ?? { total: 0, unread: 0 });
            const isActive = isPreviewMode
              ? previewCategory === category
              : activeCategory === category;

            return (
              <button
                key={category}
                type="button"
                onClick={() => {
                  if (isPreviewMode) {
                    handleSelectPreviewCategory(category);
                  } else {
                    setActiveLabel(null);
                    setActiveCategory(category);
                  }
                }}
                className={`focus-visible:ring-accent inline-flex h-8 shrink-0 items-center gap-2 rounded-lg border px-3 text-xs font-medium whitespace-nowrap transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none ${
                  isActive
                    ? "border-accent bg-accent text-white"
                    : "border-hairline bg-paper text-ink-secondary hover:bg-raised hover:text-ink"
                }`}
              >
                <span>{category}</span>
                <span
                  className={`font-mono text-xs tabular-nums ${
                    isActive ? "text-white/80" : "text-ink-muted"
                  }`}
                >
                  {catCounts.total}
                </span>
              </button>
            );
          })}
        </div>

        {gmailConnectEnabled && !liveBootstrapDone && accountsLoading ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12">
            <Loader2
              className="text-accent h-6 w-6 animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            <p className="text-ink-secondary text-sm">
              Loading your connected Gmail mailboxes...
            </p>
          </div>
        ) : showConnectOnboarding ? (
          <main className="flex flex-1 items-center justify-center overflow-y-auto px-4 py-8 sm:px-6">
            <ConnectGmailCard
              mailboxConnectStatus={mailboxConnectStatus}
              syncProgress={Object.values(syncProgressByAccount)[0] ?? null}
              onSkip={() => setPreviewFallbackActive(true)}
            />
          </main>
        ) : isPreviewMode ? (
          <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
            <section
              aria-label="Email list"
              className="border-hairline bg-card flex min-h-0 flex-col lg:w-[400px] lg:shrink-0 lg:border-r xl:w-[420px]"
            >
              <div className="border-hairline flex h-11 shrink-0 items-center justify-between border-b px-4">
                <div className="flex items-baseline gap-2">
                  <h2 className="text-ink text-sm font-medium">
                    {previewCategory === "All" ? "All Mail" : previewCategory}
                  </h2>
                  <span className="text-ink-muted font-mono text-xs tabular-nums">
                    {activePreviewCounts.total}{" "}
                    {activePreviewCounts.total === 1 ? "message" : "messages"}
                  </span>
                </div>
                {activePreviewCounts.unread > 0 ? (
                  <span className="text-accent font-mono text-xs font-medium tabular-nums">
                    {activePreviewCounts.unread} unread
                  </span>
                ) : null}
              </div>

              {filteredPreviewEmails.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
                  <Inbox
                    className="text-ink-muted h-8 w-8"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <p className="text-ink mt-3 text-sm font-medium">
                    No messages in {previewCategory}
                  </p>
                  <p className="text-ink-muted mt-1 text-xs">
                    Select another category to view classified mail
                  </p>
                </div>
              ) : (
                <ul className="divide-hairline divide-y overflow-y-auto">
                  {filteredPreviewEmails.map((email) => {
                    const isSelected = selectedPreviewEmail?.id === email.id;

                    return (
                      <li key={email.id}>
                        <div
                          className={`border-l-2 px-4 py-3 transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                            isSelected
                              ? "border-l-accent bg-raised/60"
                              : "bg-card hover:bg-paper border-l-transparent"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => handleSelectPreviewEmail(email)}
                            aria-pressed={isSelected}
                            className="focus-visible:ring-accent block w-full rounded-md text-left focus-visible:ring-2 focus-visible:outline-none"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="flex h-4 w-2 shrink-0 items-center justify-center">
                                  {email.unread ? (
                                    <span
                                      className="bg-accent h-1.5 w-1.5 rounded-full"
                                      aria-label="Unread"
                                    />
                                  ) : (
                                    <span
                                      className="h-1.5 w-1.5 rounded-full bg-transparent"
                                      aria-hidden="true"
                                    />
                                  )}
                                </span>
                                <span
                                  className={`truncate text-sm ${
                                    email.unread
                                      ? "text-ink font-semibold"
                                      : "text-ink-secondary font-medium"
                                  }`}
                                >
                                  {email.senderName}
                                </span>
                              </div>
                              <time className="text-ink-muted shrink-0 font-mono text-xs tabular-nums">
                                {email.receivedAt}
                              </time>
                            </div>

                            <p
                              className={`mt-1 truncate pl-4 text-sm ${
                                email.unread
                                  ? "text-ink font-semibold"
                                  : "text-ink-secondary font-medium"
                              }`}
                            >
                              {email.subject}
                            </p>

                            <p className="text-ink-muted mt-1 line-clamp-2 pl-4 text-xs leading-relaxed">
                              {email.preview}
                            </p>
                          </button>

                          <div className="mt-2 flex items-center justify-between gap-2 pl-4">
                            <CategoryBadge
                              category={email.category}
                              subcategory={email.subcategory}
                              size="sm"
                            />
                            <Link
                              href={`/inbox/${email.id}`}
                              aria-label={`Open ${email.subject} in full view`}
                              title="Open full view"
                              className="text-ink-muted hover:bg-raised hover:text-ink focus-visible:ring-accent inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
                            >
                              <ExternalLink
                                className="h-4 w-4"
                                strokeWidth={1.5}
                                aria-hidden="true"
                              />
                            </Link>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <main
              aria-label="Email reading pane"
              className="bg-card hidden min-h-0 flex-1 flex-col lg:flex"
            >
              {selectedPreviewEmail ? (
                <EmailDetailView
                  email={selectedPreviewEmail}
                  fullViewHref={`/inbox/${selectedPreviewEmail.id}`}
                />
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
                  <Inbox
                    className="text-ink-muted h-8 w-8"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <p className="text-ink mt-3 text-sm font-medium">
                    Select a message to read
                  </p>
                  <p className="text-ink-muted mt-1 text-xs">
                    Choose any email from the list to inspect classification and
                    full content
                  </p>
                </div>
              )}
            </main>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
            <section
              aria-label="Email list"
              className="border-hairline bg-card flex min-h-0 flex-col lg:w-[400px] lg:shrink-0 lg:border-r xl:w-[430px]"
            >
              <div className="border-hairline flex h-11 shrink-0 items-center justify-between border-b px-4">
                <div className="flex items-baseline gap-2">
                  <h2 className="text-ink text-sm font-medium">
                    {liveHeading}
                  </h2>
                  {aiEnabled ? (
                    <Sparkles
                      className="text-accent h-3.5 w-3.5"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                  ) : null}
                </div>
                {threadsError ? (
                  <button
                    type="button"
                    onClick={() => void fetchThreads()}
                    className="text-negative text-xs font-medium underline"
                  >
                    Retry
                  </button>
                ) : null}
              </div>

              {threadsError ? (
                <div
                  role="alert"
                  className="border-negative/25 bg-negative/5 text-negative m-3 rounded-lg border px-3.5 py-2.5 text-xs"
                >
                  {threadsError}
                </div>
              ) : null}

              {activeFolder === "scheduled" ? (
                <div className="flex-1 overflow-y-auto p-3">
                  {scheduledLoading ? (
                    <div className="text-ink-secondary flex items-center justify-center gap-2 py-8 text-xs">
                      <Loader2
                        className="text-accent h-4 w-4 animate-spin motion-reduce:animate-none"
                        aria-hidden="true"
                      />
                      <span>Loading scheduled sends...</span>
                    </div>
                  ) : scheduledMessages.length === 0 ? (
                    <div className="py-12 text-center">
                      <CalendarClock
                        className="text-ink-muted mx-auto h-8 w-8"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                      <p className="text-ink mt-3 text-sm font-medium">
                        No scheduled messages
                      </p>
                      <p className="text-ink-muted mt-1 text-xs">
                        Use Schedule in the composer to queue a future send.
                      </p>
                    </div>
                  ) : (
                    <ul className="space-y-2.5">
                      {scheduledMessages.map((item) => (
                        <li
                          key={item.id}
                          className="border-hairline bg-paper space-y-2 rounded-xl border p-3.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-ink truncate text-sm font-medium">
                                {item.subject || "(No subject)"}
                              </p>
                              <p className="text-ink-secondary truncate font-mono text-xs">
                                To: {item.to.map((r) => r.email).join(", ")}
                              </p>
                            </div>
                            <span className="border-accent/25 bg-accent-soft text-accent shrink-0 rounded border px-2 py-0.5 font-mono text-[11px]">
                              {item.status}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="text-ink-muted font-mono">
                              {new Date(item.scheduled_at).toLocaleString()}
                            </span>
                            {item.status === "scheduled" ? (
                              <button
                                type="button"
                                onClick={() => {
                                  void cancelScheduledMessage(item.id).then(
                                    () => {
                                      setScheduledMessages((prev) =>
                                        prev.filter((m) => m.id !== item.id)
                                      );
                                    }
                                  );
                                }}
                                className="border-hairline bg-card text-negative hover:bg-negative/5 rounded-md border px-2.5 py-1 text-xs font-medium"
                              >
                                Cancel send
                              </button>
                            ) : null}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : (
                <VirtualizedThreadList
                  threads={threads}
                  selectedThreadId={selectedThreadId}
                  selectedThreadIds={selectedThreadIds}
                  density={preferences.density ?? "comfortable"}
                  timezone={preferences.timezone}
                  isLoading={threadsLoading}
                  hasMore={Boolean(nextCursor)}
                  loadingMore={loadingMore}
                  onLoadMore={() =>
                    void fetchThreads({ cursor: nextCursor, append: true })
                  }
                  onSelectThread={handleSelectLiveThread}
                  onToggleCheck={toggleThreadSelection}
                  onSelectAll={selectAllThreads}
                  onClearSelection={clearThreadSelection}
                  onToggleStar={(thread) =>
                    void handleThreadAction(
                      thread.id,
                      thread.is_starred ? "unstar" : "star"
                    )
                  }
                  onBatchAction={handleBatchAction}
                  onKeyboardArchive={(thread) =>
                    void handleThreadAction(thread.id, "archive")
                  }
                  onKeyboardReply={() => {
                    if (selectedThreadDetail?.messages.length) {
                      const lastMsg =
                        selectedThreadDetail.messages[
                          selectedThreadDetail.messages.length - 1
                        ];
                      handleOpenReply(lastMsg, "reply");
                    }
                  }}
                  onKeyboardCompose={() =>
                    openComposer({
                      mode: "new",
                      accountId:
                        activeAccountId !== "all"
                          ? activeAccountId
                          : (defaultAccount?.id ?? null),
                    })
                  }
                  onKeyboardSearch={() => searchInputRef.current?.focus()}
                />
              )}
            </section>

            <main
              aria-label="Email reading pane"
              className="bg-card hidden min-h-0 flex-1 flex-col lg:flex"
            >
              <ThreadReaderPane
                thread={selectedThreadDetail}
                isLoading={threadDetailLoading}
                error={threadDetailError}
                timezone={preferences.timezone}
                blockRemoteImages={preferences.block_remote_images}
                aiEnabled={aiEnabled}
                aiConsentGranted={preferences.ai_consent_granted}
                fullViewHref={
                  selectedThreadId ? `/inbox/${selectedThreadId}` : undefined
                }
                onRetry={() => {
                  if (selectedThreadId) {
                    setThreadDetailLoading(true);
                    void getMailThread(selectedThreadId)
                      .then((d) => setThreadDetail(d))
                      .catch((err) =>
                        setThreadDetailError(
                          err instanceof Error
                            ? err.message
                            : "Unable to load thread."
                        )
                      )
                      .finally(() => setThreadDetailLoading(false));
                  }
                }}
                onReply={(msg) => handleOpenReply(msg, "reply")}
                onReplyAll={(msg) => handleOpenReply(msg, "reply_all")}
                onForward={(msg) => handleOpenReply(msg, "forward")}
                onAction={(action, opts) => {
                  if (selectedThreadId) {
                    return handleThreadAction(selectedThreadId, action, opts);
                  }
                  return undefined;
                }}
                onGrantAiConsent={async () => {
                  const updated = await updateMailPreferences({
                    ai_consent_granted: true,
                  });
                  setPreferences(updated);
                }}
              />
            </main>
          </div>
        )}
      </div>

      <ConnectedAccountsModal
        isOpen={connectedAccountsOpen}
        onClose={() => setConnectedAccountsOpen(false)}
      />

      {mailboxManagerOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mailbox-manager-modal-title"
        >
          <div
            className="bg-ink/35 fixed inset-0 backdrop-blur-[1px]"
            onClick={() => setMailboxManagerOpen(false)}
            aria-hidden="true"
          />
          <div className="border-hairline bg-card relative z-10 max-h-[88vh] w-full max-w-2xl overflow-y-auto rounded-xl border p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between gap-4">
              <h2
                id="mailbox-manager-modal-title"
                className="text-ink font-serif text-xl font-normal"
              >
                Gmail Mailboxes
              </h2>
              <button
                type="button"
                onClick={() => setMailboxManagerOpen(false)}
                aria-label="Close Gmail mailboxes dialog"
                className="text-ink-secondary hover:bg-raised hover:text-ink inline-flex h-8 w-8 items-center justify-center rounded-lg"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <MailboxAccountsManager
              accounts={accounts}
              syncProgressByAccount={syncProgressByAccount}
              onAccountsChanged={setAccounts}
            />
          </div>
        </div>
      ) : null}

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
