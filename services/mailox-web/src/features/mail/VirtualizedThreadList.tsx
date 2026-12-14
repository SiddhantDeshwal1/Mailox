"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Archive,
  ExternalLink,
  Inbox,
  Loader2,
  Mail,
  MailOpen,
  Paperclip,
  Star,
  Trash2,
} from "lucide-react";
import { CategoryBadge } from "@/components/CategoryBadge";
import type { MailThreadSummary, ThreadActionType } from "@/lib/mail/types";

export interface VirtualizedThreadListProps {
  threads: MailThreadSummary[];
  selectedThreadId: string | null;
  selectedThreadIds: string[];
  density?: "comfortable" | "compact";
  timezone?: string;
  isLoading?: boolean;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  onSelectThread: (thread: MailThreadSummary) => void;
  onToggleCheck: (threadId: string) => void;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onToggleStar?: (thread: MailThreadSummary) => void;
  onBatchAction: (action: ThreadActionType) => Promise<void> | void;
  onKeyboardArchive?: (thread: MailThreadSummary) => void;
  onKeyboardReply?: (thread: MailThreadSummary) => void;
  onKeyboardCompose?: () => void;
  onKeyboardSearch?: () => void;
  emptyTitle?: string;
  emptyDescription?: string;
}

const VIRTUALIZATION_THRESHOLD = 30;
const OVERSCAN_ROWS = 6;
const JSDOM_FALLBACK_HEIGHT = 640;

