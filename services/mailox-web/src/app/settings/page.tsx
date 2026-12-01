import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  ArrowLeft,
  Bell,
  CheckCircle2,
  MailCheck,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { PreviewBadge } from "@/components/PreviewBadge";
import { LogoutButton } from "@/features/auth/LogoutButton";
import { getCurrentSession } from "@/lib/auth";

export const metadata: Metadata = {
  title: "Settings | Mailox",
  description: "Workspace account status and preview preferences for Mailox.",
};

export default async function SettingsPage() {
  const session = await getCurrentSession();
  if (!session) {
    redirect("/login?next=/settings");
  }

  return (
    <div className="flex min-h-screen flex-col bg-stone-50 text-zinc-900">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-4">
            <Link
              href="/inbox"
              className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-3 py-1.5 text-sm font-medium text-zinc-700 transition-colors hover:border-stone-300 hover:bg-stone-100 hover:text-zinc-950 focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:outline-none"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span>Back to Inbox</span>
            </Link>
            <Link
              href="/inbox"
              className="hidden items-center rounded-md focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:outline-none sm:inline-flex"
            >
              <BrandLogo size="sm" />
            </Link>
          </div>

          <LogoutButton />
        </div>
      </header>

      <main className="mx-auto w-full max-w-4xl flex-1 space-y-6 px-4 py-8 sm:px-6">
        <div className="space-y-1">
          <p className="text-xs font-semibold tracking-widest text-teal-700 uppercase">
            Workspace
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-950">
            Account &amp; Preferences
          </h1>
          <p className="text-sm text-zinc-600">
            Manage your active session and inspect upcoming Mailox AI and
            mailbox integration settings.
          </p>
        </div>

        <section
          aria-labelledby="account-heading"
          className="rounded-2xl border border-stone-200 bg-white p-6 shadow-xs"
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <ShieldCheck
                  className="h-4 w-4 text-teal-700"
                  aria-hidden="true"
                />
                <h2
                  id="account-heading"
                  className="text-base font-semibold text-zinc-950"
                >
                  Signed-in Demo Account
                </h2>
              </div>
              <p className="text-sm text-zinc-600">
                Your browser holds an authenticated local session issued by the
                workspace auth adapter.
              </p>
            </div>

            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-800">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Active session</span>
            </span>
          </div>

          <dl className="mt-5 grid gap-4 rounded-xl border border-stone-200/80 bg-stone-50/70 p-4 sm:grid-cols-3">
            <div>
              <dt className="text-xs font-medium text-stone-500">Email</dt>
              <dd className="mt-1 font-mono text-sm text-zinc-900">
                {session.user.email}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-stone-500">
                Auth Adapter
              </dt>
              <dd className="mt-1 font-mono text-sm text-zinc-900">
                DemoAuthAdapter
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-stone-500">
                Session Status
              </dt>
              <dd className="mt-1 text-sm font-medium text-emerald-700">
                Authenticated ({session.user.role})
              </dd>
            </div>
          </dl>
        </section>

        <div className="grid gap-4">
          <section
            aria-labelledby="ai-threshold-heading"
            className="rounded-2xl border border-stone-200 bg-white p-6 shadow-xs"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="mt-0.5 rounded-lg border border-stone-200 bg-stone-50 p-2 text-zinc-600">
                  <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                </div>
                <div>
                  <h2
                    id="ai-threshold-heading"
                    className="text-base font-semibold text-zinc-950"
                  >
                    Mailox AI Auto-Classification Threshold
                  </h2>
                  <p className="mt-1 text-sm text-zinc-600">
                    Configure the minimum confidence required before Mailox AI
                    automatically assigns parent and subcategory labels.
                  </p>
                </div>
              </div>
              <PreviewBadge label="Preview" />
            </div>

            <div className="mt-4 flex items-center justify-between gap-4 rounded-xl border border-stone-200/80 bg-stone-50/70 px-4 py-3">
              <div className="flex-1">
                <label
                  htmlFor="ai-threshold-preview"
                  className="block text-xs font-medium text-zinc-700"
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
                  className="mt-2 w-full cursor-not-allowed accent-teal-700 opacity-60"
                />
              </div>
              <span className="font-mono text-sm font-semibold text-zinc-500 tabular-nums">
                85%
              </span>
            </div>
          </section>

          <section
            aria-labelledby="imap-oauth-heading"
            className="rounded-2xl border border-stone-200 bg-white p-6 shadow-xs"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="mt-0.5 rounded-lg border border-stone-200 bg-stone-50 p-2 text-zinc-600">
                  <MailCheck className="h-4 w-4" aria-hidden="true" />
                </div>
                <div>
                  <h2
                    id="imap-oauth-heading"
                    className="text-base font-semibold text-zinc-950"
                  >
                    IMAP / OAuth Mailbox Connections
                  </h2>
                  <p className="mt-1 text-sm text-zinc-600">
                    Link Gmail, Microsoft 365, or standard IMAP mailboxes once
                    the backend sync service is connected.
                  </p>
                </div>
              </div>
              <PreviewBadge label="Preview" />
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                disabled
                aria-disabled="true"
                className="cursor-not-allowed rounded-lg border border-stone-200 bg-stone-50 px-3.5 py-2 text-xs font-medium text-zinc-400"
              >
                Connect Google Workspace
              </button>
              <button
                type="button"
                disabled
                aria-disabled="true"
                className="cursor-not-allowed rounded-lg border border-stone-200 bg-stone-50 px-3.5 py-2 text-xs font-medium text-zinc-400"
              >
                Add Custom IMAP Account
              </button>
            </div>
          </section>

          <section
            aria-labelledby="digest-heading"
            className="rounded-2xl border border-stone-200 bg-white p-6 shadow-xs"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="mt-0.5 rounded-lg border border-stone-200 bg-stone-50 p-2 text-zinc-600">
                  <Bell className="h-4 w-4" aria-hidden="true" />
                </div>
                <div>
                  <h2
                    id="digest-heading"
                    className="text-base font-semibold text-zinc-950"
                  >
                    Notification Digest
                  </h2>
                  <p className="mt-1 text-sm text-zinc-600">
                    Receive a morning summary of high-priority Work, Finance,
                    and Security messages while batching Promotions.
                  </p>
                </div>
              </div>
              <PreviewBadge label="Preview" />
            </div>

            <div className="mt-4 flex items-center justify-between rounded-xl border border-stone-200/80 bg-stone-50/70 px-4 py-3">
              <span className="text-xs font-medium text-zinc-600">
                Daily 08:00 AM summary digest
              </span>
              <button
                type="button"
                role="switch"
                aria-checked="false"
                disabled
                aria-disabled="true"
                className="cursor-not-allowed rounded-full border border-stone-200 bg-white px-3 py-1 font-mono text-[11px] font-medium text-zinc-400"
              >
                Disabled (Preview)
              </button>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
