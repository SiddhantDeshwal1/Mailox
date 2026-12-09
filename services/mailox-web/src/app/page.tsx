import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { CategoryBadge } from "@/components/CategoryBadge";
import { PreviewBadge } from "@/components/PreviewBadge";

interface ClassificationSample {
  id: string;
  sender: string;
  subject: string;
  receivedAt: string;
  category: string;
  subcategory: string;
  confidence: number;
  quarantined?: boolean;
}

const CLASSIFICATION_SAMPLES: readonly ClassificationSample[] = [
  {
    id: "sample-work",
    sender: "elena@northstar.dev",
    subject: "Q4 Architecture Review & Milestone Sign-off",
    receivedAt: "09:42",
    category: "Work",
    subcategory: "Projects",
    confidence: 0.98,
  },
  {
    id: "sample-finance",
    sender: "billing@cloudledger.io",
    subject: "Invoice #4082 Ready: Monthly Infrastructure Statement",
    receivedAt: "09:18",
    category: "Finance",
    subcategory: "Bills",
    confidence: 0.96,
  },
  {
    id: "sample-security",
    sender: "security@auth-service.org",
    subject: "Verification code: 492810 for new session",
    receivedAt: "08:55",
    category: "Security",
    subcategory: "Verification",
    confidence: 0.99,
  },
  {
    id: "sample-travel",
    sender: "itinerary@pacificair.com",
    subject: "Boarding Pass & Gate Assignment: SFO to JFK",
    receivedAt: "08:12",
    category: "Travel",
    subcategory: "Flights",
    confidence: 0.95,
  },
  {
    id: "sample-purchases",
    sender: "orders@ateliergoods.com",
    subject: "Shipment Dispatched: Order #8814",
    receivedAt: "07:40",
    category: "Purchases",
    subcategory: "Shipping",
    confidence: 0.94,
  },
  {
    id: "sample-spam",
    sender: "notice@verify-account-now.example",
    subject: "URGENT: Confirm account details to prevent suspension",
    receivedAt: "07:05",
    category: "Spam",
    subcategory: "Phishing",
    confidence: 0.99,
    quarantined: true,
  },
];

const TAXONOMY_DOMAINS: readonly string[] = [
  "Work",
  "Finance",
  "Purchases",
  "Travel",
  "Education",
  "Security",
  "Social",
  "Promotions",
  "Personal",
  "Spam",
];

const HIGHLIGHTS = [
  {
    index: "01",
    title: "Zero-rule triage",
    description:
      "Mailox reads incoming messages directly and separates spam or phishing from genuine mail with no brittle filters or manual folders to maintain.",
  },
  {
    index: "02",
    title: "Hierarchical taxonomy",
    description:
      "Every message resolves to a clear parent category and granular subcategory with a calibrated confidence score for instant scanning.",
  },
  {
    index: "03",
    title: "Ready to inspect",
    description:
      "Step straight into a pre-seeded demo workspace to inspect automated triage, category filters, and message views without setup.",
  },
] as const;

