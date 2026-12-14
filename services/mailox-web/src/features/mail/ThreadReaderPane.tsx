"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  ExternalLink,
  Forward,
  Inbox,
  Loader2,
  Mail,
  MailOpen,
  Paperclip,
  RefreshCw,
  Reply,
  ReplyAll,
  Send,
  ShieldAlert,
  Sparkles,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { CategoryBadge } from "@/components/CategoryBadge";
import {
  AttachmentPreviewModal,
  downloadMailAttachment,
  formatFileSize,
  isPreviewableAttachment,
} from "@/features/mail/AttachmentPreviewModal";
import { SanitizedMessageFrame } from "@/features/mail/SanitizedMessageFrame";
import { summarizeMailThread, updateMailPreferences } from "@/lib/apiClient";
import type {
  AiThreadSummary,
  EmailAddress,
  MailAttachment,
  MailMessage,
  MailThreadDetail,
  ThreadActionType,
} from "@/lib/mail/types";
import { useMailStore } from "@/stores/mailStore";

export interface ThreadReaderPaneProps {
  thread: MailThreadDetail | null;
  isLoading?: boolean;
  error?: string | null;
  timezone?: string;
  blockRemoteImages?: boolean;
  aiEnabled?: boolean;
  aiConsentGranted?: boolean;
  onBack?: () => void;
  onRetry?: () => void;
  onReply?: (message: MailMessage) => void;
  onReplyAll?: (message: MailMessage) => void;
  onForward?: (message: MailMessage) => void;
  onQuickReply?: (
    bodyText: string,
    message: MailMessage
  ) => Promise<void> | void;
  onAction?: (
    action: ThreadActionType,
    options?: { snoozedUntil?: string; folder?: string }
  ) => Promise<void> | void;
  onGrantAiConsent?: () => Promise<void> | void;
  fullViewHref?: string;
}

