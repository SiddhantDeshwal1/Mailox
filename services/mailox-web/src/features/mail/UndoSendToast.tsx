"use client";

import { useEffect, useState } from "react";
import { Loader2, RotateCcw, Send, X } from "lucide-react";
import { ApiError, cancelScheduledMessage } from "@/lib/apiClient";
import type { EmailAddress } from "@/lib/mail/types";

export interface UndoSendJob {
  id: string;
  accountId: string;
  draftId?: string | null;
  threadId?: string | null;
  inReplyToMessageId?: string | null;
  to: EmailAddress[];
  cc?: EmailAddress[];
  bcc?: EmailAddress[];
  subject: string;
  bodyHtml?: string;
  bodyText?: string;
  undoSeconds: number;
  createdAtMs: number;
}

export interface UndoSendToastProps {
  job: UndoSendJob | null;
  onUndoSuccess: (job: UndoSendJob) => void;
  onExpired: (jobId: string) => void;
  onDismiss: (jobId: string) => void;
}

export function UndoSendToast({
  job,
  onUndoSuccess,
  onExpired,
  onDismiss,
}: UndoSendToastProps) {
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!job) {
      setRemainingSeconds(0);
      setCancelling(false);
      setError(null);
      return;
    }

    setCancelling(false);
    setError(null);

    const updateRemaining = () => {
      const elapsedMs = Date.now() - job.createdAtMs;
      const left = Math.max(
        0,
        Math.ceil((job.undoSeconds * 1000 - elapsedMs) / 1000)
      );
      setRemainingSeconds(left);
      if (left <= 0) {
        onExpired(job.id);
      }
    };

    updateRemaining();
    const timer = setInterval(updateRemaining, 250);
    return () => clearInterval(timer);
  }, [job, onExpired]);

  if (!job) {
    return null;
  }

  async function handleUndo() {
    if (!job || cancelling) {
      return;
    }
    setCancelling(true);
    setError(null);
    try {
      await cancelScheduledMessage(job.id);
      onUndoSuccess(job);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Message was already sent and cannot be undone."
      );
      setCancelling(false);
    }
  }

  const recipientPreview = job.to[0]?.email ?? "recipient";

  return (
    <div
      role="status"
      aria-live="polite"
      className="border-hairline bg-ink text-paper fixed bottom-4 left-4 z-50 w-[calc(100vw-2rem)] max-w-md rounded-xl border p-3.5 shadow-xl sm:bottom-6 sm:left-6"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <Send
            className="text-accent-soft h-4 w-4 shrink-0"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <div className="min-w-0">
            <p className="truncate text-xs font-medium">
              Sending to {recipientPreview} in{" "}
              <span className="font-mono tabular-nums">
                {remainingSeconds}s
              </span>
            </p>
            {job.subject ? (
              <p className="text-paper/70 truncate text-[11px]">
                {job.subject}
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleUndo()}
            disabled={cancelling}
            className="bg-accent hover:bg-accent-hover focus-visible:ring-accent-soft inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-white transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-none disabled:opacity-60 motion-reduce:transition-none"
          >
            {cancelling ? (
              <Loader2
                className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
            ) : (
              <RotateCcw
                className="h-3.5 w-3.5"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            )}
            <span>Undo</span>
          </button>

          <button
            type="button"
            onClick={() => onDismiss(job.id)}
            aria-label="Dismiss undo send notice"
            className="text-paper/70 hover:text-paper inline-flex h-8 w-8 items-center justify-center rounded-lg"
          >
            <X className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>
      </div>

      {error ? (
        <p className="mt-2 text-xs text-red-300" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
