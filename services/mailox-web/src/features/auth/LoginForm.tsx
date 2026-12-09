"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowRight,
  Loader2,
  Lock,
  Mail,
  ShieldCheck,
} from "lucide-react";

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
}

export function LoginForm({ nextPath }: LoginFormProps) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }

    setServerError(null);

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
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: trimmedEmail,
          password,
        }),
      });

      let payload: { error?: unknown } | null = null;
      try {
        payload = (await response.json()) as { error?: unknown };
      } catch {
        payload = null;
      }

      if (!response.ok) {
        const message =
          payload &&
          typeof payload.error === "string" &&
          payload.error.trim().length > 0
            ? payload.error
            : "Invalid email or password.";
        setServerError(message);
        return;
      }

      const target = sanitizeNextPath(nextPath);
      router.replace(target);
      router.refresh();
    } catch {
      setServerError(
        "Unable to reach the authentication service. Please try again."
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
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
            placeholder="alex@mailox.local"
            aria-invalid={Boolean(emailError)}
            aria-describedby={emailError ? "login-email-error" : undefined}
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
          <button
            type="button"
            disabled
            aria-disabled="true"
            title="Password reset is currently unavailable"
            className="text-ink-muted cursor-not-allowed text-xs font-medium"
          >
            Forgot password?
          </button>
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

      <div className="border-hairline bg-paper rounded-lg border p-4">
        <div className="flex items-start gap-3">
          <ShieldCheck
            className="text-ink-muted mt-0.5 h-4 w-4 shrink-0"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <div className="text-ink-secondary space-y-2 text-xs leading-relaxed">
            <p className="text-ink font-medium">
              New account registration and password reset are currently
              unavailable
            </p>
            <p>
              Sign in with a provisioned demo account to access your Mailox
              inbox
            </p>
            <div>
              <button
                type="button"
                disabled
                aria-disabled="true"
                className="border-hairline bg-card text-ink-muted cursor-not-allowed rounded-md border px-3 py-1 text-xs font-medium"
              >
                Create account
              </button>
            </div>
          </div>
        </div>
      </div>
    </form>
  );
}

export default LoginForm;
