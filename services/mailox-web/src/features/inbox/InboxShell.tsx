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
import { LogoutButton } from "@/features/auth/LogoutButton";
import { EmailDetailView } from "@/features/inbox/EmailDetailView";
import type { AuthUser } from "@/lib/auth";
import {
  MAIL_CATEGORIES,
  type MailCategory,
  type MockEmail,
} from "@/lib/mock-data/emails";

export interface InboxShellProps {
  user: AuthUser;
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
      <div className="flex h-full flex-col bg-stone-100/70">
        <div className="flex items-center justify-between border-b border-stone-200/80 px-4 py-4">
          <Link
            href="/inbox"
            className="inline-flex items-center rounded-md focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:outline-none"
          >
            <BrandLogo size="sm" />
          </Link>
          {isMobileDrawer ? (
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              aria-label="Close navigation"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-600 transition-colors hover:bg-stone-200/80 hover:text-zinc-950 focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:outline-none"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div className="p-3">
          <button
            type="button"
            disabled
            aria-disabled="true"
            title="Preview — backend not connected"
            className="flex w-full cursor-not-allowed items-center justify-between gap-2 rounded-xl border border-stone-200 bg-white px-3.5 py-2.5 text-sm font-medium text-zinc-400 shadow-2xs"
          >
            <span className="inline-flex items-center gap-2">
              <PenSquare className="h-4 w-4" aria-hidden="true" />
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
          <p className="px-2.5 pb-1.5 text-[11px] font-semibold tracking-wider text-stone-500 uppercase">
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
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:outline-none ${
                      isActive
                        ? "bg-teal-50 font-semibold text-teal-900 ring-1 ring-teal-200/80"
                        : "font-medium text-zinc-700 hover:bg-stone-200/60 hover:text-zinc-950"
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Icon
                        className={`h-4 w-4 shrink-0 ${
                          isActive ? "text-teal-700" : "text-zinc-500"
                        }`}
                        aria-hidden="true"
                      />
                      <span className="truncate">{category}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] tabular-nums">
                      {counts.unread > 0 ? (
                        <span
                          className={`rounded-full px-1.5 py-0.25 font-semibold ${
                            isActive
                              ? "bg-teal-700 text-white"
                              : "bg-teal-100 text-teal-800"
                          }`}
                          title={`${counts.unread} unread`}
                        >
                          {counts.unread}
                        </span>
                      ) : null}
                      <span
                        className={
                          isActive ? "text-teal-700/80" : "text-stone-400"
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

        <div className="space-y-2 border-t border-stone-200/80 p-3">
          <Link
            href="/settings"
            onClick={() => setMobileNavOpen(false)}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-zinc-700 transition-colors hover:bg-stone-200/70 hover:text-zinc-950 focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:outline-none"
          >
            <Settings className="h-4 w-4 text-zinc-500" aria-hidden="true" />
            <span>Settings</span>
          </Link>

          <LogoutButton variant="sidebar" />

          <div className="rounded-lg border border-stone-200/80 bg-white/80 px-3 py-2">
            <p className="text-[11px] font-medium text-stone-500">
              Signed in as
            </p>
            <p className="truncate font-mono text-xs text-zinc-800">
              {user.email}
            </p>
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
    <div className="flex min-h-screen flex-col bg-stone-50 text-zinc-900 lg:h-screen lg:flex-row lg:overflow-hidden">
      <aside className="hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col lg:border-r lg:border-stone-200">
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
            className="fixed inset-0 bg-zinc-950/35 backdrop-blur-[1px]"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <div className="relative z-10 flex w-72 max-w-[85vw] flex-col border-r border-stone-200 bg-stone-100 shadow-xl">
            {renderSidebarContent(true)}
          </div>
        </div>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col lg:overflow-hidden">
        <header className="flex items-center justify-between gap-3 border-b border-stone-200 bg-white px-4 py-3 sm:px-5">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
              aria-expanded={mobileNavOpen}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-stone-200 bg-white text-zinc-700 transition-colors hover:bg-stone-50 hover:text-zinc-950 focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:outline-none lg:hidden"
            >
              <Menu className="h-4 w-4" aria-hidden="true" />
            </button>

            <div className="relative flex max-w-md flex-1 items-center">
              <Search
                className="pointer-events-none absolute left-3 h-4 w-4 text-stone-400"
                aria-hidden="true"
              />
              <input
                type="search"
                disabled
                aria-label="Search messages (preview)"
                placeholder="Search mail (preview)..."
                title="Preview — backend not connected"
                className="w-full cursor-not-allowed rounded-lg border border-stone-200 bg-stone-50 py-1.5 pr-20 pl-9 text-sm text-zinc-500 placeholder:text-stone-400 focus:outline-none"
              />
              <div className="absolute right-2">
                <PreviewBadge label="Preview" />
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 lg:hidden">
            <Link
              href="/settings"
              aria-label="Settings"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-stone-200 bg-white text-zinc-700 transition-colors hover:bg-stone-50 hover:text-zinc-950 focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:outline-none"
            >
              <Settings className="h-4 w-4" aria-hidden="true" />
            </Link>
            <LogoutButton className="px-2.5 py-1.5 text-xs" />
          </div>
        </header>

        <div className="flex gap-1.5 overflow-x-auto border-b border-stone-200 bg-white px-4 py-2.5 lg:hidden">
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
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:outline-none ${
                  isActive
                    ? "border-teal-600 bg-teal-700 text-white"
                    : "border-stone-200 bg-stone-50 text-zinc-700 hover:bg-stone-100"
                }`}
              >
                <span>{category}</span>
                <span
                  className={`font-mono text-[10px] tabular-nums ${
                    isActive ? "text-teal-100" : "text-stone-500"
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
            className="flex min-h-0 flex-col border-stone-200 bg-white lg:w-[400px] lg:shrink-0 lg:border-r xl:w-[430px]"
          >
            <div className="flex items-center justify-between border-b border-stone-200/80 px-4 py-2.5">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-zinc-950">
                  {activeCategory === "All" ? "All Mail" : activeCategory}
                </h2>
                <span className="font-mono text-xs text-stone-500 tabular-nums">
                  {activeCounts.total}{" "}
                  {activeCounts.total === 1 ? "message" : "messages"}
                </span>
              </div>
              {activeCounts.unread > 0 ? (
                <span className="rounded-full bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-800 ring-1 ring-teal-200/80">
                  {activeCounts.unread} unread
                </span>
              ) : null}
            </div>

            {filteredEmails.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
                <Inbox className="h-8 w-8 text-stone-300" aria-hidden="true" />
                <p className="mt-3 text-sm font-medium text-zinc-700">
                  No messages in {activeCategory}
                </p>
                <p className="mt-1 text-xs text-stone-500">
                  Select another category to view classified mail.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-stone-200/80 overflow-y-auto">
                {filteredEmails.map((email) => {
                  const isSelected = selectedEmail?.id === email.id;

                  return (
                    <li key={email.id} className="relative">
                      <div
                        className={`group transition-colors ${
                          isSelected
                            ? "bg-teal-50/60"
                            : "bg-white hover:bg-stone-50/90"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => handleSelectEmail(email)}
                          aria-pressed={isSelected}
                          className="block w-full px-4 py-3.5 pr-11 text-left focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:outline-none focus-visible:ring-inset"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              {email.unread ? (
                                <span
                                  className="h-2 w-2 shrink-0 rounded-full bg-teal-600"
                                  aria-label="Unread"
                                />
                              ) : (
                                <span
                                  className="h-2 w-2 shrink-0 rounded-full bg-transparent"
                                  aria-hidden="true"
                                />
                              )}
                              <span
                                className={`truncate text-sm ${
                                  email.unread
                                    ? "font-semibold text-zinc-950"
                                    : "font-medium text-zinc-700"
                                }`}
                              >
                                {email.senderName}
                              </span>
                            </div>
                            <time className="shrink-0 font-mono text-[11px] text-stone-500">
                              {email.receivedAt}
                            </time>
                          </div>

                          <p
                            className={`mt-1 truncate pl-4 text-sm ${
                              email.unread
                                ? "font-semibold text-zinc-900"
                                : "font-medium text-zinc-800"
                            }`}
                          >
                            {email.subject}
                          </p>

                          <p className="mt-1 line-clamp-2 pl-4 text-xs leading-relaxed text-zinc-500">
                            {email.preview}
                          </p>

                          <div className="mt-2.5 flex items-center gap-2 pl-4">
                            <CategoryBadge
                              category={email.category}
                              subcategory={email.subcategory}
                              size="sm"
                            />
                          </div>
                        </button>

                        <Link
                          href={`/inbox/${email.id}`}
                          aria-label={`Open ${email.subject} in full view`}
                          title="Open full view"
                          className="absolute right-2.5 bottom-3 inline-flex h-7 w-7 items-center justify-center rounded-md text-stone-400 transition-colors hover:bg-stone-200/70 hover:text-zinc-800 focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:outline-none"
                        >
                          <ExternalLink
                            className="h-3.5 w-3.5"
                            aria-hidden="true"
                          />
                        </Link>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <main
            aria-label="Email reading pane"
            className="hidden min-h-0 flex-1 flex-col bg-white lg:flex"
          >
            {selectedEmail ? (
              <EmailDetailView
                email={selectedEmail}
                fullViewHref={`/inbox/${selectedEmail.id}`}
              />
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
                <Inbox
                  className="h-10 w-10 text-stone-300"
                  aria-hidden="true"
                />
                <p className="mt-3 text-sm font-medium text-zinc-700">
                  Select a message to read
                </p>
                <p className="mt-1 text-xs text-stone-500">
                  Choose any email from the list to inspect its AI
                  classification and full content.
                </p>
              </div>
            )}
          </main>
        </div>
      </div>
    </div>
  );
}
