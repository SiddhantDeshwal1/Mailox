import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowRight,
  ChevronRight,
  FileText,
  Mail,
  Scale,
  ShieldCheck,
} from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { PublicFooter } from "@/components/PublicFooter";
import {
  LEGAL_CONTACT_EMAIL,
  LEGAL_UPDATED_DATE,
  LEGAL_UPDATED_ISO,
  PRIVACY_SECTIONS,
  SITE_URL,
  TERMS_SECTIONS,
} from "@/lib/legal/documents";

export const metadata: Metadata = {
  title: "Legal Index | Mailox",
  description:
    "Directory and section index for Mailox Privacy Policy, Terms of Service, Google OAuth scope disclosure, and sitemap on mailox.me.",
  alternates: {
    canonical: "/legal",
  },
  openGraph: {
    title: "Legal Index | Mailox",
    description:
      "Public legal documents, section indexes, and Google domain verification links for Mailox (mailox.me).",
    url: `${SITE_URL}/legal`,
    siteName: "Mailox",
    type: "website",
  },
  robots: {
    index: true,
    follow: true,
  },
};

export default function LegalIndexPage() {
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
              className="text-ink-secondary hover:text-ink focus-visible:ring-accent hidden rounded-lg px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none md:inline-flex"
            >
              Privacy
            </Link>
            <Link
              href="/terms"
              className="text-ink-secondary hover:text-ink focus-visible:ring-accent hidden rounded-lg px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none md:inline-flex"
            >
              Terms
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
          <span className="text-ink">Legal Index</span>
        </nav>

        <section className="border-hairline mt-6 border-b pb-8">
          <h1 className="text-ink font-serif text-4xl font-normal tracking-[-0.025em] sm:text-[44px] sm:leading-[1.1]">
            Mailox Legal &amp; Policy Index
          </h1>
          <p className="text-ink-secondary mt-4 max-w-[65ch] text-base leading-relaxed sm:text-lg">
            Public legal documentation, canonical URLs, and section-by-section
            indexes for{" "}
            <span className="text-ink font-mono text-sm">{SITE_URL}</span> and
            Google domain &amp; OAuth verification.
          </p>

          <dl className="border-hairline bg-card mt-8 grid grid-cols-1 gap-4 rounded-xl border p-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-ink-muted text-xs font-medium">
                Application Home
              </dt>
              <dd className="mt-1 font-mono text-xs">
                <Link
                  href="/"
                  className="text-accent hover:text-accent-hover underline underline-offset-4"
                >
                  {SITE_URL}/
                </Link>
              </dd>
            </div>
            <div>
              <dt className="text-ink-muted text-xs font-medium">
                Privacy Policy URL
              </dt>
              <dd className="mt-1 font-mono text-xs">
                <Link
                  href="/privacy"
                  className="text-accent hover:text-accent-hover underline underline-offset-4"
                >
                  {SITE_URL}/privacy
                </Link>
              </dd>
            </div>
            <div>
              <dt className="text-ink-muted text-xs font-medium">
                Terms of Service URL
              </dt>
              <dd className="mt-1 font-mono text-xs">
                <Link
                  href="/terms"
                  className="text-accent hover:text-accent-hover underline underline-offset-4"
                >
                  {SITE_URL}/terms
                </Link>
              </dd>
            </div>
            <div>
              <dt className="text-ink-muted text-xs font-medium">
                Last updated
              </dt>
              <dd className="text-ink mt-1 font-mono text-xs tabular-nums">
                <time dateTime={LEGAL_UPDATED_ISO}>{LEGAL_UPDATED_DATE}</time>
              </dd>
            </div>
          </dl>
        </section>

        <section
          aria-labelledby="documents-index-heading"
          className="mt-10 grid grid-cols-1 gap-8 lg:grid-cols-2"
        >
          <h2 id="documents-index-heading" className="sr-only">
            Legal documents and section indexes
          </h2>

          <div className="border-hairline bg-card flex flex-col justify-between rounded-xl border p-6 sm:p-8">
            <div>
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-center gap-2.5">
                  <ShieldCheck
                    className="text-accent h-5 w-5 shrink-0"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <h3 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
                    Privacy Policy
                  </h3>
                </div>
                <span className="border-hairline bg-paper text-ink-muted rounded-md border px-2 py-0.5 font-mono text-xs">
                  /privacy
                </span>
              </div>

              <p className="text-ink-secondary mt-3 text-sm leading-relaxed">
                Covers data collected during signup and login, exact Google
                OAuth scopes (
                <code className="font-mono text-xs">openid email profile</code>
                ), first-party{" "}
                <code className="font-mono text-xs">HttpOnly</code> session
                cookies, Resend transactional email delivery, and deletion
                requests.
              </p>

              <ol className="border-hairline divide-hairline mt-6 divide-y border-t">
                {PRIVACY_SECTIONS.map((section) => (
                  <li key={section.id}>
                    <Link
                      href={`/privacy#${section.id}`}
                      className="group hover:bg-raised/40 flex items-center justify-between gap-3 py-2.5 text-sm transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]"
                    >
                      <span className="text-ink group-hover:text-accent font-medium">
                        {section.title}
                      </span>
                      <ArrowRight
                        className="text-ink-muted group-hover:text-accent h-3.5 w-3.5 shrink-0 transition-transform duration-150 group-hover:translate-x-0.5"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                    </Link>
                  </li>
                ))}
              </ol>
            </div>

            <div className="mt-6 pt-2">
              <Link
                href="/privacy"
                className="bg-accent hover:bg-accent-hover focus-visible:ring-accent inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium text-white transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
              >
                <span>Open Privacy Policy</span>
                <ArrowRight
                  className="h-4 w-4"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              </Link>
            </div>
          </div>

          <div className="border-hairline bg-card flex flex-col justify-between rounded-xl border p-6 sm:p-8">
            <div>
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-center gap-2.5">
                  <Scale
                    className="text-accent h-5 w-5 shrink-0"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <h3 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
                    Terms of Service
                  </h3>
                </div>
                <span className="border-hairline bg-paper text-ink-muted rounded-md border px-2 py-0.5 font-mono text-xs">
                  /terms
                </span>
              </div>

              <p className="text-ink-secondary mt-3 text-sm leading-relaxed">
                Governs workspace accounts, OTP verification and OAuth linking
                rules, acceptable use and rate limits, preview scope
                disclosures, termination, and liability limits.
              </p>

              <ol className="border-hairline divide-hairline mt-6 divide-y border-t">
                {TERMS_SECTIONS.map((section) => (
                  <li key={section.id}>
                    <Link
                      href={`/terms#${section.id}`}
                      className="group hover:bg-raised/40 flex items-center justify-between gap-3 py-2.5 text-sm transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]"
                    >
                      <span className="text-ink group-hover:text-accent font-medium">
                        {section.title}
                      </span>
                      <ArrowRight
                        className="text-ink-muted group-hover:text-accent h-3.5 w-3.5 shrink-0 transition-transform duration-150 group-hover:translate-x-0.5"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                    </Link>
                  </li>
                ))}
              </ol>
            </div>

            <div className="mt-6 pt-2">
              <Link
                href="/terms"
                className="border-hairline-strong bg-paper text-ink hover:bg-raised/60 focus-visible:ring-accent inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg border px-4 text-sm font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
              >
                <span>Open Terms of Service</span>
                <ArrowRight
                  className="h-4 w-4"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              </Link>
            </div>
          </div>
        </section>

        <section className="border-hairline bg-card mt-8 rounded-xl border p-6 sm:p-8">
          <div className="flex flex-col justify-between gap-6 md:flex-row md:items-center">
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <FileText
                  className="text-accent h-4 w-4 shrink-0"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <h2 className="text-ink text-base font-medium">
                  Crawler &amp; Verification Index
                </h2>
              </div>
              <p className="text-ink-secondary max-w-[65ch] text-sm leading-relaxed">
                Public discovery endpoints and operator contact published for
                Google OAuth consent screen and Search Console domain
                verification.
              </p>
              <div className="text-ink-secondary flex flex-wrap items-center gap-x-6 gap-y-2 pt-1 font-mono text-xs">
                <a
                  href="/sitemap.xml"
                  className="text-accent hover:text-accent-hover underline underline-offset-4"
                >
                  {SITE_URL}/sitemap.xml
                </a>
                <a
                  href="/robots.txt"
                  className="text-accent hover:text-accent-hover underline underline-offset-4"
                >
                  {SITE_URL}/robots.txt
                </a>
              </div>
            </div>

            <a
              href={`mailto:${LEGAL_CONTACT_EMAIL}`}
              className="border-hairline-strong bg-paper text-ink hover:bg-raised/60 focus-visible:ring-accent inline-flex h-10 shrink-0 items-center gap-2 rounded-lg border px-4 font-mono text-xs font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
            >
              <Mail
                className="text-accent h-4 w-4 shrink-0"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span>{LEGAL_CONTACT_EMAIL}</span>
            </a>
          </div>
        </section>
      </main>

      <PublicFooter />
    </div>
  );
}
