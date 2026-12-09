"use client";

import { useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Bell,
  CheckCircle2,
  Link2,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { PreviewBadge } from "@/components/PreviewBadge";
import { ConnectedAccountsModal } from "@/features/auth/ConnectedAccountsModal";
import { LogoutButton } from "@/features/auth/LogoutButton";
import { AuthGuard } from "@/providers/AuthGuard";
import { useAuthStore } from "@/stores/authStore";

export interface SettingsClientProps {
  connectedProvider?: string;
}

function formatProviderName(provider: string): string {
  const normalized = provider.trim().toLowerCase();
  if (normalized === "google") {
    return "Google";
  }
  if (normalized === "github") {
    return "GitHub";
  }
  return provider.trim();
}

function AuthenticatedSettings({ connectedProvider }: SettingsClientProps) {
  const user = useAuthStore((state) => state.user);
  const workspace = useAuthStore((state) => state.workspace);
  const [connectedModalOpen, setConnectedModalOpen] = useState(false);

  if (!user) {
    return null;
  }

  return (
    <div className="bg-paper text-ink flex min-h-screen flex-col">
      <header className="border-hairline bg-card h-14 border-b">
        <div className="mx-auto flex h-full w-full max-w-4xl items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-center gap-4">
            <Link
              href="/inbox"
              className="border-hairline bg-paper text-ink-secondary hover:border-hairline-strong hover:bg-raised hover:text-ink focus-visible:ring-accent inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
            >
              <ArrowLeft
                className="h-4 w-4"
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

          <LogoutButton />
        </div>
      </header>

      <main className="mx-auto w-full max-w-4xl flex-1 space-y-6 px-4 py-8 sm:px-6">
        <div className="space-y-1">
          <h1 className="text-ink font-serif text-3xl font-normal tracking-[-0.02em]">
            Account &amp; Preferences
          </h1>
          <p className="text-ink-secondary text-sm">
            Manage your active session, linked sign-in providers, and preview
            triage preferences
          </p>
        </div>

        {connectedProvider ? (
          <div
            role="status"
            className="border-positive/25 bg-positive/5 text-positive flex items-center gap-3 rounded-xl border px-4 py-3 text-sm"
          >
            <CheckCircle2
              className="h-4 w-4 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span>
              {formatProviderName(connectedProvider)} account connected to your
              Mailox profile.
            </span>
          </div>
        ) : null}

        <section
          aria-labelledby="account-heading"
          className="border-hairline bg-card rounded-xl border p-6"
        >
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-center gap-2">
                <ShieldCheck
                  className="text-accent h-4 w-4 shrink-0"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <h2
                  id="account-heading"
                  className="text-ink text-base font-medium"
                >
                  Workspace Account
                </h2>
              </div>
              <p className="text-ink-secondary text-sm">
                Your browser holds an in-memory access token paired with a
                rotated HttpOnly refresh cookie
              </p>
            </div>

            <span className="text-positive inline-flex shrink-0 items-center gap-1.5 text-xs font-medium">
              <span
                className="bg-positive h-1.5 w-1.5 rounded-full"
                aria-hidden="true"
              />
              <span>Active session</span>
            </span>
          </div>

          <dl className="border-hairline bg-paper mt-5 grid gap-4 rounded-lg border p-4 sm:grid-cols-3">
            <div className="min-w-0">
              <dt className="text-ink-muted text-xs">Email</dt>
              <dd className="text-ink mt-1 font-mono text-sm break-all">
                {user.email}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-ink-muted text-xs">Workspace</dt>
              <dd className="text-ink mt-1 font-mono text-sm">
                {workspace?.name || "Personal workspace"}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-ink-muted text-xs">Session Status</dt>
              <dd className="text-positive mt-1 text-sm font-medium">
                Authenticated{user.role ? ` (${user.role})` : ""}
              </dd>
            </div>
          </dl>
        </section>

        <div className="grid gap-4">
          <section
            aria-labelledby="connected-accounts-heading"
            className="border-hairline bg-card rounded-xl border p-6"
          >
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center gap-2">
                  <Link2
                    className="text-accent h-4 w-4 shrink-0"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <h2
                    id="connected-accounts-heading"
                    className="text-ink text-base font-medium"
                  >
                    Connected Sign-In Accounts
                  </h2>
                </div>
                <p className="text-ink-secondary text-sm">
                  Link or disconnect Google and GitHub OAuth providers without
                  locking out your account
                </p>
              </div>

              <button
                type="button"
                onClick={() => setConnectedModalOpen(true)}
                className="border-hairline-strong bg-paper text-ink hover:bg-raised focus-visible:ring-accent inline-flex h-9 shrink-0 items-center gap-2 rounded-lg border px-4 text-sm font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
              >
                <Link2
                  className="h-4 w-4"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span>Manage connected accounts</span>
              </button>
            </div>
          </section>

          <section
            aria-labelledby="ai-threshold-heading"
            className="border-hairline bg-card rounded-xl border p-6"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center gap-2">
                  <SlidersHorizontal
                    className="text-ink-muted h-4 w-4 shrink-0"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <h2
                    id="ai-threshold-heading"
                    className="text-ink text-base font-medium"
                  >
                    Mailox AI Auto-Classification Threshold
                  </h2>
                </div>
                <p className="text-ink-secondary text-sm">
                  Configure the minimum confidence required before Mailox AI
                  automatically assigns parent and subcategory labels
                </p>
              </div>
              <PreviewBadge label="Preview" className="shrink-0" />
            </div>

            <div className="border-hairline bg-paper mt-4 flex items-center justify-between gap-4 rounded-lg border px-4 py-3">
              <div className="min-w-0 flex-1">
                <label
                  htmlFor="ai-threshold-preview"
                  className="text-ink-secondary block text-xs font-medium tabular-nums"
                >
                  Confidence threshold (85% default)
                </label>
                <input
                  id="ai-threshold-preview"
                  type="range"
                  min={50}
                  max={99}
                  defaultValue={85}
                  disabled
                  className="accent-accent mt-2 w-full cursor-not-allowed opacity-60"
                />
              </div>
              <span className="text-ink-secondary shrink-0 font-mono text-sm font-medium tabular-nums">
                85%
              </span>
            </div>
          </section>

          <section
            aria-labelledby="digest-heading"
            className="border-hairline bg-card rounded-xl border p-6"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center gap-2">
                  <Bell
                    className="text-ink-muted h-4 w-4 shrink-0"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <h2
                    id="digest-heading"
                    className="text-ink text-base font-medium"
                  >
                    Notification Digest
                  </h2>
                </div>
                <p className="text-ink-secondary text-sm">
                  Receive a morning summary of high-priority Work, Finance, and
                  Security messages while batching Promotions
                </p>
              </div>
              <PreviewBadge label="Preview" className="shrink-0" />
            </div>

            <div className="border-hairline bg-paper mt-4 flex items-center justify-between gap-4 rounded-lg border px-4 py-3">
              <span className="text-ink-secondary text-xs font-medium tabular-nums">
                Daily 08:00 AM summary digest
              </span>
              <button
                type="button"
                role="switch"
                aria-checked="false"
                disabled
                aria-disabled="true"
                className="border-hairline bg-card text-ink-muted shrink-0 cursor-not-allowed rounded-md border px-3 py-1 font-mono text-xs"
              >
                Disabled
              </button>
            </div>
          </section>
        </div>
      </main>

      <ConnectedAccountsModal
        isOpen={connectedModalOpen}
        onClose={() => setConnectedModalOpen(false)}
      />
    </div>
  );
}

export function SettingsClient({ connectedProvider }: SettingsClientProps) {
  return (
    <AuthGuard mode="protected">
      <AuthenticatedSettings connectedProvider={connectedProvider} />
    </AuthGuard>
  );
}
