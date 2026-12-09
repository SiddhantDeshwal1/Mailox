"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Briefcase,
  ExternalLink,
  GraduationCap,
  Inbox,
  Landmark,
  Link2,
  Menu,
  PenSquare,
  Plane,
  Search,
  Settings,
  ShieldAlert,
  ShieldBan,
  ShoppingBag,
  Tag,
  User,
  Users,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { CategoryBadge } from "@/components/CategoryBadge";
import { PreviewBadge } from "@/components/PreviewBadge";
import { ConnectedAccountsModal } from "@/features/auth/ConnectedAccountsModal";
import { LogoutButton } from "@/features/auth/LogoutButton";
import { EmailDetailView } from "@/features/inbox/EmailDetailView";
import type { AuthUser, AuthWorkspace } from "@/lib/auth";
import {
  MAIL_CATEGORIES,
  type MailCategory,
  type MockEmail,
} from "@/lib/mock-data/emails";

export interface InboxShellProps {
  user: AuthUser;
  workspace?: AuthWorkspace | null;
  emails: MockEmail[];
  initialCategory?: MailCategory;
  initialSelectedId?: string;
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

interface CategoryCounts {
  total: number;
  unread: number;
}

export function InboxShell({
  user,
  workspace,
  emails,
  initialCategory = "All",
  initialSelectedId,
}: InboxShellProps) {
  const router = useRouter();
  const [activeCategory, setActiveCategory] =
    useState<MailCategory>(initialCategory);
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    if (
      initialSelectedId &&
      emails.some((email) => email.id === initialSelectedId)
    ) {
      return initialSelectedId;
    }
    return emails[0]?.id ?? null;
  });
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [connectedAccountsOpen, setConnectedAccountsOpen] = useState(false);

  const countsByCategory = useMemo(() => {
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

  const filteredEmails = useMemo(() => {
    if (activeCategory === "All") {
      return emails;
    }
    return emails.filter((email) => email.category === activeCategory);
  }, [activeCategory, emails]);

  const selectedEmail = useMemo(() => {
    if (!selectedId) {
      return filteredEmails[0] ?? null;
    }
    return (
      filteredEmails.find((email) => email.id === selectedId) ??
      filteredEmails[0] ??
      null
    );
  }, [filteredEmails, selectedId]);

  function handleSelectCategory(category: MailCategory) {
    setActiveCategory(category);
    setMobileNavOpen(false);
    const nextList =
      category === "All"
        ? emails
        : emails.filter((email) => email.category === category);
    if (!nextList.some((email) => email.id === selectedId)) {
      setSelectedId(nextList[0]?.id ?? null);
    }
  }

  function handleSelectEmail(email: MockEmail) {
    setSelectedId(email.id);
    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(max-width: 1023px)").matches
    ) {
      router.push(`/inbox/${email.id}`);
    }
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
        </div>

        <nav
          aria-label={
            isMobileDrawer ? "Mobile category navigation" : "Inbox categories"
          }
          className="flex-1 overflow-y-auto px-3 pb-4"
        >
          <p className="text-ink-muted px-3 pt-4 pb-2 text-xs font-medium">
            Categories
          </p>
          <ul className="space-y-0.5">
            {MAIL_CATEGORIES.map((category) => {
              const Icon = CATEGORY_ICONS[category];
              const counts = countsByCategory.get(category) ?? {
                total: 0,
                unread: 0,
              };
              const isActive = activeCategory === category;

              return (
                <li key={category}>
                  <button
                    type="button"
                    onClick={() => handleSelectCategory(category)}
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
                      {counts.unread > 0 ? (
                        <span
                          className="text-accent font-medium"
                          title={`${counts.unread} unread`}
                        >
                          {counts.unread}
                        </span>
                      ) : null}
                      <span
                        className={
                          isActive ? "text-ink-secondary" : "text-ink-muted"
                        }
                        title={`${counts.total} total`}
                      >
                        {counts.total}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="border-hairline space-y-2 border-t p-3">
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

  const activeCounts = countsByCategory.get(activeCategory) ?? {
    total: 0,
    unread: 0,
  };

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
          </div>

          <div className="flex shrink-0 items-center gap-2 lg:hidden">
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
            const counts = countsByCategory.get(category) ?? {
              total: 0,
              unread: 0,
            };
            const isActive = activeCategory === category;

            return (
              <button
                key={category}
                type="button"
                onClick={() => handleSelectCategory(category)}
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
                  {counts.total}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          <section
            aria-label="Email list"
            className="border-hairline bg-card flex min-h-0 flex-col lg:w-[400px] lg:shrink-0 lg:border-r xl:w-[420px]"
          >
            <div className="border-hairline flex h-11 shrink-0 items-center justify-between border-b px-4">
              <div className="flex items-baseline gap-2">
                <h2 className="text-ink text-sm font-medium">
                  {activeCategory === "All" ? "All Mail" : activeCategory}
                </h2>
                <span className="text-ink-muted font-mono text-xs tabular-nums">
                  {activeCounts.total}{" "}
                  {activeCounts.total === 1 ? "message" : "messages"}
                </span>
              </div>
              {activeCounts.unread > 0 ? (
                <span className="text-accent font-mono text-xs font-medium tabular-nums">
                  {activeCounts.unread} unread
                </span>
              ) : null}
            </div>

            {filteredEmails.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
                <Inbox
                  className="text-ink-muted h-8 w-8"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <p className="text-ink mt-3 text-sm font-medium">
                  No messages in {activeCategory}
                </p>
                <p className="text-ink-muted mt-1 text-xs">
                  Select another category to view classified mail
                </p>
              </div>
            ) : (
              <ul className="divide-hairline divide-y overflow-y-auto">
                {filteredEmails.map((email) => {
                  const isSelected = selectedEmail?.id === email.id;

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
                          onClick={() => handleSelectEmail(email)}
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
            {selectedEmail ? (
              <EmailDetailView
                email={selectedEmail}
                fullViewHref={`/inbox/${selectedEmail.id}`}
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
      </div>

      <ConnectedAccountsModal
        isOpen={connectedAccountsOpen}
        onClose={() => setConnectedAccountsOpen(false)}
      />
    </div>
  );
}
