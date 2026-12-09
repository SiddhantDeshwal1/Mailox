"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  KeyRound,
  Link2,
  Loader2,
  ShieldCheck,
  Unlink,
  X,
} from "lucide-react";
import {
  ApiError,
  DEFAULT_AUTH_CAPABILITIES,
  fetchAuthCapabilities,
  getIdentities,
  startOAuthLink,
  unlinkIdentity,
} from "@/lib/apiClient";
import type {
  AuthCapabilities,
  AuthIdentitiesResponse,
  OAuthProvider,
} from "@/lib/auth/types";

const OAUTH_PROVIDERS: readonly { id: OAuthProvider; label: string }[] = [
  { id: "google", label: "Google" },
  { id: "github", label: "GitHub" },
] as const;

export interface ConnectedAccountsPanelProps {
  onRedirect?: (url: string) => void;
  onIdentitiesChanged?: (data: AuthIdentitiesResponse) => void;
}

export function ConnectedAccountsPanel({
  onRedirect,
  onIdentitiesChanged,
}: ConnectedAccountsPanelProps) {
  const [identitiesData, setIdentitiesData] =
    useState<AuthIdentitiesResponse | null>(null);
  const [capabilities, setCapabilities] = useState<AuthCapabilities>(
    DEFAULT_AUTH_CAPABILITIES
  );
  const [isLoading, setIsLoading] = useState(true);
  const [busyProvider, setBusyProvider] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadState = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const [identitiesRes, capabilitiesRes] = await Promise.all([
        getIdentities(),
        fetchAuthCapabilities(),
      ]);
      setIdentitiesData(identitiesRes);
      setCapabilities(capabilitiesRes);
      onIdentitiesChanged?.(identitiesRes);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Unable to load connected accounts.");
      }
    } finally {
      setIsLoading(false);
    }
  }, [onIdentitiesChanged]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  async function handleConnect(provider: OAuthProvider) {
    if (busyProvider) {
      return;
    }

    setBusyProvider(provider);
    setError(null);
    setNotice(null);

    try {
      const { authorization_url } = await startOAuthLink(provider);
      if (onRedirect) {
        onRedirect(authorization_url);
      } else {
        window.location.assign(authorization_url);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError(`Unable to start ${provider} linking.`);
      }
      setBusyProvider(null);
    }
  }

  async function handleDisconnect(provider: string, label: string) {
    if (busyProvider) {
      return;
    }

    setBusyProvider(provider);
    setError(null);
    setNotice(null);

    try {
      await unlinkIdentity(provider);
      const refreshed = await getIdentities();
      setIdentitiesData(refreshed);
      onIdentitiesChanged?.(refreshed);
      setNotice(`${label} account disconnected.`);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === "LAST_SIGN_IN_METHOD") {
          setError(
            "Cannot disconnect your last remaining sign-in method. Add another sign-in method first."
          );
        } else {
          setError(err.message);
        }
      } else {
        setError(`Unable to disconnect ${label} account.`);
      }
    } finally {
      setBusyProvider(null);
    }
  }

  if (isLoading) {
    return (
      <div
        role="status"
        className="text-ink-secondary flex items-center gap-2 py-6 text-sm"
      >
        <Loader2
          className="text-accent h-4 w-4 animate-spin"
          strokeWidth={1.5}
          aria-hidden="true"
        />
        <span>Loading connected accounts...</span>
      </div>
    );
  }

  const connectedIdentities = (identitiesData?.identities ?? []).filter(
    (item) => item.connected !== false
  );
  const totalSignInMethods =
    identitiesData?.sign_in_methods_count ??
    (identitiesData?.has_password ? 1 : 0) + connectedIdentities.length;
  const isLastSignInMethod = totalSignInMethods <= 1;

  function isProviderEnabled(provider: OAuthProvider): boolean {
    if (provider === "google") {
      return capabilities.google_oauth_enabled;
    }
    return capabilities.github_oauth_enabled;
  }

  return (
    <div className="space-y-4">
      {error ? (
        <div
          role="alert"
          className="border-negative/25 bg-negative/5 text-negative flex items-start gap-3 rounded-lg border px-4 py-3 text-sm"
        >
          <AlertCircle
            className="text-negative mt-0.5 h-4 w-4 shrink-0"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span>{error}</span>
        </div>
      ) : null}

      {notice ? (
        <div
          role="status"
          className="border-positive/25 bg-positive/5 text-positive flex items-start gap-3 rounded-lg border px-4 py-3 text-sm"
        >
          <CheckCircle2
            className="text-positive mt-0.5 h-4 w-4 shrink-0"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span>{notice}</span>
        </div>
      ) : null}

      <div className="border-hairline bg-paper divide-hairline divide-y rounded-lg border">
        <div className="flex items-center justify-between gap-4 px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <KeyRound
              className="text-ink-muted h-4 w-4 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="text-ink text-sm font-medium">
                Email &amp; password
              </p>
              <p className="text-ink-muted text-xs">
                Primary credential authentication
              </p>
            </div>
          </div>
          <span
            className={`shrink-0 font-mono text-xs font-medium ${
              identitiesData?.has_password ? "text-positive" : "text-ink-muted"
            }`}
          >
            {identitiesData?.has_password ? "Configured" : "Not set"}
          </span>
        </div>

        {OAUTH_PROVIDERS.map(({ id, label }) => {
          const identity = connectedIdentities.find(
            (item) => item.provider.toLowerCase() === id
          );
          const isConnected = Boolean(identity);
          const providerEnabled = isProviderEnabled(id);
          const isBusy = busyProvider === id;
          const disableDisconnect = isBusy || isLastSignInMethod;

          return (
            <div
              key={id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <p className="text-ink text-sm font-medium">{label}</p>
                  {isConnected ? (
                    <span className="text-positive inline-flex items-center gap-1 text-xs font-medium">
                      <span
                        className="bg-positive h-1.5 w-1.5 rounded-full"
                        aria-hidden="true"
                      />
                      <span>Connected</span>
                    </span>
                  ) : (
                    <span className="text-ink-muted text-xs">
                      Not connected
                    </span>
                  )}
                </div>

                {isConnected && identity?.email ? (
                  <p className="text-ink-secondary mt-0.5 truncate font-mono text-xs">
                    {identity.email}
                  </p>
                ) : null}

                {isConnected && isLastSignInMethod ? (
                  <p className="text-ink-muted mt-1 text-xs">
                    Last sign-in method — add a password or another provider
                    before disconnecting
                  </p>
                ) : null}
              </div>

              <div className="shrink-0">
                {isConnected ? (
                  <button
                    type="button"
                    onClick={() => handleDisconnect(id, label)}
                    disabled={disableDisconnect}
                    aria-disabled={disableDisconnect}
                    aria-label={`Disconnect ${label}`}
                    title={
                      isLastSignInMethod
                        ? "Cannot disconnect your last sign-in method"
                        : `Disconnect ${label}`
                    }
                    className="border-hairline-strong bg-card text-ink-secondary hover:border-negative/40 hover:bg-negative/5 hover:text-negative focus-visible:ring-accent inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-xs font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isBusy ? (
                      <Loader2
                        className="h-3.5 w-3.5 animate-spin"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                    ) : (
                      <Unlink
                        className="h-3.5 w-3.5"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                    )}
                    <span>Disconnect</span>
                  </button>
                ) : providerEnabled ? (
                  <button
                    type="button"
                    onClick={() => handleConnect(id)}
                    disabled={Boolean(busyProvider)}
                    aria-label={`Connect ${label}`}
                    className="border-hairline-strong bg-card text-ink hover:bg-raised focus-visible:ring-accent inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-xs font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {isBusy ? (
                      <Loader2
                        className="h-3.5 w-3.5 animate-spin"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                    ) : (
                      <Link2
                        className="h-3.5 w-3.5"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                    )}
                    <span>Connect {label}</span>
                  </button>
                ) : (
                  <span className="border-hairline bg-card text-ink-muted inline-flex h-8 items-center rounded-md border px-3 text-xs">
                    Unavailable
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export interface ConnectedAccountsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onRedirect?: (url: string) => void;
  onIdentitiesChanged?: (data: AuthIdentitiesResponse) => void;
}

export function ConnectedAccountsModal({
  isOpen,
  onClose,
  onRedirect,
  onIdentitiesChanged,
}: ConnectedAccountsModalProps) {
  useEffect(() => {
    if (!isOpen) {
      return;
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onClose();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="connected-accounts-modal-title"
    >
      <div
        className="bg-ink/30 fixed inset-0 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />

      <div className="border-hairline bg-card relative z-10 w-full max-w-lg rounded-xl border p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <ShieldCheck
                className="text-accent h-4 w-4 shrink-0"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <h2
                id="connected-accounts-modal-title"
                className="text-ink font-serif text-xl font-normal tracking-[-0.015em]"
              >
                Connected Sign-In Accounts
              </h2>
            </div>
            <p className="text-ink-secondary text-xs">
              Link or disconnect OAuth providers for your Mailox account
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close connected accounts dialog"
            className="text-ink-secondary hover:bg-raised hover:text-ink focus-visible:ring-accent inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
          >
            <X className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>

        <div className="mt-5">
          <ConnectedAccountsPanel
            onRedirect={onRedirect}
            onIdentitiesChanged={onIdentitiesChanged}
          />
        </div>
      </div>
    </div>
  );
}