function getSenderInitials(address: EmailAddress): string {
  const source = (address.name || address.email || "?").trim();
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  if (parts.length === 0) {
    return "?";
  }
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function formatAddress(addr: EmailAddress): string {
  return addr.name ? `${addr.name} <${addr.email}>` : addr.email;
}

function formatTimestamp(isoString: string, timezone?: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return isoString;
  }
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: timezone || undefined,
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

function computeSnoozePreset(
  preset: "later_today" | "tomorrow_9am" | "next_week"
): string {
  const now = new Date();
  if (preset === "later_today") {
    const target = new Date(now.getTime() + 4 * 60 * 60 * 1000);
    return target.toISOString();
  }
  if (preset === "tomorrow_9am") {
    const target = new Date(now);
    target.setDate(target.getDate() + 1);
    target.setHours(9, 0, 0, 0);
    return target.toISOString();
  }
  const target = new Date(now);
  const daysUntilMonday = (8 - target.getDay()) % 7 || 7;
  target.setDate(target.getDate() + daysUntilMonday);
  target.setHours(9, 0, 0, 0);
  return target.toISOString();
}

export function ThreadReaderPane({
  thread,
  isLoading = false,
  error = null,
  timezone,
  blockRemoteImages = true,
  aiEnabled = false,
  aiConsentGranted = false,
  onBack,
  onRetry,
  onReply,
  onReplyAll,
  onForward,
  onQuickReply,
  onAction,
  onGrantAiConsent,
  fullViewHref,
}: ThreadReaderPaneProps) {
  const setPreferences = useMailStore((state) => state.setPreferences);
  const updateThreadAiSummary = useMailStore(
    (state) => state.updateThreadAiSummary
  );

  const [expandedMessageIds, setExpandedMessageIds] = useState<Set<string>>(
    new Set()
  );
  const [remoteImagesAllowedByMsg, setRemoteImagesAllowedByMsg] = useState<
    Record<string, boolean>
  >({});
  const [previewAttachment, setPreviewAttachment] =
    useState<MailAttachment | null>(null);
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [customSnoozeValue, setCustomSnoozeValue] = useState("");

  const [summaryData, setSummaryData] = useState<AiThreadSummary | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [consentPromptOpen, setConsentPromptOpen] = useState(false);
  const [consentSaving, setConsentSaving] = useState(false);
  const [quickReplyText, setQuickReplyText] = useState("");
  const [quickReplySending, setQuickReplySending] = useState(false);
  const [quickReplyError, setQuickReplyError] = useState<string | null>(null);

  const messages = useMemo(() => thread?.messages ?? [], [thread]);
  const latestMessage = messages[messages.length - 1] ?? null;

  useEffect(() => {
    if (!thread) {
      setExpandedMessageIds(new Set());
      setSummaryData(null);
      setSummaryError(null);
      setSnoozeOpen(false);
      return;
    }

    const lastMsg = thread.messages[thread.messages.length - 1];
    const initialExpanded = new Set<string>();
    for (const msg of thread.messages) {
      if (!msg.is_read) {
        initialExpanded.add(msg.id);
      }
    }
    if (lastMsg) {
      initialExpanded.add(lastMsg.id);
    }
    setExpandedMessageIds(initialExpanded);
    setRemoteImagesAllowedByMsg({});
    setAttachmentNotice(null);
    setSummaryError(null);
    setSnoozeOpen(false);
    setQuickReplyText("");
    setQuickReplyError(null);

    if (thread.ai_summary) {
      setSummaryData({
        thread_id: thread.id,
        summary: thread.ai_summary,
        generated_at: thread.last_message_at,
        cached: true,
      });
    } else {
      setSummaryData(null);
    }
  }, [thread]);

  function toggleMessageExpanded(messageId: string) {
    setExpandedMessageIds((prev) => {
      const next = new Set(prev);
      if (next.has(messageId)) {
        next.delete(messageId);
      } else {
        next.add(messageId);
      }
      return next;
    });
  }

  async function runThreadAction(
    action: ThreadActionType,
    options?: { snoozedUntil?: string; folder?: string }
  ) {
    if (!onAction) {
      return;
    }
    setActionBusy(action);
    try {
      await onAction(action, options);
    } finally {
      setActionBusy(null);
    }
  }

  async function handleAttachmentClick(attachment: MailAttachment) {
    setAttachmentNotice(null);
    if (attachment.scan_status === "infected") {
      setAttachmentNotice(
        `Blocked "${attachment.filename}" because security scanning detected unsafe content.`
      );
      return;
    }

    if (isPreviewableAttachment(attachment.content_type, attachment.filename)) {
      setPreviewAttachment(attachment);
      return;
    }

    try {
      await downloadMailAttachment(attachment);
    } catch (err) {
      setAttachmentNotice(
        err instanceof Error ? err.message : "Unable to download attachment."
      );
    }
  }

  async function handleSummarizeClick() {
    if (!thread || !aiEnabled) {
      return;
    }
    if (!aiConsentGranted) {
      setConsentPromptOpen(true);
      return;
    }

    setSummaryLoading(true);
    setSummaryError(null);
    try {
      const result = await summarizeMailThread(thread.id, {
        subject: thread.subject,
      });
      setSummaryData(result);
      updateThreadAiSummary(thread.id, result.summary);
    } catch (err) {
      setSummaryError(
        err instanceof Error ? err.message : "Unable to summarize this thread."
      );
    } finally {
      setSummaryLoading(false);
    }
  }

  async function handleConfirmAiConsent() {
    setConsentSaving(true);
    setSummaryError(null);
    try {
      if (onGrantAiConsent) {
        await onGrantAiConsent();
      } else {
        const updated = await updateMailPreferences({
          ai_consent_granted: true,
        });
        setPreferences(updated);
      }
      setConsentPromptOpen(false);
      if (thread) {
        setSummaryLoading(true);
        try {
          const result = await summarizeMailThread(thread.id);
          setSummaryData(result);
          updateThreadAiSummary(thread.id, result.summary);
        } finally {
          setSummaryLoading(false);
        }
      }
    } catch (err) {
      setSummaryError(
        err instanceof Error ? err.message : "Unable to update AI consent."
      );
    } finally {
      setConsentSaving(false);
    }
  }

  function handleCustomSnoozeSubmit() {
    if (!customSnoozeValue) {
      return;
    }
    const parsed = new Date(customSnoozeValue);
    if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
      return;
    }
    setSnoozeOpen(false);
    void runThreadAction("snooze", { snoozedUntil: parsed.toISOString() });
  }

  if (isLoading) {
    return (
      <div className="bg-card animate-liquid-page flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12 text-center">
        <Loader2
          className="text-accent h-6 w-6 animate-spin"
          strokeWidth={2}
          aria-hidden="true"
        />
        <p className="text-ink-secondary text-sm">Loading conversation...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-card animate-liquid-page flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
        <AlertTriangle
          className="text-negative h-7 w-7"
          strokeWidth={2}
          aria-hidden="true"
        />
        <p className="text-ink mt-3 text-sm font-medium">
          Could not load conversation
        </p>
        <p className="text-ink-muted mt-1 max-w-sm text-xs">{error}</p>
        {onRetry ? (
          <button
            type="button"
            onClick={onRetry}
            className="border-hairline-strong bg-paper text-ink hover:bg-raised transition-liquid mt-4 inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
          >
            <RefreshCw
              className="h-3.5 w-3.5"
              strokeWidth={2}
              aria-hidden="true"
            />
            <span>Retry</span>
          </button>
        ) : null}
      </div>
    );
  }

  if (!thread) {
    return (
      <div className="bg-card animate-liquid-page flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
        <Inbox
          className="text-ink-muted h-8 w-8"
          strokeWidth={2}
          aria-hidden="true"
        />
        <p className="text-ink mt-3 text-sm font-medium">
          Select a conversation to read
        </p>
        <p className="text-ink-muted mt-1 text-xs">
          Choose any thread from the list to inspect messages and attachments
        </p>
      </div>
    );
  }

  async function handleQuickReplySubmit(event: React.FormEvent) {
    event.preventDefault();
    if (
      !latestMessage ||
      !onQuickReply ||
      !quickReplyText.trim() ||
      quickReplySending
    ) {
      return;
    }
    setQuickReplySending(true);
    setQuickReplyError(null);
    try {
      await onQuickReply(quickReplyText.trim(), latestMessage);
      setQuickReplyText("");
    } catch (err) {
      setQuickReplyError(
        err instanceof Error ? err.message : "Unable to send reply."
      );
    } finally {
      setQuickReplySending(false);
    }
  }

  return (
    <article className="bg-card animate-liquid-page flex h-full min-h-0 flex-col">
      <header className="border-hairline bg-card shrink-0 border-b px-4 py-4 sm:px-6 sm:py-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            {onBack ? (
              <button
                type="button"
                onClick={onBack}
                aria-label="Back to thread list"
                className="border-hairline bg-paper text-ink-secondary hover:bg-raised hover:text-ink focus-visible:ring-accent transition-liquid mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border focus-visible:ring-2 focus-visible:outline-none motion-reduce:transition-none"
              >
                <ArrowLeft
                  className="h-4 w-4"
                  strokeWidth={2}
                  aria-hidden="true"
                />
              </button>
            ) : null}

            <div className="min-w-0 flex-1">
              <h1 className="text-ink font-serif text-xl font-normal tracking-[-0.015em] sm:text-2xl">
                {thread.subject || "(No subject)"}
              </h1>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {thread.classification ? (
                  <CategoryBadge
                    category={thread.classification.category}
                    subcategory={thread.classification.subcategory}
                    confidence={thread.classification.confidence}
                    source={thread.classification.source}
                    size="sm"
                  />
                ) : null}
                <span className="text-ink-muted font-mono text-xs tabular-nums">
                  {thread.message_count}{" "}
                  {thread.message_count === 1 ? "message" : "messages"}
                </span>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                void runThreadAction(thread.is_starred ? "unstar" : "star")
              }
              disabled={actionBusy === "star" || actionBusy === "unstar"}
              aria-label={thread.is_starred ? "Remove star" : "Star thread"}
              aria-pressed={thread.is_starred}
              className="border-hairline bg-paper text-ink-secondary hover:bg-raised hover:text-ink focus-visible:ring-accent inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-none motion-reduce:transition-none"
            >
              <Star
                className={`h-4 w-4 ${
                  thread.is_starred ? "fill-amber-500 text-amber-600" : ""
                }`}
                strokeWidth={2}
                aria-hidden="true"
              />
            </button>

            {fullViewHref ? (
              <Link
                href={fullViewHref}
                className="border-hairline bg-paper text-ink-secondary hover:border-hairline-strong hover:bg-raised hover:text-ink focus-visible:ring-accent transition-liquid inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium focus-visible:ring-2 focus-visible:outline-none motion-reduce:transition-none"
              >
                <span className="hidden sm:inline">Full view</span>
                <ExternalLink
                  className="text-ink-muted h-3.5 w-3.5"
                  strokeWidth={2}
                  aria-hidden="true"
                />
              </Link>
            ) : null}
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <div
            className="flex flex-wrap items-center gap-1.5"
            role="group"
            aria-label="Conversation actions"
          >
            {latestMessage && onReply ? (
              <button
                type="button"
                onClick={() => onReply(latestMessage)}
                className="bg-accent hover:bg-accent-hover focus-visible:ring-accent inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium text-white transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-none motion-reduce:transition-none"
              >
                <Reply
                  className="h-3.5 w-3.5"
                  strokeWidth={2}
                  aria-hidden="true"
                />
                <span>Reply</span>
              </button>
            ) : null}

            {latestMessage && onReplyAll ? (
              <button
                type="button"
                onClick={() => onReplyAll(latestMessage)}
                className="border-hairline bg-paper text-ink-secondary hover:bg-raised hover:text-ink focus-visible:ring-accent transition-liquid inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium focus-visible:ring-2 focus-visible:outline-none motion-reduce:transition-none"
              >
                <ReplyAll
                  className="h-3.5 w-3.5"
                  strokeWidth={2}
                  aria-hidden="true"
                />
                <span>Reply all</span>
              </button>
            ) : null}

            {latestMessage && onForward ? (
              <button
                type="button"
                onClick={() => onForward(latestMessage)}
                className="border-hairline bg-paper text-ink-secondary hover:bg-raised hover:text-ink focus-visible:ring-accent transition-liquid inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium focus-visible:ring-2 focus-visible:outline-none motion-reduce:transition-none"
              >
                <Forward
                  className="h-3.5 w-3.5"
                  strokeWidth={2}
                  aria-hidden="true"
                />
                <span>Forward</span>
              </button>
            ) : null}

            {onAction ? (
              <>
                <button
                  type="button"
                  onClick={() => void runThreadAction("archive")}
                  disabled={actionBusy !== null}
                  className="border-hairline bg-paper text-ink-secondary hover:bg-raised hover:text-ink focus-visible:ring-accent transition-liquid inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium focus-visible:ring-2 focus-visible:outline-none disabled:opacity-60 motion-reduce:transition-none"
                >
                  <Archive
                    className="h-3.5 w-3.5"
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                  <span>Archive</span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    void runThreadAction(
                      thread.is_read ? "mark_unread" : "mark_read"
                    )
                  }
                  disabled={actionBusy !== null}
                  className="border-hairline bg-paper text-ink-secondary hover:bg-raised hover:text-ink focus-visible:ring-accent transition-liquid inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium focus-visible:ring-2 focus-visible:outline-none disabled:opacity-60 motion-reduce:transition-none"
                >
                  {thread.is_read ? (
                    <Mail
                      className="h-3.5 w-3.5"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                  ) : (
                    <MailOpen
                      className="h-3.5 w-3.5"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                  )}
                  <span>{thread.is_read ? "Unread" : "Read"}</span>
                </button>

                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setSnoozeOpen((prev) => !prev)}
                    aria-expanded={snoozeOpen}
                    disabled={actionBusy !== null}
                    className="border-hairline bg-paper text-ink-secondary hover:bg-raised hover:text-ink focus-visible:ring-accent transition-liquid inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium focus-visible:ring-2 focus-visible:outline-none disabled:opacity-60 motion-reduce:transition-none"
                  >
                    <Clock
                      className="h-3.5 w-3.5"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                    <span>Snooze</span>
                  </button>

                  {snoozeOpen ? (
                    <div
                      role="dialog"
                      aria-label="Snooze conversation"
                      className="border-hairline bg-card absolute left-0 z-20 mt-1.5 w-64 rounded-xl border p-3 shadow-lg"
                    >
                      <p className="text-ink text-xs font-medium">
                        Snooze until
                      </p>
                      <div className="mt-2 space-y-1">
                        <button
                          type="button"
                          onClick={() => {
                            setSnoozeOpen(false);
                            void runThreadAction("snooze", {
                              snoozedUntil: computeSnoozePreset("later_today"),
                            });
                          }}
                          className="text-ink-secondary hover:bg-raised hover:text-ink block w-full rounded-md px-2.5 py-1.5 text-left text-xs"
                        >
                          Later today (+4 hours)
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSnoozeOpen(false);
                            void runThreadAction("snooze", {
                              snoozedUntil: computeSnoozePreset("tomorrow_9am"),
                            });
                          }}
                          className="text-ink-secondary hover:bg-raised hover:text-ink block w-full rounded-md px-2.5 py-1.5 text-left text-xs"
                        >
                          Tomorrow, 9:00 AM
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSnoozeOpen(false);
                            void runThreadAction("snooze", {
                              snoozedUntil: computeSnoozePreset("next_week"),
                            });
                          }}
                          className="text-ink-secondary hover:bg-raised hover:text-ink block w-full rounded-md px-2.5 py-1.5 text-left text-xs"
                        >
                          Next Monday, 9:00 AM
                        </button>
                      </div>
                      <div className="border-hairline mt-2.5 space-y-2 border-t pt-2.5">
                        <label className="text-ink-muted block text-[11px] font-medium">
                          Pick date &amp; time ({timezone || "local"})
                        </label>
                        <input
                          type="datetime-local"
                          value={customSnoozeValue}
                          onChange={(e) => setCustomSnoozeValue(e.target.value)}
                          className="border-hairline bg-paper text-ink w-full rounded-md border px-2 py-1 text-xs"
                        />
                        <button
                          type="button"
                          onClick={handleCustomSnoozeSubmit}
                          disabled={!customSnoozeValue}
                          className="bg-accent hover:bg-accent-hover w-full rounded-md px-2.5 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                        >
                          Apply snooze
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>

                <button
                  type="button"
                  onClick={() => void runThreadAction("trash")}
                  disabled={actionBusy !== null}
                  className="border-hairline bg-paper text-ink-secondary hover:border-negative/30 hover:bg-negative/5 hover:text-negative focus-visible:ring-accent inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-none disabled:opacity-60 motion-reduce:transition-none"
                >
                  <Trash2
                    className="h-3.5 w-3.5"
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                  <span>Trash</span>
                </button>
              </>
            ) : null}
          </div>

          {aiEnabled ? (
            <button
              type="button"
              onClick={() => void handleSummarizeClick()}
              disabled={summaryLoading}
              className="border-accent/25 bg-accent-soft/70 text-accent hover:bg-accent-soft focus-visible:ring-accent transition-liquid inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium focus-visible:ring-2 focus-visible:outline-none disabled:opacity-60 motion-reduce:transition-none"
            >
              {summaryLoading ? (
                <Loader2
                  className="h-3.5 w-3.5 animate-spin"
                  strokeWidth={2}
                  aria-hidden="true"
                />
              ) : (
                <Sparkles
                  className="h-3.5 w-3.5"
                  strokeWidth={2}
                  aria-hidden="true"
                />
              )}
              <span>Summarize Thread</span>
            </button>
          ) : null}
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
        <div className="mx-auto max-w-3xl space-y-4">
          {aiEnabled && (summaryData || summaryError || summaryLoading) ? (
            <section
              aria-label="AI thread summary"
              className="border-accent/25 bg-accent-soft/35 rounded-xl border p-4"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Sparkles
                    className="text-accent h-4 w-4 shrink-0"
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                  <h2 className="text-ink text-xs font-semibold">
                    AI Thread Summary
                  </h2>
                </div>
                {summaryData ? (
                  <button
                    type="button"
                    onClick={() => void handleSummarizeClick()}
                    disabled={summaryLoading}
                    className="text-accent hover:text-accent-hover inline-flex items-center gap-1 text-xs font-medium"
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${summaryLoading ? "animate-spin" : ""}`}
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                    <span>Refresh</span>
                  </button>
                ) : null}
              </div>

              {summaryLoading && !summaryData ? (
                <p className="text-ink-secondary mt-2 text-xs">
                  Summarizing conversation...
                </p>
              ) : null}

              {summaryError ? (
                <p className="text-negative mt-2 text-xs">{summaryError}</p>
              ) : null}

              {summaryData ? (
                <div className="mt-2.5 space-y-2 text-sm leading-relaxed">
                  <p className="text-ink">{summaryData.summary}</p>
                  {summaryData.key_points &&
                  summaryData.key_points.length > 0 ? (
                    <ul className="marker:text-accent text-ink-secondary list-disc space-y-1 pl-5 text-xs">
                      {summaryData.key_points.map((point, idx) => (
                        <li key={idx}>{point}</li>
                      ))}
                    </ul>
                  ) : null}
                  {summaryData.action_items &&
                  summaryData.action_items.length > 0 ? (
                    <div className="border-hairline mt-2 border-t pt-2">
                      <p className="text-ink text-xs font-medium">
                        Action items
                      </p>
                      <ul className="mt-1 space-y-1 text-xs">
                        {summaryData.action_items.map((item, idx) => (
                          <li
                            key={idx}
                            className="text-ink-secondary flex items-start gap-1.5"
                          >
                            <CheckCircle2
                              className="text-accent mt-0.5 h-3.5 w-3.5 shrink-0"
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}

          {attachmentNotice ? (
            <div
              role="alert"
              className="border-negative/25 bg-negative/5 text-negative flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-xs"
            >
              <span>{attachmentNotice}</span>
              <button
                type="button"
                onClick={() => setAttachmentNotice(null)}
                aria-label="Dismiss attachment alert"
                className="hover:opacity-75"
              >
                <X className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          ) : null}

          {messages.map((message, index) => {
            const isLast = index === messages.length - 1;
            const isExpanded = expandedMessageIds.has(message.id) || isLast;
            const allowRemote =
              remoteImagesAllowedByMsg[message.id] ?? !blockRemoteImages;
            const visibleAttachments = (message.attachments ?? []).filter(
              (att) => !att.is_inline
            );

            return (
              <section
                key={message.id}
                aria-label={`Message from ${message.from.name || message.from.email}`}
                className="border-hairline bg-card rounded-xl border transition-colors duration-150 motion-reduce:transition-none"
              >
                <div
                  className={`flex items-start justify-between gap-3 px-4 py-3.5 sm:px-5 ${
                    isExpanded ? "border-hairline border-b" : ""
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => toggleMessageExpanded(message.id)}
                    aria-expanded={isExpanded}
                    className="focus-visible:ring-accent flex min-w-0 flex-1 items-start gap-3 rounded-md text-left focus-visible:ring-2 focus-visible:outline-none"
                  >
                    <div
                      className="border-hairline bg-raised/75 text-ink-secondary flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border text-xs font-medium"
                      aria-hidden="true"
                    >
                      {getSenderInitials(message.from)}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="text-ink text-sm font-medium">
                          {message.from.name || message.from.email}
                        </span>
                        <span className="text-ink-muted truncate font-mono text-xs">
                          &lt;{message.from.email}&gt;
                        </span>
                        {!message.is_read ? (
                          <span className="text-accent inline-flex items-center gap-1 text-xs font-medium">
                            <span
                              className="bg-accent h-1.5 w-1.5 rounded-full"
                              aria-hidden="true"
                            />
                            <span>Unread</span>
                          </span>
                        ) : null}
                      </div>

                      {isExpanded ? (
                        <div className="text-ink-secondary mt-1 space-y-0.5 text-xs">
                          <p className="truncate">
                            <span className="text-ink-muted">To: </span>
                            {message.to.length > 0
                              ? message.to.map(formatAddress).join(", ")
                              : "—"}
                          </p>
                          {message.cc && message.cc.length > 0 ? (
                            <p className="truncate">
                              <span className="text-ink-muted">Cc: </span>
                              {message.cc.map(formatAddress).join(", ")}
                            </p>
                          ) : null}
                        </div>
                      ) : (
                        <p className="text-ink-muted mt-0.5 truncate text-xs">
                          {message.snippet || message.body_text || ""}
                        </p>
                      )}
                    </div>
                  </button>

                  <div className="flex shrink-0 items-center gap-2">
                    <time
                      dateTime={message.received_at}
                      className="text-ink-muted hidden font-mono text-xs tabular-nums sm:inline"
                    >
                      {formatTimestamp(message.received_at, timezone)}
                    </time>
                    <button
                      type="button"
                      onClick={() => toggleMessageExpanded(message.id)}
                      aria-label={
                        isExpanded ? "Collapse message" : "Expand message"
                      }
                      className="text-ink-muted hover:bg-raised hover:text-ink inline-flex h-7 w-7 items-center justify-center rounded-md"
                    >
                      {isExpanded ? (
                        <ChevronUp className="h-4 w-4" strokeWidth={2} />
                      ) : (
                        <ChevronDown className="h-4 w-4" strokeWidth={2} />
                      )}
                    </button>
                  </div>
                </div>

                {isExpanded ? (
                  <div className="space-y-4 px-4 py-4 sm:px-5">
                    <time
                      dateTime={message.received_at}
                      className="text-ink-muted block font-mono text-xs tabular-nums sm:hidden"
                    >
                      {formatTimestamp(message.received_at, timezone)}
                    </time>

                    <SanitizedMessageFrame
                      messageId={message.id}
                      subject={message.subject}
                      bodyHtml={message.body_html}
                      bodyText={message.body_text}
                      hasRemoteImages={message.has_remote_images}
                      allowRemoteImages={allowRemote}
                      attachments={message.attachments}
                      onLoadRemoteImages={() =>
                        setRemoteImagesAllowedByMsg((prev) => ({
                          ...prev,
                          [message.id]: true,
                        }))
                      }
                    />

                    {visibleAttachments.length > 0 ? (
                      <div className="border-hairline border-t pt-3">
                        <p className="text-ink-muted mb-2 flex items-center gap-1.5 text-xs font-medium">
                          <Paperclip
                            className="h-3.5 w-3.5"
                            strokeWidth={2}
                            aria-hidden="true"
                          />
                          <span>
                            {visibleAttachments.length}{" "}
                            {visibleAttachments.length === 1
                              ? "attachment"
                              : "attachments"}
                          </span>
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {visibleAttachments.map((att) => {
                            const previewable = isPreviewableAttachment(
                              att.content_type,
                              att.filename
                            );
                            const infected = att.scan_status === "infected";

                            return (
                              <button
                                key={att.id}
                                type="button"
                                onClick={() => void handleAttachmentClick(att)}
                                className={`focus-visible:ring-accent inline-flex max-w-full items-center gap-2 rounded-lg border px-3 py-1.5 text-left text-xs transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-none motion-reduce:transition-none ${
                                  infected
                                    ? "border-negative/30 bg-negative/5 text-negative"
                                    : "border-hairline bg-paper text-ink hover:border-hairline-strong hover:bg-raised/70"
                                }`}
                              >
                                {infected ? (
                                  <ShieldAlert
                                    className="h-3.5 w-3.5 shrink-0"
                                    strokeWidth={2}
                                    aria-hidden="true"
                                  />
                                ) : previewable ? (
                                  <Paperclip
                                    className="text-accent h-3.5 w-3.5 shrink-0"
                                    strokeWidth={2}
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <Download
                                    className="text-ink-muted h-3.5 w-3.5 shrink-0"
                                    strokeWidth={2}
                                    aria-hidden="true"
                                  />
                                )}
                                <span className="truncate font-medium">
                                  {att.filename}
                                </span>
                                <span className="text-ink-muted shrink-0 font-mono tabular-nums">
                                  {formatFileSize(att.size_bytes)}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ) : null}

                    {onReply || onReplyAll || onForward ? (
                      <div className="border-hairline flex flex-wrap items-center gap-2 border-t pt-3">
                        {onReply ? (
                          <button
                            type="button"
                            onClick={() => onReply(message)}
                            className="border-hairline bg-paper text-ink-secondary hover:bg-raised hover:text-ink inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium"
                          >
                            <Reply
                              className="h-3.5 w-3.5"
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                            <span>Reply</span>
                          </button>
                        ) : null}
                        {onReplyAll ? (
                          <button
                            type="button"
                            onClick={() => onReplyAll(message)}
                            className="border-hairline bg-paper text-ink-secondary hover:bg-raised hover:text-ink transition-liquid inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium"
                          >
                            <ReplyAll
                              className="h-3.5 w-3.5"
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                            <span>Reply all</span>
                          </button>
                        ) : null}
                        {onForward ? (
                          <button
                            type="button"
                            onClick={() => onForward(message)}
                            className="border-hairline bg-paper text-ink-secondary hover:bg-raised hover:text-ink transition-liquid inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium"
                          >
                            <Forward
                              className="h-3.5 w-3.5"
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                            <span>Forward</span>
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </section>
            );
          })}
        </div>
      </div>

      {latestMessage && onQuickReply ? (
        <form
          onSubmit={(e) => void handleQuickReplySubmit(e)}
          aria-label="Quick reply"
          className="border-hairline bg-paper/70 shrink-0 border-t px-4 py-3 sm:px-6"
        >
          <div className="mx-auto max-w-3xl space-y-2">
            {quickReplyError ? (
              <p role="alert" className="text-negative text-xs">
                {quickReplyError}
              </p>
            ) : null}
            <div className="border-hairline bg-card focus-within:border-accent/50 transition-liquid rounded-xl border p-2.5 shadow-2xs">
              <textarea
                rows={2}
                value={quickReplyText}
                onChange={(e) => setQuickReplyText(e.target.value)}
                aria-label="Quick reply message"
                placeholder={`Reply to ${latestMessage.from.name || latestMessage.from.email}...`}
                className="text-ink placeholder:text-ink-muted w-full resize-none bg-transparent text-sm leading-relaxed focus:outline-none"
              />
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                {onReply ? (
                  <button
                    type="button"
                    onClick={() => onReply(latestMessage)}
                    className="text-ink-secondary hover:text-ink transition-liquid text-xs font-medium underline-offset-4 hover:underline"
                  >
                    Open full composer
                  </button>
                ) : (
                  <span />
                )}
                <button
                  type="submit"
                  disabled={!quickReplyText.trim() || quickReplySending}
                  className="bg-accent hover:bg-accent-hover focus-visible:ring-accent transition-liquid inline-flex h-8 items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium text-white focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50"
                >
                  {quickReplySending ? (
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                  ) : (
                    <Send
                      className="h-3.5 w-3.5"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                  )}
                  <span>{quickReplySending ? "Sending..." : "Send reply"}</span>
                </button>
              </div>
            </div>
          </div>
        </form>
      ) : null}

      {consentPromptOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ai-consent-dialog-title"
        >
          <div
            className="bg-ink/40 fixed inset-0 backdrop-blur-[1px]"
            onClick={() => setConsentPromptOpen(false)}
            aria-hidden="true"
          />
          <div className="border-hairline bg-card relative z-10 w-full max-w-md rounded-xl border p-6 shadow-xl">
            <div className="flex items-start gap-3">
              <div className="bg-accent-soft text-accent flex h-9 w-9 shrink-0 items-center justify-center rounded-lg">
                <Sparkles
                  className="h-4 w-4"
                  strokeWidth={2}
                  aria-hidden="true"
                />
              </div>
              <div className="space-y-1.5">
                <h2
                  id="ai-consent-dialog-title"
                  className="text-ink font-serif text-lg font-normal"
                >
                  Enable Mailox AI Assistance?
                </h2>
                <p className="text-ink-secondary text-xs leading-relaxed">
                  With your consent, Mailox processes the active conversation to
                  generate summaries and compose suggestions. Your mailbox data
                  is never sold or used to train public ML models, and you can
                  revoke AI consent anytime in Settings.
                </p>
              </div>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConsentPromptOpen(false)}
                className="border-hairline bg-paper text-ink-secondary hover:bg-raised rounded-lg border px-3.5 py-2 text-xs font-medium"
              >
                Not now
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmAiConsent()}
                disabled={consentSaving}
                className="bg-accent hover:bg-accent-hover inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium text-white disabled:opacity-60"
              >
                {consentSaving ? (
                  <Loader2
                    className="h-3.5 w-3.5 animate-spin"
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                ) : null}
                <span>Enable AI &amp; Summarize</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <AttachmentPreviewModal
        attachment={previewAttachment}
        isOpen={previewAttachment !== null}
        onClose={() => setPreviewAttachment(null)}
      />
    </article>
  );
}
