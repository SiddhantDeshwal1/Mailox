import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowRight, ChevronRight, FileText, Mail } from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { PublicFooter } from "@/components/PublicFooter";
import {
  LEGAL_CONTACT_EMAIL,
  LEGAL_UPDATED_DATE,
  LEGAL_UPDATED_ISO,
  SITE_URL,
  type LegalSectionIndexItem,
} from "@/lib/legal/documents";

export interface LegalDocumentShellProps {
  title: string;
  lead: string;
  activeDocument: "privacy" | "terms";
  canonicalPath: "/privacy" | "/terms";
  sections: readonly LegalSectionIndexItem[];
  children: ReactNode;
}

export function LegalDocumentShell({
  title,
  lead,
  activeDocument,
  canonicalPath,
  sections,
  children,
}: LegalDocumentShellProps) {
  const siblingDoc =
    activeDocument === "privacy"
      ? {
          href: "/terms" as const,
          label: "Terms of Service",
          description:
            "Review acceptable use, authentication rules, and service terms for Mailox.",
        }
      : {
          href: "/privacy" as const,
          label: "Privacy Policy",
          description:
            "Review data collection, Google OAuth scopes, cookies, and deletion rights.",
        };

  return (
    <div className="bg-paper text-ink flex min-h-screen flex-col">
      <header className="border-hairline bg-paper/95 sticky top-0 z-20 border-b backdrop-blur-xs">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <Link
            href="/"
            className="focus-visible:ring-accent rounded-md focus-visible:ring-2 focus-visible:outline-none"
          >
            <BrandLogo size="md" />
          </Link>

          <nav
            aria-label="Primary navigation"
            className="flex items-center gap-1 sm:gap-2"
          >
            <Link
              href="/privacy"
              aria-current={activeDocument === "privacy" ? "page" : undefined}
              className={`focus-visible:ring-accent hidden rounded-lg px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none md:inline-flex ${
                activeDocument === "privacy"
                  ? "bg-raised text-ink"
                  : "text-ink-secondary hover:text-ink"
              }`}
            >
              Privacy
            </Link>
            <Link
              href="/terms"
              aria-current={activeDocument === "terms" ? "page" : undefined}
              className={`focus-visible:ring-accent hidden rounded-lg px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none md:inline-flex ${
                activeDocument === "terms"
                  ? "bg-raised text-ink"
                  : "text-ink-secondary hover:text-ink"
              }`}
            >
              Terms
            </Link>
            <Link
              href="/legal"
              className="text-ink-secondary hover:text-ink focus-visible:ring-accent hidden rounded-lg px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none sm:inline-flex"
            >
              Legal Index
            </Link>
            <Link
              href="/login"
              className="text-ink-secondary hover:text-ink focus-visible:ring-accent rounded-lg px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
            >
              Sign in
            </Link>
            <Link
              href="/inbox"
              className="bg-accent hover:bg-accent-hover focus-visible:ring-accent inline-flex h-9 items-center rounded-lg px-3.5 text-sm font-medium whitespace-nowrap text-white transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none sm:px-4"
            >
              Open Inbox
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 pt-8 pb-16 sm:px-6 sm:pt-12 lg:px-8">
        <nav
          aria-label="Breadcrumb"
          className="text-ink-muted flex flex-wrap items-center gap-1.5 text-xs font-medium"
        >
          <Link
            href="/"
            className="hover:text-ink focus-visible:ring-accent rounded focus-visible:ring-2 focus-visible:outline-none"
          >
            Home
          </Link>
          <ChevronRight
            className="h-3.5 w-3.5"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <Link
            href="/legal"
            className="hover:text-ink focus-visible:ring-accent rounded focus-visible:ring-2 focus-visible:outline-none"
          >
            Legal Index
          </Link>
          <ChevronRight
            className="h-3.5 w-3.5"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span className="text-ink">{title}</span>
        </nav>

        <div className="border-hairline mt-6 border-b pb-8">
          <h1 className="text-ink font-serif text-4xl font-normal tracking-[-0.025em] sm:text-[44px] sm:leading-[1.1]">
            {title}
          </h1>
          <p className="text-ink-secondary mt-4 max-w-[65ch] text-base leading-relaxed sm:text-lg">
            {lead}
          </p>

          <dl className="border-hairline bg-card mt-8 grid grid-cols-1 gap-4 rounded-xl border p-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="min-w-0">
              <dt className="text-ink-muted text-xs font-medium">
                Last updated
              </dt>
              <dd className="text-ink mt-1 font-mono text-xs tabular-nums">
                <time dateTime={LEGAL_UPDATED_ISO}>{LEGAL_UPDATED_DATE}</time>
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-ink-muted text-xs font-medium">
                Verified origin
              </dt>
              <dd className="text-ink mt-1 font-mono text-xs break-all">
                {SITE_URL}
                {canonicalPath}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-ink-muted text-xs font-medium">
                Operator contact
              </dt>
              <dd className="mt-1 font-mono text-xs break-all">
                <a
                  href={`mailto:${LEGAL_CONTACT_EMAIL}`}
                  className="text-accent hover:text-accent-hover underline underline-offset-4"
                >
                  {LEGAL_CONTACT_EMAIL}
                </a>
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-ink-muted text-xs font-medium">
                Related document
              </dt>
              <dd className="mt-1 text-xs font-medium">
                <Link
                  href={siblingDoc.href}
                  className="text-accent hover:text-accent-hover inline-flex items-center gap-1 underline underline-offset-4"
                >
                  <span>{siblingDoc.label}</span>
                  <ArrowRight
                    className="h-3 w-3"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                </Link>
              </dd>
            </div>
          </dl>
        </div>

        <div className="mt-10 grid grid-cols-1 gap-10 lg:grid-cols-12">
          <aside className="lg:col-span-4">
            <div className="border-hairline bg-card rounded-xl border p-5 lg:sticky lg:top-24">
              <div className="border-hairline flex items-center justify-between gap-2 border-b pb-3">
                <span className="text-ink flex items-center gap-2 text-sm font-medium">
                  <FileText
                    className="text-accent h-4 w-4 shrink-0"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <span>Section index</span>
                </span>
                <span className="text-ink-muted font-mono text-xs tabular-nums">
                  {sections.length} sections
                </span>
              </div>

              <nav aria-label={`${title} section index`} className="mt-3">
                <ol className="space-y-1">
                  {sections.map((section) => (
                    <li key={section.id}>
                      <a
                        href={`#${section.id}`}
                        className="text-ink-secondary hover:bg-raised/60 hover:text-ink focus-visible:ring-accent block rounded-lg px-2.5 py-2 text-sm leading-snug transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
                      >
                        <span className="text-ink block font-medium">
                          {section.title}
                        </span>
                        <span className="text-ink-muted mt-0.5 block text-xs">
                          {section.summary}
                        </span>
                      </a>
                    </li>
                  ))}
                </ol>
              </nav>

              <div className="border-hairline mt-4 space-y-2 border-t pt-4 text-xs">
                <Link
                  href="/legal"
                  className="border-hairline-strong bg-paper text-ink hover:bg-raised/70 focus-visible:ring-accent flex items-center justify-between rounded-lg border px-3 py-2 font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
                >
                  <span>Browse all legal pages</span>
                  <ArrowRight
                    className="h-3.5 w-3.5"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                </Link>
                <a
                  href={`mailto:${LEGAL_CONTACT_EMAIL}`}
                  className="text-ink-secondary hover:text-ink flex items-center gap-2 px-1 py-1"
                >
                  <Mail
                    className="h-3.5 w-3.5 shrink-0"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <span className="truncate">{LEGAL_CONTACT_EMAIL}</span>
                </a>
              </div>
            </div>
          </aside>

          <article className="min-w-0 lg:col-span-8">
            <div className="border-hairline bg-card rounded-xl border p-6 sm:p-10">
              <div className="text-ink-secondary max-w-[68ch] space-y-10 text-[15px] leading-[1.7]">
                {children}
              </div>

              <div className="border-hairline bg-paper mt-12 flex flex-col items-start justify-between gap-4 rounded-xl border p-5 sm:flex-row sm:items-center">
                <div className="space-y-1">
                  <p className="text-ink text-sm font-medium">
                    Also review Mailox {siblingDoc.label}
                  </p>
                  <p className="text-ink-secondary text-xs leading-relaxed">
                    {siblingDoc.description}
                  </p>
                </div>
                <Link
                  href={siblingDoc.href}
                  className="bg-accent hover:bg-accent-hover focus-visible:ring-accent inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-4 text-xs font-medium whitespace-nowrap text-white transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
                >
                  <span>Read {siblingDoc.label}</span>
                  <ArrowRight
                    className="h-3.5 w-3.5"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                </Link>
              </div>
            </div>
          </article>
        </div>
      </main>

      <PublicFooter />
    </div>
  );
}
