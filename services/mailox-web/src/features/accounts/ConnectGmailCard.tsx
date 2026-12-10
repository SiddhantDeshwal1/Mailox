"use client";

import { useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Mail,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { ApiError, startGmailConnect } from "@/lib/apiClient";

export interface SyncProgressState {
  accountId?: string;
  phase?: string;
  processed?: number;
  total?: number;
  percent?: number;
  message?: string;
}

export interface ConnectGmailCardProps {
  mailboxConnectStatus?: string | null;
  syncProgress?: SyncProgressState | null;
  isSyncing?: boolean;
  onSkip?: () => void;
  onRedirect?: (url: string) => void;
  className?: string;
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function ConnectGmailCard({
  mailboxConnectStatus,
  syncProgress,
  isSyncing = false,
  onSkip,
  onRedirect,
  className = "",
}: ConnectGmailCardProps) {
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const normalizedStatus = mailboxConnectStatus?.trim().toLowerCase() ?? "";
  const isScopeMissing =
    normalizedStatus === "scope_missing" ||
    normalizedStatus === "denied" ||
    normalizedStatus === "access_denied";
  const isConnectError =
    normalizedStatus === "error" || normalizedStatus === "failed";
  const isConnectedNotice = normalizedStatus === "connected";

  const computedPercent =
    syncProgress?.percent !== undefined
      ? clampPercent(syncProgress.percent)
      : syncProgress?.total && syncProgress.total > 0
        ? clampPercent(
            ((syncProgress.processed ?? 0) / syncProgress.total) * 100
          )
        : isSyncing
          ? 25
          : 0;

  async function handleConnectClick() {
    if (connecting) {
      return;
    }

    setConnecting(true);
    setError(null);

    try {
      const { authorization_url } = await startGmailConnect();
      if (onRedirect) {
        onRedirect(authorization_url);
      } else {
        window.location.assign(authorization_url);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Unable to start Gmail authorization. Please try again.");
      }
      setConnecting(false);
    }
  }

  return (
    <section
      aria-labelledby="connect-gmail-heading"
      className={`border-hairline bg-card mx-auto w-full max-w-xl rounded-2xl border p-6 shadow-xs sm:p-8 ${className}`}
    >
      <div className="flex items-start gap-3.5">
        <div className="bg-accent-soft text-accent flex h-11 w-11 shrink-0 items-center justify-center rounded-xl">
          <Mail className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
        </div>
        <div className="min-w-0 space-y-1.5">
          <h1
            id="connect-gmail-heading"
            className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]"
          >
            Connect your Gmail mailbox
          </h1>
          <p className="text-ink-secondary text-sm leading-relaxed">
            Sync your inbox into Mailox for fast triage, hierarchical AI
            categorization, and calm keyboard-driven reading.
          </p>
        </div>
      </div>

      {isScopeMissing ? (
        <div
          role="alert"
          className="border-negative/25 bg-negative/5 text-negative mt-5 flex items-start gap-3 rounded-xl border px-4 py-3 text-sm"
        >
          <AlertCircle
            className="mt-0.5 h-4 w-4 shrink-0"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <div className="space-y-1">
            <p className="font-medium">
              You stayed signed into Mailox — Gmail permission was declined
            </p>
            <p className="text-negative/85 text-xs leading-relaxed">
              Mailox requires the{" "}
              <code className="font-mono">gmail.modify</code> permission to
              read, label, draft, and send mail. Connect anytime when you are
              ready, or continue exploring the preview inbox.
            </p>
          </div>
        </div>
      ) : null}

      {isConnectError ? (
        <div
          role="alert"
          className="border-negative/25 bg-negative/5 text-negative mt-5 flex items-start gap-3 rounded-xl border px-4 py-3 text-sm"
        >
          <AlertCircle
            className="mt-0.5 h-4 w-4 shrink-0"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>
            You stayed signed into Mailox, but Gmail authorization could not be
            completed. Please try again.
          </span>
        </div>
      ) : null}

      {isConnectedNotice ? (
        <div
          role="status"
          className="border-positive/25 bg-positive/5 text-positive mt-5 flex items-start gap-3 rounded-xl border px-4 py-3 text-sm"
        >
          <CheckCircle2
            className="mt-0.5 h-4 w-4 shrink-0"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>Gmail connected. Preparing your initial mailbox sync...</span>
        </div>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="border-negative/25 bg-negative/5 text-negative mt-5 flex items-start gap-3 rounded-xl border px-4 py-3 text-sm"
        >
          <AlertCircle
            className="mt-0.5 h-4 w-4 shrink-0"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>{error}</span>
        </div>
      ) : null}

      {isSyncing || syncProgress ? (
        <div
          aria-label="Initial mailbox sync progress"
          className="border-hairline bg-paper mt-5 space-y-2 rounded-xl border p-4"
        >
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-ink inline-flex items-center gap-2 font-medium">
              <Loader2
                className="text-accent h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>
                {syncProgress?.message ||
                  syncProgress?.phase ||
                  "Syncing recent threads from Gmail..."}
              </span>
            </span>
            <span className="text-ink-secondary font-mono tabular-nums">
              {syncProgress?.total
                ? `${syncProgress.processed ?? 0}/${syncProgress.total} (${computedPercent}%)`
                : `${computedPercent}%`}
            </span>
          </div>
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={computedPercent}
            aria-label="Gmail sync progress"
            className="bg-raised h-2 w-full overflow-hidden rounded-full"
          >
            <div
              className="bg-accent h-full rounded-full transition-all duration-200 motion-reduce:transition-none"
              style={{ width: `${computedPercent}%` }}
            />
          </div>
        </div>
      ) : null}

      <div className="border-hairline bg-paper mt-5 space-y-3 rounded-xl border p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck
              className="text-accent h-4 w-4 shrink-0"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span className="text-ink text-xs font-semibold">
              What Mailox requests
            </span>
          </div>
          <code className="border-hairline bg-card text-accent rounded border px-2 py-0.5 font-mono text-[11px]">
            gmail.modify
          </code>
        </div>

        <ul className="text-ink-secondary space-y-1.5 text-xs leading-relaxed">
          <li className="flex items-start gap-2">
            <span
              className="bg-accent mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full"
              aria-hidden="true"
            />
            <span>
              <strong className="text-ink font-medium">
                Read, organize, draft, and send
              </strong>{" "}
              — archive, star, snooze, label, and reply to conversations.
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span
              className="bg-accent mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full"
              aria-hidden="true"
            />
            <span>
              <strong className="text-ink font-medium">
                No permanent deletion permission
              </strong>{" "}
              — Mailox does not request full mailbox admin scope (
              <code className="font-mono text-[11px]">mail.google.com</code>)
              and only moves items to Trash when you ask.
            </span>
          </li>
          <li className="flex items-start gap-2">
            <Sparkles
              className="text-accent mt-0.5 h-3.5 w-3.5 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span>
              You can disconnect and purge Mailox&apos;s local mail cache at any
              time from Settings.
            </span>
          </li>
        </ul>
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => void handleConnectClick()}
          disabled={connecting}
          className="bg-accent hover:bg-accent-hover focus-visible:ring-accent inline-flex h-10 items-center justify-center gap-2 rounded-lg px-5 text-sm font-medium text-white transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60 motion-reduce:transition-none"
        >
          {connecting ? (
            <Loader2
              className="h-4 w-4 animate-spin motion-reduce:animate-none"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          ) : (
            <Mail className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          )}
          <span>{connecting ? "Connecting..." : "Connect Gmail"}</span>
        </button>

        {onSkip ? (
          <button
            type="button"
            onClick={onSkip}
            className="border-hairline-strong bg-paper text-ink-secondary hover:bg-raised hover:text-ink focus-visible:ring-accent inline-flex h-10 items-center justify-center rounded-lg border px-4 text-sm font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none motion-reduce:transition-none"
          >
            Continue in preview
          </button>
        ) : null}
      </div>
    </section>
  );
}
