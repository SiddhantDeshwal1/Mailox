"use client";

import type { AuthCapabilities, OAuthProvider } from "@/lib/auth/types";

export interface SocialAuthButtonsProps {
  capabilities: AuthCapabilities;
  disabled?: boolean;
  mode?: "login" | "signup";
  onNavigate?: (url: string) => void;
}

function GoogleIcon() {
  return (
    <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"
      />
    </svg>
  );
}

function GitHubIcon() {
  return (
    <svg
      className="text-ink h-4 w-4 shrink-0"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z"
      />
    </svg>
  );
}

export function SocialAuthButtons({
  capabilities,
  disabled = false,
  mode = "login",
  onNavigate,
}: SocialAuthButtonsProps) {
  const hasAnyProvider =
    capabilities.google_oauth_enabled || capabilities.github_oauth_enabled;

  if (!hasAnyProvider) {
    return null;
  }

  function handleOAuthStart(provider: OAuthProvider) {
    const startUrl = `/api/v1/auth/oauth/${provider}/start`;
    if (onNavigate) {
      onNavigate(startUrl);
      return;
    }
    window.location.assign(startUrl);
  }

  const verb = mode === "signup" ? "Sign up" : "Continue";

  return (
    <div className="space-y-4">
      <div className="space-y-2.5">
        {capabilities.google_oauth_enabled ? (
          <button
            type="button"
            disabled={disabled}
            onClick={() => handleOAuthStart("google")}
            className="border-hairline-strong bg-paper text-ink hover:bg-raised/70 focus-visible:ring-accent inline-flex h-10 w-full items-center justify-center gap-2.5 rounded-lg border px-4 text-sm font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          >
            <GoogleIcon />
            <span>{verb} with Google</span>
          </button>
        ) : null}

        {capabilities.github_oauth_enabled ? (
          <button
            type="button"
            disabled={disabled}
            onClick={() => handleOAuthStart("github")}
            className="border-hairline-strong bg-paper text-ink hover:bg-raised/70 focus-visible:ring-accent inline-flex h-10 w-full items-center justify-center gap-2.5 rounded-lg border px-4 text-sm font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          >
            <GitHubIcon />
            <span>{verb} with GitHub</span>
          </button>
        ) : null}
      </div>

      <div className="relative flex items-center py-1">
        <div className="border-hairline flex-grow border-t" />
        <span className="text-ink-muted mx-3 shrink-0 text-xs">
          or continue with email
        </span>
        <div className="border-hairline flex-grow border-t" />
      </div>
    </div>
  );
}
