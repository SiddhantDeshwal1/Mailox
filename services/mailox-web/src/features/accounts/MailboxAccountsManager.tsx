"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Mail,
  Plus,
  RefreshCw,
  ShieldAlert,
  Star,
  Trash2,
} from "lucide-react";
import type { SyncProgressState } from "@/features/accounts/ConnectGmailCard";
import {
  ApiError,
  disconnectMailAccount,
  listMailAccounts,
  setDefaultMailAccount,
  startGmailConnect,
  triggerMailSync,
} from "@/lib/apiClient";
import type { MailAccount } from "@/lib/mail/types";

export interface MailboxAccountsManagerProps {
  accounts?: MailAccount[];
  syncProgressByAccount?: Record<string, SyncProgressState>;
  onAccountsChanged?: (accounts: MailAccount[]) => void;
  onRedirect?: (url: string) => void;
  compact?: boolean;
}

interface StatusPresentation {
  label: string;
  toneClass: string;
  dotClass: string;
  spinning?: boolean;
}

function getAccountStatusPresentation(
  account: MailAccount
): StatusPresentation {
  const rawStatus = String(
    account.needs_reauth
      ? "needs_reauth"
      : account.sync_status || account.status || "active"
  )
    .trim()
    .toLowerCase();

  if (rawStatus === "needs_reauth") {
    return {
      label: "Needs reconnect",
      toneClass: "border-amber-700/25 bg-amber-50 text-amber-900",
      dotClass: "bg-amber-600",
    };
  }
  if (rawStatus === "syncing") {
    return {
      label: "Syncing",
      toneClass: "border-accent/25 bg-accent-soft text-accent",
      dotClass: "bg-accent",
      spinning: true,
    };
  }
  if (rawStatus === "pending_initial_sync") {
    return {
      label: "Pending initial sync",
      toneClass: "border-hairline bg-paper text-ink-secondary",
      dotClass: "bg-accent",
    };
  }
  if (rawStatus === "error") {
    return {
      label: "Sync error",
      toneClass: "border-negative/25 bg-negative/5 text-negative",
      dotClass: "bg-negative",
    };
  }
  return {
    label: "Active",
    toneClass: "border-positive/25 bg-positive/5 text-positive",
    dotClass: "bg-positive",
  };
}

function formatLastSynced(iso?: string | null): string {
  if (!iso) {
    return "Not synced yet";
  }
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return iso;
  }
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(parsed);
  } catch {
    return parsed.toLocaleString();
  }
}

