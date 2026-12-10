"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowRight,
  Loader2,
  Lock,
  Mail,
  ShieldCheck,
  UserPlus,
} from "lucide-react";
import { OtpVerificationForm } from "@/features/auth/OtpVerificationForm";
import { SignupFlow } from "@/features/auth/SignupFlow";
import { SocialAuthButtons } from "@/features/auth/SocialAuthButtons";
import {
  ApiError,
  DEFAULT_AUTH_CAPABILITIES,
  fetchAuthCapabilities,
  formatOAuthErrorMessage,
  loginWithPassword,
} from "@/lib/apiClient";
import type { AuthCapabilities, LoginOtpChallenge } from "@/lib/auth/types";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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

export interface LoginFormProps {
  nextPath?: string;
  initialCapabilities?: AuthCapabilities;
  initialMode?: "login" | "signup";
  oauthError?: string | null;
  onOAuthNavigate?: (url: string) => void;
}

export function LoginForm({
  nextPath,
  initialCapabilities,
  initialMode = "login",
  oauthError,
  onOAuthNavigate,
}: LoginFormProps) {
  const router = useRouter();
  const [mode, setMode] = useState<"login" | "signup">(initialMode);
  const [capabilities, setCapabilities] = useState<AuthCapabilities>(
    initialCapabilities ?? DEFAULT_AUTH_CAPABILITIES
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [oauthErrorDismissed, setOauthErrorDismissed] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pendingOtp, setPendingOtp] = useState<LoginOtpChallenge | null>(null);

  const mappedOAuthError = !oauthErrorDismissed
    ? formatOAuthErrorMessage(oauthError)
    : null;

  useEffect(() => {
    if (initialCapabilities) {
      return;
    }

    let cancelled = false;
    void fetchAuthCapabilities().then((resolved) => {
      if (!cancelled) {
        setCapabilities(resolved);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [initialCapabilities]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }

    setServerError(null);
    setOauthErrorDismissed(true);

    const trimmedEmail = email.trim();
    const nextEmailError =
      !trimmedEmail || !EMAIL_PATTERN.test(trimmedEmail)
        ? "Please enter a valid email address"
        : null;
    const nextPasswordError =
      password.length === 0 ? "Please enter your password" : null;

    setEmailError(nextEmailError);
    setPasswordError(nextPasswordError);

    if (nextEmailError || nextPasswordError) {
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await loginWithPassword({
        email: trimmedEmail,
        password,
      });

      if (result.status === "otp_required") {
        setPendingOtp(result);
        return;
      }

      const target = sanitizeNextPath(nextPath);
      router.replace(target);
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.status === 429) {
          const retryHint = error.retryAfterSeconds
            ? ` Retry in ${error.retryAfterSeconds}s.`
            : "";
          const baseMessage = error.message.trim();
          setServerError(
            baseMessage.toLowerCase().includes("retry") ||
              baseMessage.toLowerCase().includes("wait")
              ? baseMessage
              : `${baseMessage}${retryHint}`
          );
        } else {
          setServerError(error.message);
        }
      } else {
        setServerError(
          "Unable to reach the authentication service. Please try again."
        );
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="space-y-5">
      <div
        role="tablist"
        aria-label="Authentication mode"
        className="border-hairline bg-paper grid grid-cols-2 gap-1 rounded-lg border p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={mode === "login"}
          onClick={() => setMode("login")}
          className={`focus-visible:ring-accent rounded-md px-3 py-2 text-sm font-medium transition-all duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none ${
            mode === "login"
              ? "bg-card text-ink border-hairline border shadow-xs"
              : "text-ink-secondary hover:text-ink border border-transparent"
          }`}
        >
          Sign in
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "signup"}
          onClick={() => {
            setMode("signup");
            setPendingOtp(null);
          }}
          className={`focus-visible:ring-accent rounded-md px-3 py-2 text-sm font-medium transition-all duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none ${
            mode === "signup"
              ? "bg-card text-ink border-hairline border shadow-xs"
              : "text-ink-secondary hover:text-ink border border-transparent"
          }`}
        >
          Sign up
        </button>
      </div>

      {mode === "signup" ? (
        <SignupFlow
          embedded
          initialCapabilities={capabilities}
          onOAuthNavigate={onOAuthNavigate}
          onSwitchToLogin={() => setMode("login")}
        />
      ) : pendingOtp ? (
        <OtpVerificationForm
          mode="login"
          email={pendingOtp.email}
          challengeToken={pendingOtp.challengeToken}
          authMethod={pendingOtp.authMethod ?? "password"}
          initialCooldownSeconds={pendingOtp.resendCooldownSeconds}
          onBack={() => {
            setPendingOtp(null);
            setPassword("");
            setServerError(null);
          }}
          onVerified={() => router.replace(sanitizeNextPath(nextPath))}
        />
      ) : (
        <>
          <SocialAuthButtons
            capabilities={capabilities}
            disabled={isSubmitting}
            mode="login"
            onNavigate={onOAuthNavigate}
          />

          {mappedOAuthError ? (
            <div
              role="alert"
              className="border-negative/25 bg-negative/5 text-negative flex items-start gap-3 rounded-lg border px-4 py-3 text-sm"
            >
              <AlertCircle
                className="text-negative mt-0.5 h-4 w-4 shrink-0"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span>{mappedOAuthError}</span>
            </div>
          ) : null}

          <form
            onSubmit={handleSubmit}
            noValidate
            aria-busy={isSubmitting}
            className="space-y-5"
          >
            {serverError ? (
              <div
                role="alert"
                className="border-negative/25 bg-negative/5 text-negative flex items-start gap-3 rounded-lg border px-4 py-3 text-sm"
              >
                <AlertCircle
                  className="text-negative mt-0.5 h-4 w-4 shrink-0"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span>{serverError}</span>
              </div>
            ) : null}

            <div className="space-y-2">
              <label
                htmlFor="login-email"
                className="text-ink block text-sm font-medium"
              >
                Email address
              </label>
              <div className="relative">
                <Mail
                  className="text-ink-muted pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <input
                  id="login-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    if (emailError) {
                      setEmailError(null);
                    }
                  }}
                  placeholder="alex@mailox.me"
                  aria-invalid={Boolean(emailError)}
                  aria-describedby={
                    emailError ? "login-email-error" : undefined
                  }
                  disabled={isSubmitting}
                  className={`bg-card text-ink placeholder:text-ink-muted disabled:bg-raised/60 disabled:text-ink-muted h-10 w-full rounded-lg border pr-3 pl-10 text-sm transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus:ring-2 focus:outline-none disabled:cursor-not-allowed ${
                    emailError
                      ? "border-negative focus:border-negative focus:ring-negative/15"
                      : "border-hairline-strong focus:border-accent focus:ring-accent/15"
                  }`}
                />
              </div>
              {emailError ? (
                <p
                  id="login-email-error"
                  className="text-negative text-xs font-medium"
                >
                  {emailError}
                </p>
              ) : null}
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="login-password"
                  className="text-ink block text-sm font-medium"
                >
                  Password
                </label>
              </div>
              <div className="relative">
                <Lock
                  className="text-ink-muted pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <input
                  id="login-password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    if (passwordError) {
                      setPasswordError(null);
                    }
                  }}
                  placeholder="Enter your password"
                  aria-invalid={Boolean(passwordError)}
                  aria-describedby={
                    passwordError ? "login-password-error" : undefined
                  }
                  disabled={isSubmitting}
                  className={`bg-card text-ink placeholder:text-ink-muted disabled:bg-raised/60 disabled:text-ink-muted h-10 w-full rounded-lg border pr-3 pl-10 text-sm transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus:ring-2 focus:outline-none disabled:cursor-not-allowed ${
                    passwordError
                      ? "border-negative focus:border-negative focus:ring-negative/15"
                      : "border-hairline-strong focus:border-accent focus:ring-accent/15"
                  }`}
                />
              </div>
              {passwordError ? (
                <p
                  id="login-password-error"
                  className="text-negative text-xs font-medium"
                >
                  {passwordError}
                </p>
              ) : null}
            </div>

            <button
              type="submit"
              disabled={isSubmitting}
              className="bg-accent hover:bg-accent-hover focus-visible:ring-accent inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium text-white transition-[background-color,transform] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-70"
            >
              {isSubmitting ? (
                <>
                  <Loader2
                    className="h-4 w-4 animate-spin"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <span>Signing in...</span>
                </>
              ) : (
                <>
                  <span>Sign in</span>
                  <ArrowRight
                    className="h-4 w-4"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                </>
              )}
            </button>
          </form>

          {capabilities.email_signup_enabled ? (
            <div className="border-hairline bg-paper flex items-center justify-between gap-3 rounded-lg border px-4 py-3 text-xs">
              <span className="text-ink-secondary">New to Mailox?</span>
              <Link
                href="/signup"
                className="text-accent hover:text-accent-hover focus-visible:ring-accent inline-flex items-center gap-1.5 rounded-md font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
              >
                <UserPlus
                  className="h-3.5 w-3.5"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span>Create an account</span>
              </Link>
            </div>
          ) : (
            <div className="border-hairline bg-paper rounded-lg border p-4">
              <div className="flex items-start gap-3">
                <ShieldCheck
                  className="text-ink-muted mt-0.5 h-4 w-4 shrink-0"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <div className="text-ink-secondary space-y-1 text-xs leading-relaxed">
                  <p className="text-ink font-medium">
                    New email registration is currently disabled
                  </p>
                  <p>
                    Sign in with an existing workspace account to access your
                    Mailox inbox.
                  </p>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default LoginForm;