export default function HomePage() {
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
            className="flex items-center gap-1.5 sm:gap-2"
          >
            <Link
              href="/signup"
              className="text-ink-secondary hover:text-ink focus-visible:ring-accent hidden rounded-lg px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none sm:inline-flex"
            >
              Create account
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

      <main className="flex-1">
        <section className="mx-auto max-w-6xl px-4 pt-12 pb-16 sm:px-6 lg:px-8 lg:pt-20 lg:pb-24">
          <div className="grid grid-cols-1 items-center gap-12 lg:grid-cols-12">
            <div className="lg:col-span-5">
              <h1 className="text-ink font-serif text-4xl font-normal tracking-[-0.025em] sm:text-5xl lg:text-[56px] lg:leading-[1.06]">
                An inbox that sorts itself before you open it
              </h1>

              <p className="text-ink-secondary mt-5 max-w-lg text-base leading-relaxed sm:text-lg">
                Mailox filters spam and phishing at the gate, then routes every
                real message into Work, Finance, Travel, Purchases, Security,
                and Personal with zero manual rules.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3">
                <Link
                  href="/inbox"
                  className="bg-accent hover:bg-accent-hover focus-visible:ring-accent inline-flex h-11 items-center gap-2 rounded-lg px-5 text-sm font-medium text-white transition-[background-color,transform] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none active:scale-[0.98]"
                >
                  <span>Open Inbox</span>
                  <ArrowRight
                    className="h-4 w-4"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                </Link>
                <Link
                  href="/login"
                  className="border-hairline-strong bg-card text-ink hover:bg-raised/60 focus-visible:ring-accent inline-flex h-11 items-center rounded-lg border px-5 text-sm font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
                >
                  Sign in
                </Link>
                <Link
                  href="/signup"
                  className="text-ink-secondary hover:text-ink focus-visible:ring-accent inline-flex h-11 items-center rounded-lg px-3 text-sm font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
                >
                  Create account
                </Link>
              </div>

              <div className="border-hairline mt-10 border-t pt-6">
                <p className="text-ink-muted text-xs font-medium">
                  Ten routing categories
                </p>
                <p className="text-ink-secondary mt-2 font-mono text-xs leading-relaxed">
                  {TAXONOMY_DOMAINS.join(" · ")}
                </p>
              </div>
            </div>

            <div className="lg:col-span-7">
              <div className="border-hairline bg-card overflow-hidden rounded-xl border">
                <div className="border-hairline bg-sidebar/60 flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3">
                  <div className="flex items-center gap-3">
                    <span className="text-ink text-sm font-medium">
                      Classification stream
                    </span>
                    <PreviewBadge label="Sample preview" />
                  </div>
                  <span className="text-ink-muted font-mono text-xs tabular-nums">
                    6 routed · 1 blocked
                  </span>
                </div>

                <div className="divide-hairline divide-y">
                  {CLASSIFICATION_SAMPLES.map((item) => (
                    <div
                      key={item.id}
                      className={`flex flex-col gap-3 px-5 py-3 transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] sm:flex-row sm:items-center sm:justify-between sm:gap-4 ${
                        item.quarantined
                          ? "bg-raised/40 hover:bg-raised/70"
                          : "hover:bg-raised/40"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-ink-secondary truncate font-mono text-xs">
                            {item.sender}
                          </span>
                          <span className="text-ink-muted" aria-hidden="true">
                            ·
                          </span>
                          <span className="text-ink-muted shrink-0 font-mono text-xs tabular-nums">
                            {item.receivedAt}
                          </span>
                          {item.quarantined ? (
                            <>
                              <span
                                className="text-ink-muted"
                                aria-hidden="true"
                              >
                                ·
                              </span>
                              <span className="text-negative shrink-0 font-mono text-xs font-medium">
                                Quarantined
                              </span>
                            </>
                          ) : null}
                        </div>
                        <p
                          className={`mt-1 truncate text-sm font-medium ${
                            item.quarantined ? "text-ink-muted" : "text-ink"
                          }`}
                        >
                          {item.subject}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-2 self-start sm:self-center">
                        <CategoryBadge
                          category={item.category}
                          subcategory={item.subcategory}
                          confidence={item.confidence}
                          size="sm"
                        />
                      </div>
                    </div>
                  ))}
                </div>

                <div className="border-hairline bg-sidebar/40 text-ink-muted flex flex-wrap items-center justify-between gap-2 border-t px-5 py-3 text-xs">
                  <span className="tabular-nums">
                    6 messages classified automatically
                  </span>
                  <Link
                    href="/inbox"
                    className="text-accent hover:text-accent-hover font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]"
                  >
                    Inspect demo inbox →
                  </Link>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="border-hairline bg-card/70 border-t py-16">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <h2 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em] sm:text-3xl">
              How Mailox routes your mail
            </h2>

            <div className="border-hairline md:divide-hairline mt-8 grid grid-cols-1 gap-8 border-t pt-8 md:grid-cols-3 md:gap-0 md:divide-x">
              {HIGHLIGHTS.map((highlight) => (
                <article
                  key={highlight.title}
                  className="md:px-8 md:first:pl-0 md:last:pr-0"
                >
                  <span className="text-accent font-mono text-xs font-medium tabular-nums">
                    {highlight.index}
                  </span>
                  <h3 className="text-ink mt-3 text-base font-medium">
                    {highlight.title}
                  </h3>
                  <p className="text-ink-secondary mt-2 text-sm leading-relaxed">
                    {highlight.description}
                  </p>
                </article>
              ))}
            </div>
          </div>
        </section>
      </main>

      <footer className="border-hairline bg-paper border-t py-6">
        <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-4 px-4 sm:flex-row sm:items-center sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center gap-3">
            <BrandLogo size="sm" />
            <span className="text-ink-muted text-xs">
              Automated email triage
            </span>
          </div>

          <div className="text-ink-secondary flex items-center gap-6 text-xs font-medium">
            <Link
              href="/signup"
              className="hover:text-ink rounded-md py-1 transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]"
            >
              Create account
            </Link>
            <Link
              href="/login"
              className="hover:text-ink rounded-md py-1 transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]"
            >
              Sign in
            </Link>
            <Link
              href="/inbox"
              className="hover:text-ink rounded-md py-1 transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]"
            >
              Inbox
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
