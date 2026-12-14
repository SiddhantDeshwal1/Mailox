import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { PaperPlaneDrawerFooter } from "@/components/ui/paper-plane-drawer-footer";

export const metadata: Metadata = {
  alternates: {
    canonical: "/",
  },
};

interface FeatureSection {
  id: string;
  eyebrow: string;
  title: string;
  description: string;
  points: readonly string[];
  imageSrc: string;
  imageAlt: string;
  imageSide: "left" | "right";
}

const FEATURE_SECTIONS: readonly FeatureSection[] = [
  {
    id: "organization",
    eyebrow: "Automatic organization",
    title: "Every message lands where it belongs",
    description:
      "Work updates, bills, travel itineraries, and notes from friends are arranged into clear spaces the moment they arrive—with no folders or filters for you to build.",
    points: [
      "Important conversations stay front and center",
      "Receipts, bookings, and updates stay neatly grouped",
      "Always ready to scan without manual sorting",
    ],
    imageSrc: "/images/feature-sorting.jpg",
    imageAlt:
      "Illustration of incoming letters sorting smoothly into tidy workspace trays",
    imageSide: "right",
  },
  {
    id: "protection",
    eyebrow: "Quiet spam protection",
    title: "Noise stays out of your day",
    description:
      "Unwanted clutter, promotional floods, and suspicious emails are held back quietly before they ever reach your main view, so your attention stays on real people.",
    points: [
      "Suspicious messages are set aside automatically",
      "No jarring alerts or cluttered junk folders to babysit",
      "Easy to review anything if you ever want to double-check",
    ],
    imageSrc: "/images/feature-shield.jpg",
    imageAlt:
      "Illustration of a calm shield keeping unwanted mail away from a quiet desk",
    imageSide: "left",
  },
  {
    id: "focus",
    eyebrow: "Calm reading & quick replies",
    title: "Read clearly and reply in seconds",
    description:
      "Open any thread to a clean, distraction-free view with optional at-a-glance summaries for long conversations and quick replies right beside the message.",
    points: [
      "Clean conversation threads without visual clutter",
      "Optional short summaries when a thread runs long",
      "Reply and move on without switching tabs",
    ],
    imageSrc: "/images/feature-focus.jpg",
    imageAlt:
      "Illustration of a clean reading desk with a concise message and reply note",
    imageSide: "right",
  },
];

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
              className="text-ink-secondary hover:text-ink focus-visible:ring-accent transition-liquid hidden rounded-lg px-3 py-2 text-sm font-medium whitespace-nowrap focus-visible:ring-2 focus-visible:outline-none sm:inline-flex"
            >
              Create account
            </Link>
            <Link
              href="/login"
              className="text-ink-secondary hover:text-ink focus-visible:ring-accent transition-liquid rounded-lg px-3 py-2 text-sm font-medium whitespace-nowrap focus-visible:ring-2 focus-visible:outline-none"
            >
              Sign in
            </Link>
            <Link
              href="/inbox"
              className="bg-accent hover:bg-accent-hover focus-visible:ring-accent transition-liquid inline-flex h-9 items-center rounded-lg px-3.5 text-sm font-medium whitespace-nowrap text-white focus-visible:ring-2 focus-visible:outline-none sm:px-4"
            >
              Open Inbox
            </Link>
          </nav>
        </div>
      </header>

      <main className="flex-1">
        <section className="mx-auto max-w-6xl px-4 pt-12 pb-16 sm:px-6 lg:px-8 lg:pt-20 lg:pb-24">
          <div className="grid grid-cols-1 items-center gap-10 lg:grid-cols-12 lg:gap-12">
            <div className="animate-liquid-page lg:col-span-5">
              <h1 className="text-ink font-serif text-4xl font-normal tracking-[-0.025em] sm:text-5xl lg:text-[56px] lg:leading-[1.06]">
                An inbox that sorts itself before you open it
              </h1>

              <p className="text-ink-secondary mt-5 max-w-lg text-base leading-relaxed sm:text-lg">
                Mailox gently organizes your incoming mail, keeps distractions
                out of sight, and gives you a calm place to read and reply.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3">
                <Link
                  href="/inbox"
                  className="bg-accent hover:bg-accent-hover focus-visible:ring-accent transition-liquid inline-flex h-11 items-center gap-2 rounded-lg px-5 text-sm font-medium text-white focus-visible:ring-2 focus-visible:outline-none active:scale-[0.98]"
                >
                  <span>Open Inbox</span>
                  <ArrowRight
                    className="h-4 w-4"
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                </Link>
                <Link
                  href="/login"
                  className="border-hairline-strong bg-card text-ink hover:bg-raised/60 focus-visible:ring-accent transition-liquid inline-flex h-11 items-center rounded-lg border px-5 text-sm font-medium focus-visible:ring-2 focus-visible:outline-none"
                >
                  Sign in
                </Link>
              </div>
            </div>

            <div className="animate-liquid-page lg:col-span-7">
              <div className="border-hairline bg-card overflow-hidden rounded-3xl border shadow-sm">
                <Image
                  src="/images/feature-hero.jpg"
                  alt="Warm editorial preview of a calm, organized Mailox inbox"
                  width={1152}
                  height={864}
                  priority
                  className="h-auto w-full object-cover"
                />
              </div>
            </div>
          </div>
        </section>

        <div className="border-hairline divide-hairline divide-y border-t">
          {FEATURE_SECTIONS.map((feature, index) => {
            const isImageLeft = feature.imageSide === "left";
            return (
              <section
                key={feature.id}
                aria-labelledby={`${feature.id}-heading`}
                className={index % 2 === 0 ? "bg-card/55" : "bg-paper"}
              >
                <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:px-8 lg:py-24">
                  <div className="grid grid-cols-1 items-center gap-10 lg:grid-cols-12 lg:gap-14">
                    <div
                      className={`animate-liquid-page lg:col-span-5 ${
                        isImageLeft ? "lg:order-2" : "lg:order-1"
                      }`}
                    >
                      <p className="text-accent text-sm font-medium">
                        {feature.eyebrow}
                      </p>
                      <h2
                        id={`${feature.id}-heading`}
                        className="text-ink mt-2.5 font-serif text-3xl font-normal tracking-[-0.02em] sm:text-4xl"
                      >
                        {feature.title}
                      </h2>
                      <p className="text-ink-secondary mt-4 text-base leading-relaxed">
                        {feature.description}
                      </p>
                      <ul className="mt-6 space-y-2.5">
                        {feature.points.map((point) => (
                          <li
                            key={point}
                            className="text-ink-secondary flex items-start gap-2.5 text-sm leading-relaxed"
                          >
                            <span
                              className="bg-accent mt-2 h-1.5 w-1.5 shrink-0 rounded-full"
                              aria-hidden="true"
                            />
                            <span>{point}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div
                      className={`animate-liquid-page lg:col-span-7 ${
                        isImageLeft ? "lg:order-1" : "lg:order-2"
                      }`}
                    >
                      <div className="border-hairline bg-card overflow-hidden rounded-3xl border shadow-sm">
                        <Image
                          src={feature.imageSrc}
                          alt={feature.imageAlt}
                          width={1152}
                          height={864}
                          className="h-auto w-full object-cover"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </section>
            );
          })}
        </div>
      </main>

      <PaperPlaneDrawerFooter />
    </div>
  );
}
