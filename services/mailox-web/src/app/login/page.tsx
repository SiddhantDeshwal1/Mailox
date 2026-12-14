import type { Metadata } from "next";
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
      <LoginForm
        nextPath={nextPath}
        initialMode={initialMode}
        oauthError={oauthError}
      />
    </AuthGuard>
  );
}
