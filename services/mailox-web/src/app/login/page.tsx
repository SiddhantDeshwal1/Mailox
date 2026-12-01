import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { LoginForm } from "@/features/auth/LoginForm";

export const metadata: Metadata = {
  title: "Sign in | Mailox",
  description: "Sign in to your Mailox workspace.",
};

function sanitizeNextPath(nextPath?: string): string {
  if (!nextPath) {
    return "/inbox";
  }

  const trimmed = nextPath.trim();
  if (
    trimmed.startsWith("/") &&
    !trimmed.startsWith("//") &&
    !trimmed.startsWith("/\\")
  ) {
    return trimmed;
  }

  return "/inbox";
}

interface LoginPageProps {
  searchParams: Promise<{ next?: string }>;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const resolvedSearchParams = await searchParams;
  const rawNext =
    typeof resolvedSearchParams?.next === "string"
      ? resolvedSearchParams.next
      : undefined;
  const nextPath = sanitizeNextPath(rawNext);

  return (
    <div className="flex min-h-screen flex-col bg-stone-50 text-zinc-900">
      <header className="border-b border-stone-200/80 bg-white/80 backdrop-blur-xs">
        <div className="mx-auto flex w-full max-w-5xl items-center justify-between px-6 py-4">
          <Link
            href="/"
            className="inline-flex items-center rounded-md focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:outline-none"
          >
            <BrandLogo />
          </Link>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-zinc-600 transition-colors hover:text-zinc-950 focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:outline-none"
          >
            <ArrowRight className="h-3.5 w-3.5 rotate-180" aria-hidden="true" />
            <span>Back to home</span>
          </Link>
        </div>
      </header>

      <main className="flex flex-1 items-center justify-center px-6 py-12">
        <div className="w-full max-w-md space-y-6">
          <div className="space-y-2 text-center">
            <p className="text-xs font-semibold tracking-widest text-teal-700 uppercase">
              Workspace Access
            </p>
            <h1 className="text-2xl font-semibold tracking-tight text-zinc-950">
              Sign in to Mailox
            </h1>
            <p className="text-sm text-zinc-600">
              Enter your account credentials to open your inbox and AI triage
              assistant.
            </p>
          </div>

          <div className="rounded-2xl border border-stone-200/90 bg-white p-6 shadow-xs sm:p-8">
            <LoginForm nextPath={nextPath} />
          </div>
        </div>
      </main>

      <footer className="border-t border-stone-200/70 py-5 text-center text-xs text-stone-500">
        Mailox Editorial Workspace &middot; Protected local session
      </footer>
    </div>
  );
}
