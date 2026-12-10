"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertCircle, ArrowLeft, Loader2, ShieldAlert } from "lucide-react";
import { OtpVerificationForm } from "@/features/auth/OtpVerificationForm";
import { ApiError, exchangeOAuthCode } from "@/lib/apiClient";
import type { LoginOtpChallenge } from "@/lib/auth/types";

type CallbackState =
  | { kind: "loading"; providerLabel: string }
  | { kind: "collision"; providerLabel: string }
  | {
      kind: "otp_challenge";
      challenge: LoginOtpChallenge;
      providerLabel: string;
      nextPath: string;
    }
  | { kind: "error"; message: string };

function sanitizeNextPath(nextPath?: string | null): string {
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

function formatProviderLabel(provider: string | null): string {
  if (!provider) {
    return "OAuth";
  }
  const normalized = provider.trim().toLowerCase();
  if (normalized === "google") {
    return "Google";
  }
  if (normalized === "github") {
    return "GitHub";
  }
  return provider.trim();
}

export function OAuthCallbackClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const processedCodeRef = useRef<string | null>(null);

  const code = searchParams.get("code");
  const provider = searchParams.get("provider");
  const intent = searchParams.get("intent");
  const errorParam = searchParams.get("error");
  const errorDescription = searchParams.get("error_description");
  const nextPath = sanitizeNextPath(searchParams.get("next"));
  const providerLabel = formatProviderLabel(provider);

  const [state, setState] = useState<CallbackState>(() => {
    if (errorParam === "email_collision") {
      return { kind: "collision", providerLabel };
    }
    if (errorParam) {
      return {
        kind: "error",
        message:
          errorDescription ||
          `OAuth sign-in failed (${errorParam}). Please try again.`,
      };
    }
    if (!code || !provider) {
      return {
        kind: "error",
        message:
          "Missing OAuth exchange parameters. Please start sign-in again.",
      };
    }
    return { kind: "loading", providerLabel };
  });

  useEffect(() => {
    if (errorParam || !code || !provider) {
      return;
    }

    if (processedCodeRef.current === code) {
      return;
    }
    processedCodeRef.current = code;

    let cancelled = false;

    void exchangeOAuthCode({
      code,
      provider,
      intent,
    })
      .then((result) => {
        if (cancelled) {
          return;
        }

        const resolvedIntent = result.intent ?? intent;
        const resolvedProvider = result.provider || provider;

        if (result.otpChallenge) {
          setState({
            kind: "otp_challenge",
            challenge: result.otpChallenge,
            providerLabel: formatProviderLabel(resolvedProvider),
            nextPath,
          });
          return;
        }

        if (resolvedIntent === "link") {
          router.replace(
            `/settings?connected=${encodeURIComponent(resolvedProvider)}`
          );
          return;
        }

        router.replace(nextPath);
      })
      .catch((err) => {
        if (cancelled) {
          return;
        }

        if (err instanceof ApiError) {
          if (
            err.code === "email_collision" ||
            err.code === "EMAIL_COLLISION" ||
            err.status === 409
          ) {
            setState({ kind: "collision", providerLabel });
            return;
          }
          setState({ kind: "error", message: err.message });
          return;
        }

        setState({
          kind: "error",
          message: "Unable to complete OAuth sign-in. Please try again.",
        });
      });

    return () => {
      cancelled = true;
    };
  }, [code, provider, intent, errorParam, providerLabel, nextPath, router]);

  if (state.kind === "loading") {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex flex-col items-center justify-center space-y-4 py-6 text-center"
      >
        <Loader2
          className="text-accent h-6 w-6 animate-spin"
          strokeWidth={1.5}
          aria-hidden="true"
        />
        <div className="space-y-1">
          <h1 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
            Completing {state.providerLabel} sign-in
          </h1>
          <p className="text-ink-secondary text-sm">
            Exchanging one-time authorization code securely...
          </p>
        </div>
      </div>
    );
  }

  if (state.kind === "otp_challenge") {
    return (
      <div className="space-y-5">
        <div className="space-y-1.5">
          <h1 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
            Confirm {state.providerLabel} sign-in
          </h1>
          <p className="text-ink-secondary text-sm leading-relaxed">
            Enter the verification code sent to your email to finish signing in.
          </p>
        </div>

        <OtpVerificationForm
          mode="login"
          email={state.challenge.email}
          challengeToken={state.challenge.challengeToken}
          authMethod={state.challenge.provider ?? provider ?? "google"}
          initialCooldownSeconds={state.challenge.resendCooldownSeconds}
          onBack={() => router.replace("/login")}
          onVerified={() => router.replace(state.nextPath)}
        />
      </div>
    );
  }

  if (state.kind === "collision") {
    return (
      <div role="alert" className="space-y-5">
        <div className="flex items-start gap-3">
          <ShieldAlert
            className="text-negative mt-0.5 h-5 w-5 shrink-0"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <div className="space-y-2">
            <h1 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
              Account email already exists
            </h1>
            <p className="text-ink-secondary text-sm leading-relaxed">
              An account with this email address already exists using a
              different sign-in method. For your security, Mailox never
              automatically merges accounts across providers.
            </p>
            <p className="text-ink-secondary text-sm leading-relaxed">
              Sign in with your existing method first, then connect{" "}
              {state.providerLabel} from{" "}
              <span className="text-ink font-medium">Settings</span>.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-3 pt-1">
          <Link
            href="/login"
            className="bg-accent hover:bg-accent-hover focus-visible:ring-accent inline-flex h-10 items-center justify-center rounded-lg px-4 text-sm font-medium text-white transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
          >
            Sign in with existing account
          </Link>
          <Link
            href="/settings"
            className="border-hairline-strong bg-paper text-ink hover:bg-raised focus-visible:ring-accent inline-flex h-10 items-center justify-center rounded-lg border px-4 text-sm font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
          >
            Open Settings
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div role="alert" className="space-y-5">
      <div className="flex items-start gap-3">
        <AlertCircle
          className="text-negative mt-0.5 h-5 w-5 shrink-0"
          strokeWidth={1.5}
          aria-hidden="true"
        />
        <div className="space-y-2">
          <h1 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
            OAuth sign-in could not be completed
          </h1>
          <p className="text-ink-secondary text-sm leading-relaxed">
            {state.message}
          </p>
        </div>
      </div>

      <Link
        href="/login"
        className="border-hairline-strong bg-paper text-ink hover:bg-raised focus-visible:ring-accent inline-flex h-10 items-center gap-2 rounded-lg border px-4 text-sm font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
      >
        <ArrowLeft className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
        <span>Return to sign in</span>
      </Link>
    </div>
  );
}