function formatThreadTime(iso: string, timezone?: string): string {
  if (!iso) {
    return "";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  try {
    const now = new Date();
    const sameDay =
      date.getFullYear() === now.getFullYear() &&
      date.getMonth() === now.getMonth() &&
      date.getDate() === now.getDate();

    if (sameDay) {
      return new Intl.DateTimeFormat(undefined, {
        timeZone: timezone || undefined,
        hour: "numeric",
        minute: "2-digit",
      }).format(date);
    }

    return new Intl.DateTimeFormat(undefined, {
      timeZone: timezone || undefined,
      month: "short",
      day: "numeric",
    }).format(date);
  } catch {
    return iso;
  }
}

function getPrimarySenderLabel(thread: MailThreadSummary): string {
  const first = thread.participants[0];
  if (!first) {
    return "Unknown sender";
  }
  return first.name?.trim() || first.email;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (target.isContentEditable || target.closest('[contenteditable="true"]')) {
    return true;
  }
  return false;
}

export function VirtualizedThreadList({
  threads,
  selectedThreadId,
  selectedThreadIds,
  density = "comfortable",
  timezone,
  isLoading = false,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  onSelectThread,
  onToggleCheck,
  onSelectAll,
  onClearSelection,
  onToggleStar,
  onBatchAction,
  onKeyboardArchive,
  onKeyboardReply,
  onKeyboardCompose,
  onKeyboardSearch,
  emptyTitle = "No conversations found",
  emptyDescription = "Messages matching this view will appear here.",
}: VirtualizedThreadListProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(JSDOM_FALLBACK_HEIGHT);
  const [batchBusy, setBatchBusy] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");

  const rowHeight = density === "compact" ? 96 : 122;
  const shouldVirtualize = threads.length > VIRTUALIZATION_THRESHOLD;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) {
      return;
    }

    const measure = () => {
      if (el.clientHeight > 0) {
        setViewportHeight(el.clientHeight);
      }
    };
    measure();

    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(measure);
      observer.observe(el);
      return () => observer.disconnect();
    }
    return undefined;
  }, [threads.length]);

  const activeThread = useMemo(() => {
    if (!selectedThreadId) {
      return threads[0] ?? null;
    }
    return (
      threads.find((thread) => thread.id === selectedThreadId) ??
      threads[0] ??
      null
    );
  }, [selectedThreadId, threads]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      if (isEditableElement(event.target)) {
        return;
      }
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) {
        return;
      }

      const key = event.key;
      if (key === "/") {
        if (onKeyboardSearch) {
          event.preventDefault();
          onKeyboardSearch();
          setAnnouncement("Search input focused");
        }
        return;
      }

      if (key === "c") {
        if (onKeyboardCompose) {
          event.preventDefault();
          onKeyboardCompose();
          setAnnouncement("Opening message composer");
        }
        return;
      }

      if (threads.length === 0) {
        return;
      }

      const currentIdx = activeThread
        ? threads.findIndex((t) => t.id === activeThread.id)
        : -1;

      if (key === "j" || key === "ArrowDown") {
        event.preventDefault();
        const nextIdx = Math.min(
          threads.length - 1,
          Math.max(0, currentIdx + 1)
        );
        const nextThread = threads[nextIdx];
        if (nextThread) {
          onSelectThread(nextThread);
          setAnnouncement(
            `Selected ${nextThread.subject || "conversation"} from ${getPrimarySenderLabel(nextThread)}`
          );
        }
        return;
      }

      if (key === "k" || key === "ArrowUp") {
        event.preventDefault();
        const prevIdx = currentIdx <= 0 ? 0 : Math.max(0, currentIdx - 1);
        const prevThread = threads[prevIdx];
        if (prevThread) {
          onSelectThread(prevThread);
          setAnnouncement(
            `Selected ${prevThread.subject || "conversation"} from ${getPrimarySenderLabel(prevThread)}`
          );
        }
        return;
      }

      if (key === "x" && activeThread) {
        event.preventDefault();
        onToggleCheck(activeThread.id);
        setAnnouncement(
          `Toggled selection for ${activeThread.subject || "conversation"}`
        );
        return;
      }

      if (key === "e" && activeThread && onKeyboardArchive) {
        event.preventDefault();
        onKeyboardArchive(activeThread);
        setAnnouncement(`Archived ${activeThread.subject || "conversation"}`);
        return;
      }

      if (key === "r" && activeThread && onKeyboardReply) {
        event.preventDefault();
        onKeyboardReply(activeThread);
        setAnnouncement(
          `Replying to ${activeThread.subject || "conversation"}`
        );
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    activeThread,
    onKeyboardArchive,
    onKeyboardCompose,
    onKeyboardReply,
    onKeyboardSearch,
    onSelectThread,
    onToggleCheck,
    threads,
  ]);

  async function runBatch(action: ThreadActionType, label: string) {
    if (selectedThreadIds.length === 0 || batchBusy) {
      return;
    }
    setBatchBusy(action);
    try {
      await onBatchAction(action);
      setAnnouncement(
        `${label} applied to ${selectedThreadIds.length} conversation${
          selectedThreadIds.length === 1 ? "" : "s"
        }`
      );
    } finally {
      setBatchBusy(null);
    }
  }

  const allSelected =
    threads.length > 0 && selectedThreadIds.length === threads.length;
  const hasSelection = selectedThreadIds.length > 0;

  const { startIndex, endIndex } = useMemo(() => {
    if (!shouldVirtualize) {
      return { startIndex: 0, endIndex: threads.length };
    }
    const effectiveHeight =
      viewportHeight > 0 ? viewportHeight : JSDOM_FALLBACK_HEIGHT;
    const rawStart = Math.floor(scrollTop / rowHeight);
    const visibleCount = Math.ceil(effectiveHeight / rowHeight);
    const start = Math.max(0, rawStart - OVERSCAN_ROWS);
    const end = Math.min(
      threads.length,
      rawStart + visibleCount + OVERSCAN_ROWS
    );
    return { startIndex: start, endIndex: end };
  }, [rowHeight, scrollTop, shouldVirtualize, threads.length, viewportHeight]);

  const visibleThreads = useMemo(
    () => threads.slice(startIndex, endIndex),
    [endIndex, startIndex, threads]
  );

  function renderThreadRow(thread: MailThreadSummary) {
    const isActive = selectedThreadId === thread.id;
    const isChecked = selectedThreadIds.includes(thread.id);
    const isUnread = !thread.is_read;
    const senderLabel = getPrimarySenderLabel(thread);

    return (
      <div
        data-thread-id={thread.id}
        className={`border-hairline transition-liquid border-b border-l-2 motion-reduce:transition-none ${
          density === "compact" ? "px-3.5 py-2" : "px-4 py-3"
        } ${
          isActive
            ? "border-l-accent bg-raised/60"
            : isChecked
              ? "border-l-accent/50 bg-accent-soft/25"
              : "bg-card hover:bg-paper border-l-transparent"
        }`}
      >
        <div className="flex items-start gap-2.5">
          <div className="flex w-5 shrink-0 items-center justify-center pt-0.5">
            <input
              type="checkbox"
              checked={isChecked}
              onChange={() => onToggleCheck(thread.id)}
              aria-label={`Select conversation ${thread.subject || senderLabel}`}
              className="accent-accent border-hairline-strong h-4 w-4 cursor-pointer rounded"
            />
          </div>

          <div className="min-w-0 flex-1">
            <button
              type="button"
              onClick={() => onSelectThread(thread)}
              aria-pressed={isActive}
              className="focus-visible:ring-accent block w-full rounded-md text-left focus-visible:ring-2 focus-visible:outline-none"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="flex h-4 w-2 shrink-0 items-center justify-center">
                    {isUnread ? (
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
                      isUnread
                        ? "text-ink font-semibold"
                        : "text-ink-secondary font-medium"
                    }`}
                  >
                    {senderLabel}
                  </span>
                  {thread.message_count > 1 ? (
                    <span className="text-ink-muted shrink-0 font-mono text-[11px] tabular-nums">
                      ({thread.message_count})
                    </span>
                  ) : null}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {thread.has_attachments ? (
                    <Paperclip
                      className="text-ink-muted h-3 w-3"
                      strokeWidth={2}
                      aria-label="Has attachments"
                    />
                  ) : null}
                  <time
                    dateTime={thread.last_message_at}
                    className="text-ink-muted font-mono text-xs tabular-nums"
                  >
                    {formatThreadTime(thread.last_message_at, timezone)}
                  </time>
                </div>
              </div>

              <p
                className={`mt-0.5 truncate pl-4 text-sm ${
                  isUnread
                    ? "text-ink font-semibold"
                    : "text-ink-secondary font-medium"
                }`}
              >
                {thread.subject || "(No subject)"}
              </p>

              <p className="text-ink-muted mt-0.5 line-clamp-1 pl-4 text-xs leading-relaxed">
                {thread.snippet}
              </p>
            </button>

            <div className="mt-1.5 flex items-center justify-between gap-2 pl-4">
              <div className="flex min-w-0 items-center gap-1.5">
                {thread.classification ? (
                  <CategoryBadge
                    category={thread.classification.category}
                    subcategory={thread.classification.subcategory}
                    source={thread.classification.source}
                    size="sm"
                  />
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {onToggleStar ? (
                  <button
                    type="button"
                    onClick={() => onToggleStar(thread)}
                    aria-label={
                      thread.is_starred
                        ? `Unstar ${thread.subject || "thread"}`
                        : `Star ${thread.subject || "thread"}`
                    }
                    aria-pressed={thread.is_starred}
                    className="text-ink-muted hover:bg-raised hover:text-ink focus-visible:ring-accent inline-flex h-6 w-6 items-center justify-center rounded focus-visible:ring-2 focus-visible:outline-none"
                  >
                    <Star
                      className={`h-3.5 w-3.5 ${
                        thread.is_starred ? "fill-amber-500 text-amber-600" : ""
                      }`}
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                  </button>
                ) : null}

                <Link
                  href={`/inbox/${thread.id}`}
                  aria-label={`Open ${thread.subject || "conversation"} in full view`}
                  title="Open full view"
                  className="text-ink-muted hover:bg-raised hover:text-ink focus-visible:ring-accent transition-liquid inline-flex h-6 w-6 items-center justify-center rounded focus-visible:ring-2 focus-visible:outline-none"
                >
                  <ExternalLink
                    className="h-3.5 w-3.5"
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                </Link>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div aria-live="polite" className="sr-only">
        {announcement}
      </div>

      {threads.length > 0 ? (
        <div className="border-hairline bg-paper/70 flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-2 border-b px-3.5 py-1.5">
          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={() =>
                allSelected ? onClearSelection() : onSelectAll()
              }
              aria-label={
                allSelected
                  ? "Deselect all conversations"
                  : "Select all conversations"
              }
              className="accent-accent border-hairline-strong h-4 w-4 cursor-pointer rounded"
            />
            <span className="text-ink-secondary font-mono text-xs tabular-nums">
              {hasSelection
                ? `${selectedThreadIds.length} selected`
                : `${threads.length} shown`}
            </span>
          </div>

          {hasSelection ? (
            <div
              role="toolbar"
              aria-label="Bulk thread actions"
              className="flex flex-wrap items-center gap-1"
            >
              <button
                type="button"
                onClick={() => void runBatch("archive", "Archive")}
                disabled={batchBusy !== null}
                aria-label="Archive selected"
                title="Archive selected"
                className="border-hairline bg-card text-ink-secondary hover:bg-raised hover:text-ink transition-liquid inline-flex h-7 items-center gap-1 rounded border px-2 text-xs font-medium disabled:opacity-50"
              >
                <Archive
                  className="h-3.5 w-3.5"
                  strokeWidth={2}
                  aria-hidden="true"
                />
                <span className="hidden sm:inline">Archive</span>
              </button>

              <button
                type="button"
                onClick={() => void runBatch("mark_read", "Mark read")}
                disabled={batchBusy !== null}
                aria-label="Mark selected as read"
                title="Mark read"
                className="border-hairline bg-card text-ink-secondary hover:bg-raised hover:text-ink transition-liquid inline-flex h-7 items-center gap-1 rounded border px-2 text-xs font-medium disabled:opacity-50"
              >
                <MailOpen
                  className="h-3.5 w-3.5"
                  strokeWidth={2}
                  aria-hidden="true"
                />
                <span className="hidden sm:inline">Read</span>
              </button>

              <button
                type="button"
                onClick={() => void runBatch("mark_unread", "Mark unread")}
                disabled={batchBusy !== null}
                aria-label="Mark selected as unread"
                title="Mark unread"
                className="border-hairline bg-card text-ink-secondary hover:bg-raised hover:text-ink transition-liquid inline-flex h-7 items-center gap-1 rounded border px-2 text-xs font-medium disabled:opacity-50"
              >
                <Mail
                  className="h-3.5 w-3.5"
                  strokeWidth={2}
                  aria-hidden="true"
                />
                <span className="hidden sm:inline">Unread</span>
              </button>

              <button
                type="button"
                onClick={() => void runBatch("star", "Star")}
                disabled={batchBusy !== null}
                aria-label="Star selected"
                title="Star"
                className="border-hairline bg-card text-ink-secondary hover:bg-raised hover:text-ink transition-liquid inline-flex h-7 items-center gap-1 rounded border px-2 text-xs font-medium disabled:opacity-50"
              >
                <Star
                  className="h-3.5 w-3.5"
                  strokeWidth={2}
                  aria-hidden="true"
                />
              </button>

              <button
                type="button"
                onClick={() => void runBatch("trash", "Trash")}
                disabled={batchBusy !== null}
                aria-label="Move selected to trash"
                title="Trash"
                className="border-hairline bg-card text-ink-secondary hover:border-negative/30 hover:bg-negative/5 hover:text-negative transition-liquid inline-flex h-7 items-center gap-1 rounded border px-2 text-xs font-medium disabled:opacity-50"
              >
                <Trash2
                  className="h-3.5 w-3.5"
                  strokeWidth={2}
                  aria-hidden="true"
                />
              </button>

              <button
                type="button"
                onClick={onClearSelection}
                className="text-ink-muted hover:text-ink px-1.5 text-xs font-medium"
              >
                Clear
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {isLoading && threads.length === 0 ? (
        <div
          role="status"
          className="animate-liquid-page flex flex-1 flex-col items-center justify-center gap-2.5 px-6 py-12 text-center"
        >
          <Loader2
            className="text-accent h-6 w-6 animate-spin motion-reduce:animate-none"
            strokeWidth={2}
            aria-hidden="true"
          />
          <p className="text-ink-secondary text-xs">Loading conversations...</p>
        </div>
      ) : threads.length === 0 ? (
        <div className="animate-liquid-page flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
          <Inbox
            className="text-ink-muted h-8 w-8"
            strokeWidth={2}
            aria-hidden="true"
          />
          <p className="text-ink mt-3 text-sm font-medium">{emptyTitle}</p>
          <p className="text-ink-muted mt-1 text-xs">{emptyDescription}</p>
        </div>
      ) : (
        <div
          ref={scrollRef}
          onScroll={(e) => {
            if (shouldVirtualize) {
              setScrollTop(e.currentTarget.scrollTop);
            }
          }}
          className="min-h-0 flex-1 overflow-y-auto"
        >
          {shouldVirtualize ? (
            <div
              style={{
                height: `${threads.length * rowHeight}px`,
                position: "relative",
              }}
            >
              <div
                style={{
                  transform: `translateY(${startIndex * rowHeight}px)`,
                  position: "absolute",
                  top: 0,
                  left: 0,
                  right: 0,
                }}
              >
                {visibleThreads.map((thread) => (
                  <div key={thread.id} style={{ minHeight: `${rowHeight}px` }}>
                    {renderThreadRow(thread)}
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <ul>
              {threads.map((thread) => (
                <li key={thread.id}>{renderThreadRow(thread)}</li>
              ))}
            </ul>
          )}

          {hasMore && onLoadMore ? (
            <div className="border-hairline border-t p-3 text-center">
              <button
                type="button"
                onClick={onLoadMore}
                disabled={loadingMore}
                className="border-hairline-strong bg-paper text-ink hover:bg-raised inline-flex items-center gap-1.5 rounded-lg border px-4 py-1.5 text-xs font-medium disabled:opacity-60"
              >
                {loadingMore ? (
                  <Loader2
                    className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                ) : null}
                <span>{loadingMore ? "Loading..." : "Load more"}</span>
              </button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
