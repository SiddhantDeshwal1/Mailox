import Link from "next/link";
import {
  ArrowRight,
  FolderTree,
  Layers,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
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
    title: "Zero-Rule Triage",
    description:
      "Mailox reads incoming messages directly and separates spam or phishing from genuine mail—no brittle filters or manual folders to maintain.",
    icon: ShieldCheck,
  },
  {
    title: "Hierarchical Taxonomy",
    description:
      "Every message resolves to a clear parent category and granular subcategory with a calibrated confidence score for instant scanning.",
    icon: FolderTree,
  },
  {
    title: "Demo Workspace Ready",
    description:
      "Step straight into a pre-seeded inbox workspace to inspect automated triage, category filters, and message views without setup.",
    icon: Layers,
  },
] as const;

export default function HomePage() {
  return (
    <div className="flex min-h-screen flex-col bg-stone-50 text-zinc-900">
      <header className="sticky top-0 z-20 border-b border-stone-200 bg-stone-50/90 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <Link
            href="/"
            className="rounded-md focus-visible:ring-2 focus-visible:ring-teal-700 focus-visible:outline-none"
          >
            <BrandLogo size="md" />
          </Link>

          <nav
            aria-label="Primary navigation"
            className="flex items-center gap-2 sm:gap-3"
          >
            <Link
              href="/login"
              className="rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-700 transition-colors hover:bg-stone-200/60 hover:text-zinc-900"
            >
              Sign in
            </Link>
            <Link
              href="/inbox"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-3.5 py-1.5 text-sm font-medium text-white transition-colors hover:bg-[#115e59]"
            >
              <span>Open Inbox</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </nav>
        </div>
      </header>

      <main className="flex-1">
        <section className="mx-auto max-w-6xl px-4 pt-12 pb-16 sm:px-6 sm:pt-16 lg:px-8 lg:pt-20 lg:pb-20">
          <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-12 lg:gap-12">
            <div className="lg:col-span-5 lg:pt-2">
              <div className="inline-flex items-center gap-2 rounded-full border border-stone-200 bg-white px-3 py-1 text-xs font-medium text-zinc-700">
                <Sparkles
                  className="h-3.5 w-3.5 text-[#0f766e]"
                  aria-hidden="true"
                />
                <span>Automated Email Classification</span>
              </div>

              <h1 className="mt-5 text-3xl font-semibold tracking-tight text-zinc-900 sm:text-4xl lg:text-[2.65rem] lg:leading-[1.12]">
                An inbox that sorts itself before you open it.
              </h1>

              <p className="mt-4 text-base leading-relaxed text-zinc-600">
                Mailox filters spam and phishing at the gate, then routes every
                real email into structured categories—Work, Finance, Travel,
                Purchases, Security, and Personal—without a single manual rule.
              </p>

              <div className="mt-7 flex flex-wrap items-center gap-3">
                <Link
                  href="/inbox"
                  className="inline-flex items-center gap-2 rounded-lg bg-[#0f766e] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#115e59]"
                >
                  <span>Open Inbox</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
                <Link
                  href="/login"
                  className="inline-flex items-center rounded-lg border border-stone-200 bg-white px-4 py-2.5 text-sm font-medium text-zinc-800 transition-colors hover:border-stone-300 hover:bg-stone-100/70"
                >
                  Sign in to workspace
                </Link>
              </div>

              <div className="mt-8 border-t border-stone-200 pt-6">
                <p className="font-mono text-[11px] font-medium tracking-wider text-zinc-500 uppercase">
                  Supported Classification Domains
                </p>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {TAXONOMY_DOMAINS.map((domain) => (
                    <CategoryBadge key={domain} category={domain} size="sm" />
                  ))}
                </div>
              </div>
            </div>

            <div className="lg:col-span-7">
              <div className="overflow-hidden rounded-xl border border-stone-200 bg-white">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 bg-stone-50/70 px-4 py-3 sm:px-5">
                  <div className="flex items-center gap-2.5">
                    <span className="text-xs font-semibold tracking-tight text-zinc-900">
                      Classification Stream
                    </span>
                    <PreviewBadge label="Sample Preview" />
                  </div>
                  <span className="font-mono text-[11px] text-zinc-500">
                    Spam Gate → Parent / Subcategory
                  </span>
                </div>

                <div className="divide-y divide-stone-200">
                  {CLASSIFICATION_SAMPLES.map((item) => (
                    <div
                      key={item.id}
                      className={`flex flex-col gap-2.5 px-4 py-3.5 transition-colors sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5 ${
                        item.quarantined
                          ? "bg-red-50/30 hover:bg-red-50/50"
                          : "hover:bg-stone-50/80"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate font-mono text-xs text-zinc-500">
                            {item.sender}
                          </span>
                          <span className="text-stone-300" aria-hidden="true">
                            ·
                          </span>
                          <span className="shrink-0 font-mono text-[11px] text-zinc-400 tabular-nums">
                            {item.receivedAt}
                          </span>
                        </div>
                        <p
                          className={`mt-0.5 truncate text-sm font-medium ${
                            item.quarantined
                              ? "text-zinc-500 line-through decoration-red-300"
                              : "text-zinc-900"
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

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-200 bg-stone-50/50 px-4 py-2.5 text-xs text-zinc-500 sm:px-5">
                  <span>6 messages classified automatically</span>
                  <Link
                    href="/inbox"
                    className="font-medium text-[#0f766e] transition-colors hover:text-[#115e59]"
                  >
                    Inspect live demo inbox →
                  </Link>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="border-t border-stone-200 bg-white/60 py-14 sm:py-16">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="max-w-2xl">
              <p className="font-mono text-[11px] font-medium tracking-wider text-[#0f766e] uppercase">
                Built for focused triage
              </p>
              <h2 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900">
                Clarity across every layer of your inbox
              </h2>
            </div>

            <div className="mt-8 grid grid-cols-1 gap-5 md:grid-cols-3">
              {HIGHLIGHTS.map((highlight) => {
                const Icon = highlight.icon;
                return (
                  <article
                    key={highlight.title}
                    className="rounded-xl border border-stone-200 bg-white p-6"
                  >
                    <div className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-stone-200 bg-stone-50 text-[#0f766e]">
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </div>
                    <h3 className="mt-4 text-base font-semibold tracking-tight text-zinc-900">
                      {highlight.title}
                    </h3>
                    <p className="mt-2 text-sm leading-relaxed text-zinc-600">
                      {highlight.description}
                    </p>
                  </article>
                );
              })}
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-stone-200 bg-stone-50">
        <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-4 px-4 py-6 sm:flex-row sm:items-center sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <BrandLogo size="sm" />
            <span className="text-stone-300" aria-hidden="true">
              /
            </span>
            <span className="text-xs text-zinc-500">
              AI Email Classification Workspace
            </span>
          </div>

          <div className="flex items-center gap-5 text-xs font-medium text-zinc-600">
            <Link
              href="/login"
              className="transition-colors hover:text-zinc-900"
            >
              Sign in
            </Link>
            <Link
              href="/inbox"
              className="transition-colors hover:text-zinc-900"
            >
              Inbox
            </Link>
            <a
              href="/api/health"
              className="font-mono transition-colors hover:text-zinc-900"
            >
              /api/health
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