export function MailboxAccountsManager({
  accounts: controlledAccounts,
  syncProgressByAccount = {},
  onAccountsChanged,
  onRedirect,
  compact = false,
}: MailboxAccountsManagerProps) {
  const [internalAccounts, setInternalAccounts] = useState<MailAccount[]>(
    controlledAccounts ?? []
  );
  const [loading, setLoading] = useState(controlledAccounts === undefined);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [disconnectTarget, setDisconnectTarget] = useState<MailAccount | null>(
    null
  );

  const accounts = controlledAccounts ?? internalAccounts;

  const refreshAccounts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await listMailAccounts();
      setInternalAccounts(list);
      onAccountsChanged?.(list);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Unable to load Gmail mailboxes."
      );
    } finally {
      setLoading(false);
    }
  }, [onAccountsChanged]);

  useEffect(() => {
    if (controlledAccounts === undefined) {
      void refreshAccounts();
    }
  }, [controlledAccounts, refreshAccounts]);

  async function handleConnectOrReconnect(reconnectAccountId?: string) {
    const key = reconnectAccountId ? `reconnect:${reconnectAccountId}` : "add";
    setBusyAction(key);
    setError(null);
    setNotice(null);

    try {
      const { authorization_url } = await startGmailConnect(reconnectAccountId);
      if (onRedirect) {
        onRedirect(authorization_url);
      } else {
        window.location.assign(authorization_url);
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Unable to launch Gmail authorization."
      );
      setBusyAction(null);
    }
  }

  async function handleSetDefault(account: MailAccount) {
    if (account.is_default || busyAction) {
      return;
    }
    setBusyAction(`default:${account.id}`);
    setError(null);
    setNotice(null);
    try {
      await setDefaultMailAccount(account.id);
      const next = accounts.map((acc) => ({
        ...acc,
        is_default: acc.id === account.id,
        is_primary: acc.id === account.id,
      }));
      setInternalAccounts(next);
      onAccountsChanged?.(next);
      setNotice(`${account.email} is now your default sender.`);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Unable to update default sender."
      );
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSyncNow(account: MailAccount) {
    if (busyAction) {
      return;
    }
    setBusyAction(`sync:${account.id}`);
    setError(null);
    setNotice(null);
    try {
      await triggerMailSync(account.id);
      const next = accounts.map((acc) =>
        acc.id === account.id
          ? { ...acc, status: "syncing", sync_status: "syncing" }
          : acc
      );
      setInternalAccounts(next);
      onAccountsChanged?.(next);
      setNotice(`Sync started for ${account.email}.`);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Unable to trigger sync."
      );
    } finally {
      setBusyAction(null);
    }
  }

  async function handleConfirmDisconnect() {
    if (!disconnectTarget || busyAction) {
      return;
    }
    const target = disconnectTarget;
    setBusyAction(`disconnect:${target.id}`);
    setError(null);
    setNotice(null);
    try {
      await disconnectMailAccount(target.id);
      const next = accounts.filter((acc) => acc.id !== target.id);
      setInternalAccounts(next);
      onAccountsChanged?.(next);
      setDisconnectTarget(null);
      setNotice(
        `Disconnected ${target.email} and purged its cached Mailox messages.`
      );
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Unable to disconnect Gmail account."
      );
    } finally {
      setBusyAction(null);
    }
  }

  if (loading) {
    return (
      <div
        role="status"
        className="text-ink-secondary flex items-center gap-2 py-6 text-sm"
      >
        <Loader2
          className="text-accent h-4 w-4 animate-spin motion-reduce:animate-none"
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <span>Loading connected Gmail mailboxes...</span>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-ink text-sm font-medium">
            Connected Gmail Mailboxes
          </h3>
          <p className="text-ink-muted text-xs">
            Manage sync status, default sending address, and local cache purge
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handleConnectOrReconnect()}
          disabled={Boolean(busyAction)}
          className="bg-accent hover:bg-accent-hover focus-visible:ring-accent inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium text-white transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-none disabled:opacity-60 motion-reduce:transition-none"
        >
          {busyAction === "add" ? (
            <Loader2
              className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
          ) : (
            <Plus
              className="h-3.5 w-3.5"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          )}
          <span>Connect Gmail</span>
        </button>
      </div>

      {error ? (
        <div
          role="alert"
          className="border-negative/25 bg-negative/5 text-negative flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs"
        >
          <AlertCircle
            className="mt-0.5 h-4 w-4 shrink-0"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>{error}</span>
        </div>
      ) : null}

      {notice ? (
        <div
          role="status"
          className="border-positive/25 bg-positive/5 text-positive flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs"
        >
          <CheckCircle2
            className="mt-0.5 h-4 w-4 shrink-0"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>{notice}</span>
        </div>
      ) : null}

      {accounts.length === 0 ? (
        <div className="border-hairline bg-paper rounded-xl border p-5 text-center">
          <Mail
            className="text-ink-muted mx-auto h-7 w-7"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <p className="text-ink mt-2.5 text-sm font-medium">
            No Gmail accounts connected
          </p>
          <p className="text-ink-muted mt-1 text-xs">
            Connect one or more Gmail mailboxes to unify your inbox and send
            from multiple addresses.
          </p>
        </div>
      ) : (
        <ul className="border-hairline bg-paper divide-hairline divide-y rounded-xl border">
          {accounts.map((account) => {
            const status = getAccountStatusPresentation(account);
            const isDefault = Boolean(account.is_default || account.is_primary);
            const isNeedsReauth =
              Boolean(account.needs_reauth) ||
              account.status === "needs_reauth" ||
              account.sync_status === "needs_reauth";
            const progress = syncProgressByAccount[account.id];
            const progressPct =
              progress?.percent ??
              (progress?.total && progress.total > 0
                ? Math.round(((progress.processed ?? 0) / progress.total) * 100)
                : null);

            return (
              <li
                key={account.id}
                className={compact ? "space-y-2.5 p-3.5" : "space-y-3 p-4"}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-ink truncate text-sm font-medium">
                        {account.display_name || account.email}
                      </span>
                      {isDefault ? (
                        <span className="border-accent/25 bg-accent-soft text-accent inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium">
                          <Star
                            className="h-3 w-3 fill-current"
                            aria-hidden="true"
                          />
                          <span>Default sender</span>
                        </span>
                      ) : null}
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium ${status.toneClass}`}
                      >
                        {status.spinning ? (
                          <Loader2
                            className="h-3 w-3 animate-spin motion-reduce:animate-none"
                            aria-hidden="true"
                          />
                        ) : (
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${status.dotClass}`}
                            aria-hidden="true"
                          />
                        )}
                        <span>{status.label}</span>
                      </span>
                    </div>

                    <p className="text-ink-secondary truncate font-mono text-xs">
                      {account.email}
                    </p>
                    <p className="text-ink-muted text-[11px]">
                      Last synced: {formatLastSynced(account.last_synced_at)}
                    </p>
                    {account.error_message ? (
                      <p className="text-negative text-xs">
                        {account.error_message}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {isNeedsReauth ? (
                      <button
                        type="button"
                        onClick={() =>
                          void handleConnectOrReconnect(account.id)
                        }
                        disabled={Boolean(busyAction)}
                        className="focus-visible:ring-accent inline-flex h-8 items-center gap-1.5 rounded-md border border-amber-700/30 bg-amber-50 px-2.5 text-xs font-medium text-amber-900 transition-colors duration-150 hover:bg-amber-100 focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50"
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Reconnect</span>
                      </button>
                    ) : null}

                    {!isDefault ? (
                      <button
                        type="button"
                        onClick={() => void handleSetDefault(account)}
                        disabled={Boolean(busyAction)}
                        aria-label={`Set ${account.email} as default sender`}
                        className="border-hairline bg-card text-ink-secondary hover:bg-raised hover:text-ink focus-visible:ring-accent inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50"
                      >
                        {busyAction === `default:${account.id}` ? (
                          <Loader2
                            className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
                            aria-hidden="true"
                          />
                        ) : (
                          <Star className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>Set default</span>
                      </button>
                    ) : null}

                    <button
                      type="button"
                      onClick={() => void handleSyncNow(account)}
                      disabled={Boolean(busyAction)}
                      aria-label={`Sync now for ${account.email}`}
                      className="border-hairline bg-card text-ink-secondary hover:bg-raised hover:text-ink focus-visible:ring-accent inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${
                          busyAction === `sync:${account.id}`
                            ? "animate-spin motion-reduce:animate-none"
                            : ""
                        }`}
                        aria-hidden="true"
                      />
                      <span>Sync now</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setDisconnectTarget(account)}
                      disabled={Boolean(busyAction)}
                      aria-label={`Disconnect ${account.email}`}
                      className="border-hairline bg-card text-ink-secondary hover:border-negative/35 hover:bg-negative/5 hover:text-negative focus-visible:ring-accent inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Disconnect</span>
                    </button>
                  </div>
                </div>

                {progressPct !== null ? (
                  <div className="space-y-1 pt-1">
                    <div className="text-ink-muted flex items-center justify-between text-[11px]">
                      <span>{progress?.message || "Syncing mailbox..."}</span>
                      <span className="font-mono tabular-nums">
                        {progressPct}%
                      </span>
                    </div>
                    <div
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={progressPct}
                      className="bg-raised h-1.5 w-full overflow-hidden rounded-full"
                    >
                      <div
                        className="bg-accent h-full rounded-full transition-all duration-200 motion-reduce:transition-none"
                        style={{ width: `${progressPct}%` }}
                      />
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {disconnectTarget ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="disconnect-mailbox-title"
        >
          <div
            className="bg-ink/35 fixed inset-0 backdrop-blur-[1px]"
            onClick={() => setDisconnectTarget(null)}
            aria-hidden="true"
          />
          <div className="border-hairline bg-card relative z-10 w-full max-w-md rounded-xl border p-6 shadow-xl">
            <div className="flex items-start gap-3">
              <div className="bg-negative/10 text-negative flex h-9 w-9 shrink-0 items-center justify-center rounded-lg">
                <ShieldAlert
                  className="h-4 w-4"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </div>
              <div className="space-y-1.5">
                <h4
                  id="disconnect-mailbox-title"
                  className="text-ink font-serif text-lg font-normal"
                >
                  Disconnect &amp; purge mail cache?
                </h4>
                <p className="text-ink-secondary text-xs leading-relaxed">
                  Disconnecting{" "}
                  <span className="text-ink font-mono font-medium">
                    {disconnectTarget.email}
                  </span>{" "}
                  revokes Mailox&apos;s Gmail access token and permanently
                  purges all cached threads, messages, and drafts for this
                  mailbox from Mailox. Your messages inside Gmail remain
                  untouched.
                </p>
              </div>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDisconnectTarget(null)}
                disabled={Boolean(busyAction)}
                className="border-hairline bg-paper text-ink-secondary hover:bg-raised rounded-lg border px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDisconnect()}
                disabled={Boolean(busyAction)}
                className="bg-negative hover:bg-negative/90 inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium text-white disabled:opacity-60"
              >
                {busyAction === `disconnect:${disconnectTarget.id}` ? (
                  <Loader2
                    className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : null}
                <span>Disconnect &amp; purge mail cache</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
