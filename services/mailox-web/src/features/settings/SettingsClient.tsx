"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Link2,
  Loader2,
  Mail,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { MailboxAccountsManager } from "@/features/accounts/MailboxAccountsManager";
import { ConnectedAccountsModal } from "@/features/auth/ConnectedAccountsModal";
import { LogoutButton } from "@/features/auth/LogoutButton";
import { WorkspaceShell } from "@/features/inbox/WorkspaceSidebar";
import {
  ApiError,
  getMailPreferences,
  listMailAccounts,
  updateMailAccount,
  updateMailPreferences,
} from "@/lib/apiClient";
import type { MailAccount, MailPreferences } from "@/lib/mail/types";
import { AuthGuard } from "@/providers/AuthGuard";
import { useAuthStore } from "@/stores/authStore";
import { DEFAULT_MAIL_PREFERENCES, useMailStore } from "@/stores/mailStore";

export interface SettingsClientProps {
  connectedProvider?: string;
}

type SettingsTab = "profile" | "preferences" | "privacy" | "mailboxes";

const COMMON_TIMEZONES = [
  "UTC",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Zurich",
  "Asia/Tokyo",
  "Asia/Singapore",
  "Asia/Kolkata",
  "Australia/Sydney",
];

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
  const setStorePreferences = useMailStore((state) => state.setPreferences);
  const setStoreAccounts = useMailStore((state) => state.setAccounts);

  const [activeTab, setActiveTab] = useState<SettingsTab>("profile");
  const [connectedModalOpen, setConnectedModalOpen] = useState(false);

  const [prefs, setPrefs] = useState<MailPreferences>(DEFAULT_MAIL_PREFERENCES);
  const [prefsLoading, setPrefsLoading] = useState(true);
  const [prefsSaving, setPrefsSaving] = useState(false);
  const [prefsError, setPrefsError] = useState<string | null>(null);
  const [prefsSavedNotice, setPrefsSavedNotice] = useState<string | null>(null);

  const [mailAccounts, setMailAccounts] = useState<MailAccount[]>([]);
  const [signaturesByAccount, setSignaturesByAccount] = useState<
    Record<string, string>
  >({});
  const [savingSignatureId, setSavingSignatureId] = useState<string | null>(
    null
  );

  useEffect(() => {
    let cancelled = false;
    setPrefsLoading(true);

    void Promise.allSettled([getMailPreferences(), listMailAccounts()]).then(
      ([prefsRes, accountsRes]) => {
        if (cancelled) {
          return;
        }
        if (prefsRes.status === "fulfilled") {
          setPrefs(prefsRes.value);
          setStorePreferences(prefsRes.value);
        }
        if (accountsRes.status === "fulfilled") {
          setMailAccounts(accountsRes.value);
          setStoreAccounts(accountsRes.value);
          const sigMap: Record<string, string> = {};
          for (const acc of accountsRes.value) {
            sigMap[acc.id] = acc.signature ?? "";
          }
          setSignaturesByAccount(sigMap);
        }
        setPrefsLoading(false);
      }
    );

    return () => {
      cancelled = true;
    };
  }, [setStoreAccounts, setStorePreferences]);

  if (!user) {
    return null;
  }

  async function savePreferencesPatch(
    patch: Partial<MailPreferences>,
    noticeMessage: string
  ) {
    setPrefsSaving(true);
    setPrefsError(null);
    setPrefsSavedNotice(null);

    try {
      const updated = await updateMailPreferences(patch);
      const merged = { ...prefs, ...patch, ...updated };
      setPrefs(merged);
      setStorePreferences(merged);
      setPrefsSavedNotice(noticeMessage);
    } catch (err) {
      setPrefsError(
        err instanceof ApiError
          ? err.message
          : "Unable to save preferences. Please try again."
      );
    } finally {
      setPrefsSaving(false);
    }
  }

  async function handleSaveAccountSignature(accountId: string) {
    setSavingSignatureId(accountId);
    setPrefsError(null);
    setPrefsSavedNotice(null);
    try {
      const updated = await updateMailAccount(accountId, {
        signature: signaturesByAccount[accountId] ?? "",
      });
      setMailAccounts((prev) =>
        prev.map((acc) => (acc.id === accountId ? updated : acc))
      );
      setPrefsSavedNotice("Mailbox signature saved.");
    } catch (err) {
      setPrefsError(
        err instanceof ApiError
          ? err.message
          : "Unable to save mailbox signature."
      );
    } finally {
      setSavingSignatureId(null);
    }
  }

  const timezoneOptions = COMMON_TIMEZONES.includes(prefs.timezone)
    ? COMMON_TIMEZONES
    : [prefs.timezone, ...COMMON_TIMEZONES];

  const tabs: { id: SettingsTab; label: string }[] = [
    { id: "profile", label: "Profile & Security" },
    { id: "preferences", label: "Inbox & Signatures" },
    { id: "privacy", label: "Privacy & AI" },
    { id: "mailboxes", label: "Gmail Mailboxes" },
  ];

  return (
    <WorkspaceShell activeSection="mail">
      <div className="bg-paper text-ink flex h-full min-h-0 flex-col overflow-y-auto">
        <header className="border-hairline bg-card h-14 shrink-0 border-b">
          <div className="mx-auto flex h-full w-full max-w-4xl items-center justify-between gap-4 px-4 sm:px-6">
            <div className="flex items-center gap-4">
              <Link
                href="/inbox"
                className="border-hairline bg-paper text-ink-secondary hover:border-hairline-strong hover:bg-raised hover:text-ink focus-visible:ring-accent transition-liquid inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium focus-visible:ring-2 focus-visible:outline-none"
              >
                <ArrowLeft
                  className="h-4 w-4"
                  strokeWidth={2}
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

        <main className="animate-liquid-page mx-auto w-full max-w-4xl flex-1 space-y-6 px-4 py-8 sm:px-6">
          <div className="space-y-1">
            <h1 className="text-ink font-serif text-3xl font-normal tracking-[-0.02em]">
              Account &amp; Preferences
            </h1>
            <p className="text-ink-secondary text-sm">
              Manage your active session, Gmail mailboxes, reading density,
              signatures, and AI privacy controls
            </p>
          </div>

          {connectedProvider ? (
            <div
              role="status"
              className="border-positive/25 bg-positive/5 text-positive flex items-center gap-3 rounded-xl border px-4 py-3 text-sm"
            >
              <CheckCircle2
                className="h-4 w-4 shrink-0"
                strokeWidth={2}
                aria-hidden="true"
              />
              <span>
                {formatProviderName(connectedProvider)} account connected to
                your Mailox profile.
              </span>
            </div>
          ) : null}

          {prefsError ? (
            <div
              role="alert"
              className="border-negative/25 bg-negative/5 text-negative flex items-center gap-3 rounded-xl border px-4 py-3 text-sm"
            >
              <AlertCircle
                className="h-4 w-4 shrink-0"
                strokeWidth={2}
                aria-hidden="true"
              />
              <span>{prefsError}</span>
            </div>
          ) : null}

          {prefsSavedNotice ? (
            <div
              role="status"
              className="border-positive/25 bg-positive/5 text-positive flex items-center gap-3 rounded-xl border px-4 py-3 text-sm"
            >
              <CheckCircle2
                className="h-4 w-4 shrink-0"
                strokeWidth={2}
                aria-hidden="true"
              />
              <span>{prefsSavedNotice}</span>
            </div>
          ) : null}

          <div
            role="tablist"
            aria-label="Settings sections"
            className="border-hairline bg-card flex flex-wrap gap-1.5 rounded-xl border p-1.5"
          >
            {tabs.map((tab) => {
              const isSelected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => setActiveTab(tab.id)}
                  className={`focus-visible:ring-accent rounded-lg px-3.5 py-2 text-xs font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-none ${
                    isSelected
                      ? "bg-accent text-white"
                      : "text-ink-secondary hover:bg-raised hover:text-ink"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {activeTab === "profile" ? (
            <div
              role="tabpanel"
              aria-label="Profile & Security"
              className="space-y-4"
            >
              <section
                aria-labelledby="account-heading"
                className="border-hairline bg-card rounded-xl border p-6"
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2">
                      <ShieldCheck
                        className="text-accent h-4 w-4 shrink-0"
                        strokeWidth={2}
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

              <section
                aria-labelledby="connected-accounts-heading"
                className="border-hairline bg-card rounded-xl border p-6"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2">
                      <Link2
                        className="text-accent h-4 w-4 shrink-0"
                        strokeWidth={2}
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
                      Link or disconnect Google and GitHub OAuth providers
                      without locking out your account
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => setConnectedModalOpen(true)}
                    className="border-hairline-strong bg-paper text-ink hover:bg-raised focus-visible:ring-accent transition-liquid inline-flex h-9 shrink-0 items-center gap-2 rounded-lg border px-4 text-sm font-medium focus-visible:ring-2 focus-visible:outline-none"
                  >
                    <Link2
                      className="h-4 w-4"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                    <span>Manage connected accounts</span>
                  </button>
                </div>
              </section>

              <section
                aria-labelledby="mailboxes-shortcut-heading"
                className="border-hairline bg-card rounded-xl border p-6"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2">
                      <Mail
                        className="text-accent h-4 w-4 shrink-0"
                        strokeWidth={2}
                        aria-hidden="true"
                      />
                      <h2
                        id="mailboxes-shortcut-heading"
                        className="text-ink text-base font-medium"
                      >
                        Connected Gmail Mailboxes
                      </h2>
                    </div>
                    <p className="text-ink-secondary text-sm">
                      {mailAccounts.length > 0
                        ? `${mailAccounts.length} Gmail mailbox${
                            mailAccounts.length === 1 ? "" : "es"
                          } connected`
                        : "Connect Gmail mailboxes to read, triage, and send from Mailox"}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => setActiveTab("mailboxes")}
                    className="border-hairline-strong bg-paper text-ink hover:bg-raised inline-flex h-9 shrink-0 items-center gap-2 rounded-lg border px-4 text-sm font-medium"
                  >
                    <span>Manage Gmail mailboxes</span>
                  </button>
                </div>
              </section>
            </div>
          ) : null}

          {activeTab === "preferences" ? (
            <div
              role="tabpanel"
              aria-label="Inbox & Signatures"
              className="space-y-4"
            >
              <section
                aria-labelledby="display-preferences-heading"
                className="border-hairline bg-card space-y-5 rounded-xl border p-6"
              >
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-2">
                    <SlidersHorizontal
                      className="text-accent h-4 w-4 shrink-0"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                    <h2
                      id="display-preferences-heading"
                      className="text-ink text-base font-medium"
                    >
                      Reading Density, Timezone &amp; Undo Send
                    </h2>
                  </div>
                  {prefsLoading || prefsSaving ? (
                    <Loader2
                      className="text-accent h-4 w-4 animate-spin motion-reduce:animate-none"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                  ) : null}
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="pref-density"
                      className="text-ink text-xs font-medium"
                    >
                      Inbox Density
                    </label>
                    <select
                      id="pref-density"
                      value={prefs.density ?? "comfortable"}
                      onChange={(e) => {
                        const nextDensity = e.target.value as
                          "comfortable" | "compact";
                        setPrefs((p) => ({ ...p, density: nextDensity }));
                        void savePreferencesPatch(
                          { density: nextDensity },
                          "Inbox density updated."
                        );
                      }}
                      className="border-hairline bg-paper text-ink w-full rounded-lg border px-3 py-2 text-sm"
                    >
                      <option value="comfortable">Comfortable</option>
                      <option value="compact">Compact</option>
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="pref-timezone"
                      className="text-ink text-xs font-medium"
                    >
                      Timezone
                    </label>
                    <select
                      id="pref-timezone"
                      value={prefs.timezone}
                      onChange={(e) => {
                        const nextTz = e.target.value;
                        setPrefs((p) => ({ ...p, timezone: nextTz }));
                        void savePreferencesPatch(
                          { timezone: nextTz },
                          "Timezone preference updated."
                        );
                      }}
                      className="border-hairline bg-paper text-ink w-full rounded-lg border px-3 py-2 text-sm"
                    >
                      {timezoneOptions.map((tz) => (
                        <option key={tz} value={tz}>
                          {tz}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="pref-undo-send"
                      className="text-ink text-xs font-medium"
                    >
                      Undo Send Window
                    </label>
                    <select
                      id="pref-undo-send"
                      value={String(prefs.undo_send_seconds ?? 8)}
                      onChange={(e) => {
                        const seconds = Number.parseInt(e.target.value, 10);
                        setPrefs((p) => ({ ...p, undo_send_seconds: seconds }));
                        void savePreferencesPatch(
                          { undo_send_seconds: seconds },
                          "Undo Send delay updated."
                        );
                      }}
                      className="border-hairline bg-paper text-ink w-full rounded-lg border px-3 py-2 text-sm"
                    >
                      <option value="0">Disabled (send immediately)</option>
                      <option value="5">5 seconds</option>
                      <option value="8">8 seconds</option>
                      <option value="15">15 seconds</option>
                      <option value="30">30 seconds</option>
                    </select>
                  </div>
                </div>
              </section>

              <section
                aria-labelledby="signatures-heading"
                className="border-hairline bg-card space-y-5 rounded-xl border p-6"
              >
                <div>
                  <h2
                    id="signatures-heading"
                    className="text-ink text-base font-medium"
                  >
                    Email Signatures
                  </h2>
                  <p className="text-ink-secondary mt-1 text-sm">
                    Set a workspace default signature and optional per-mailbox
                    signatures for outgoing messages
                  </p>
                </div>

                <div className="space-y-2">
                  <label
                    htmlFor="default-signature"
                    className="text-ink text-xs font-medium"
                  >
                    Default Workspace Signature
                  </label>
                  <textarea
                    id="default-signature"
                    rows={3}
                    value={prefs.signature ?? ""}
                    onChange={(e) =>
                      setPrefs((p) => ({ ...p, signature: e.target.value }))
                    }
                    placeholder="Best regards,&#10;Your Name"
                    className="border-hairline bg-paper text-ink placeholder:text-ink-muted w-full rounded-lg border p-3 text-sm focus:outline-none"
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={prefsSaving}
                      onClick={() =>
                        void savePreferencesPatch(
                          { signature: prefs.signature ?? "" },
                          "Default signature saved."
                        )
                      }
                      className="bg-accent hover:bg-accent-hover rounded-lg px-4 py-2 text-xs font-medium text-white disabled:opacity-60"
                    >
                      Save default signature
                    </button>
                  </div>
                </div>

                {mailAccounts.length > 0 ? (
                  <div className="border-hairline space-y-4 border-t pt-4">
                    <h3 className="text-ink text-xs font-semibold tracking-wide uppercase">
                      Per-Account Signatures
                    </h3>
                    {mailAccounts.map((acc) => (
                      <div
                        key={acc.id}
                        className="border-hairline bg-paper space-y-2 rounded-lg border p-4"
                      >
                        <label
                          htmlFor={`signature-${acc.id}`}
                          className="text-ink block font-mono text-xs font-medium"
                        >
                          {acc.email}
                        </label>
                        <textarea
                          id={`signature-${acc.id}`}
                          rows={2}
                          value={signaturesByAccount[acc.id] ?? ""}
                          onChange={(e) =>
                            setSignaturesByAccount((prev) => ({
                              ...prev,
                              [acc.id]: e.target.value,
                            }))
                          }
                          placeholder={`Signature for ${acc.email}`}
                          className="border-hairline bg-card text-ink placeholder:text-ink-muted w-full rounded-lg border p-2.5 text-sm focus:outline-none"
                        />
                        <div className="flex justify-end">
                          <button
                            type="button"
                            disabled={savingSignatureId === acc.id}
                            onClick={() =>
                              void handleSaveAccountSignature(acc.id)
                            }
                            className="border-hairline-strong bg-card text-ink hover:bg-raised rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-60"
                          >
                            {savingSignatureId === acc.id
                              ? "Saving..."
                              : "Save signature"}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
              </section>
            </div>
          ) : null}

          {activeTab === "privacy" ? (
            <div
              role="tabpanel"
              aria-label="Privacy & AI"
              className="space-y-4"
            >
              <section
                aria-labelledby="privacy-controls-heading"
                className="border-hairline bg-card space-y-4 rounded-xl border p-6"
              >
                <div>
                  <h2
                    id="privacy-controls-heading"
                    className="text-ink text-base font-medium"
                  >
                    Message Privacy
                  </h2>
                  <p className="text-ink-secondary mt-1 text-sm">
                    Control how external tracking pixels and remote images are
                    handled when opening emails
                  </p>
                </div>

                <div className="border-hairline bg-paper flex items-center justify-between gap-4 rounded-lg border px-4 py-3.5">
                  <div className="space-y-0.5">
                    <p className="text-ink text-sm font-medium">
                      Block remote images by default
                    </p>
                    <p className="text-ink-muted text-xs">
                      Prevents senders from tracking opens via external image
                      URLs until you click Load remote images
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-label="Block remote images by default"
                    aria-checked={prefs.block_remote_images}
                    disabled={prefsSaving}
                    onClick={() => {
                      const nextVal = !prefs.block_remote_images;
                      setPrefs((p) => ({ ...p, block_remote_images: nextVal }));
                      void savePreferencesPatch(
                        { block_remote_images: nextVal },
                        nextVal
                          ? "Remote images blocked by default."
                          : "Remote images allowed by default."
                      );
                    }}
                    className={`focus-visible:ring-accent shrink-0 rounded-md border px-3 py-1.5 font-mono text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none ${
                      prefs.block_remote_images
                        ? "border-accent bg-accent text-white"
                        : "border-hairline-strong bg-card text-ink-secondary"
                    }`}
                  >
                    {prefs.block_remote_images ? "Enabled" : "Disabled"}
                  </button>
                </div>
              </section>

              <section
                aria-labelledby="ai-consent-heading"
                className="border-hairline bg-card space-y-4 rounded-xl border p-6"
              >
                <div className="flex items-start gap-3">
                  <Sparkles
                    className="text-accent mt-0.5 h-5 w-5 shrink-0"
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                  <div className="space-y-1">
                    <h2
                      id="ai-consent-heading"
                      className="text-ink text-base font-medium"
                    >
                      AI Assistance Consent
                    </h2>
                    <p className="text-ink-secondary text-sm leading-relaxed">
                      When enabled, Mailox sends the email thread or draft you
                      select to our AI service to generate summaries, reply
                      drafts, and tone rewrites. Your email content is never
                      sold or used to train public ML models. Read our{" "}
                      <Link
                        href="/privacy"
                        className="text-accent hover:text-accent-hover underline underline-offset-4"
                      >
                        Privacy Policy
                      </Link>{" "}
                      and{" "}
                      <Link
                        href="/terms"
                        className="text-accent hover:text-accent-hover underline underline-offset-4"
                      >
                        Terms of Service
                      </Link>{" "}
                      for details.
                    </p>
                  </div>
                </div>

                <div className="border-hairline bg-paper flex items-center justify-between gap-4 rounded-lg border px-4 py-3.5">
                  <div className="space-y-0.5">
                    <p className="text-ink text-sm font-medium">
                      AI Assistance Consent
                    </p>
                    <p className="text-ink-muted text-xs">
                      Explicit opt-in required before summarizing threads or
                      rewriting drafts with AI
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-label="AI Assistance Consent"
                    aria-checked={prefs.ai_consent_granted}
                    disabled={prefsSaving}
                    onClick={() => {
                      const nextVal = !prefs.ai_consent_granted;
                      setPrefs((p) => ({ ...p, ai_consent_granted: nextVal }));
                      void savePreferencesPatch(
                        { ai_consent_granted: nextVal },
                        nextVal
                          ? "AI Assistance consent granted."
                          : "AI Assistance consent revoked."
                      );
                    }}
                    className={`focus-visible:ring-accent shrink-0 rounded-md border px-3 py-1.5 font-mono text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none ${
                      prefs.ai_consent_granted
                        ? "border-accent bg-accent text-white"
                        : "border-hairline-strong bg-card text-ink-secondary"
                    }`}
                  >
                    {prefs.ai_consent_granted ? "Granted" : "Disabled"}
                  </button>
                </div>
              </section>
            </div>
          ) : null}

          {activeTab === "mailboxes" ? (
            <div role="tabpanel" aria-label="Gmail Mailboxes">
              <section className="border-hairline bg-card rounded-xl border p-6">
                <MailboxAccountsManager
                  accounts={mailAccounts}
                  onAccountsChanged={(next) => {
                    setMailAccounts(next);
                    setStoreAccounts(next);
                  }}
                />
              </section>
            </div>
          ) : null}
        </main>

        <ConnectedAccountsModal
          isOpen={connectedModalOpen}
          onClose={() => setConnectedModalOpen(false)}
        />
      </div>
    </WorkspaceShell>
  );
}

export function SettingsClient({ connectedProvider }: SettingsClientProps) {
  return (
    <AuthGuard mode="protected">
      <AuthenticatedSettings connectedProvider={connectedProvider} />
    </AuthGuard>
  );
}
