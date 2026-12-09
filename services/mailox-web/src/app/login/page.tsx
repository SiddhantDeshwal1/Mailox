import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { LoginForm } from "@/features/auth/LoginForm";
import { AuthGuard } from "@/providers/AuthGuard";

export const metadata: Metadata = {
  title: "Sign in | Mailox",
  description: "Sign in or create an account for your Mailox workspace.",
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
  searchParams: Promise<{
    next?: string;
    mode?: string;
    tab?: string;
    error?: string;
  }>;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const resolvedSearchParams = await searchParams;
  const rawNext =
    typeof resolvedSearchParams?.next === "string"
      ? resolvedSearchParams.next
      : undefined;
  const rawMode =
    typeof resolvedSearchParams?.mode === "string"
      ? resolvedSearchParams.mode
      : undefined;
  const rawTab =
    typeof resolvedSearchParams?.tab === "string"
      ? resolvedSearchParams.tab
      : undefined;
  const nextPath = sanitizeNextPath(rawNext);
  const initialMode =
    rawMode === "signup" || rawTab === "signup" ? "signup" : "login";
  const oauthError =
    typeof resolvedSearchParams?.error === "string"
      ? resolvedSearchParams.error
      : null;

  return (
    <AuthGuard mode="guest" redirectTo={nextPath}>
      <div className="bg-paper text-ink flex min-h-screen flex-col">
        <header className="border-hairline bg-card/80 border-b backdrop-blur-xs">
          <div className="mx-auto flex h-16 w-full max-w-5xl items-center justify-between px-4 sm:px-6">
            <Link
              href="/"
              className="focus-visible:ring-accent inline-flex items-center rounded-md focus-visible:ring-2 focus-visible:outline-none"
            >
              <BrandLogo size="md" />
            </Link>
            <Link
              href="/"
              className="text-ink-secondary hover:text-ink focus-visible:ring-accent inline-flex items-center gap-2 rounded-md text-sm font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
            >
              <ArrowLeft
                className="h-4 w-4"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span>Back to home</span>
            </Link>
          </div>
        </header>

        <main className="flex flex-1 items-center justify-center px-4 py-12 sm:px-6">
          <div className="w-full max-w-md space-y-6">
            <div className="space-y-2 text-center">
              <h1 className="text-ink font-serif text-3xl font-normal tracking-[-0.02em]">
                Welcome to Mailox
              </h1>
              <p className="text-ink-secondary text-sm">
                Sign in with email or Google, or create a workspace account
              </p>
            </div>

            <div className="border-hairline bg-card rounded-xl border p-6 sm:p-8">
              <LoginForm
                nextPath={nextPath}
                initialMode={initialMode}
                oauthError={oauthError}
              />
            </div>
          </div>
        </main>

        <footer className="border-hairline text-ink-muted border-t py-4 text-center text-xs">
          Mailox workspace · Same-origin session
        </footer>
      </div>
    </AuthGuard>
  );
}
