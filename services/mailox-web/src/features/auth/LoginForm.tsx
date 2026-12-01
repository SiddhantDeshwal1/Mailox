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
        ? "Please enter a valid email address."
        : null;
    const nextPasswordError =
      password.length === 0 ? "Please enter your password." : null;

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
          className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-3 text-sm text-red-800"
        >
          <AlertCircle
            className="mt-0.5 h-4 w-4 shrink-0 text-red-600"
            aria-hidden="true"
          />
          <span>{serverError}</span>
        </div>
      ) : null}

      <div className="space-y-1.5">
        <label
          htmlFor="login-email"
          className="block text-sm font-medium text-zinc-800"
        >
          Email address
        </label>
        <div className="relative">
          <Mail
            className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-stone-400"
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
            className={`w-full rounded-lg border bg-white py-2.5 pr-3.5 pl-10 text-sm text-zinc-900 transition-colors placeholder:text-stone-400 focus:ring-2 focus:outline-none disabled:cursor-not-allowed disabled:bg-stone-50 disabled:text-stone-500 ${
              emailError
                ? "border-red-400 focus:border-red-500 focus:ring-red-200"
                : "border-stone-300 focus:border-teal-600 focus:ring-teal-600/20"
            }`}
          />
        </div>
        {emailError ? (
          <p
            id="login-email-error"
            className="text-xs font-medium text-red-700"
          >
            {emailError}
          </p>
        ) : null}
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="login-password"
            className="block text-sm font-medium text-zinc-800"
          >
            Password
          </label>
          <button
            type="button"
            disabled
            aria-disabled="true"
            title="Password reset is currently unavailable"
            className="cursor-not-allowed text-xs font-medium text-stone-400"
          >
            Forgot password?
          </button>
        </div>
        <div className="relative">
          <Lock
            className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-stone-400"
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
            className={`w-full rounded-lg border bg-white py-2.5 pr-3.5 pl-10 text-sm text-zinc-900 transition-colors placeholder:text-stone-400 focus:ring-2 focus:outline-none disabled:cursor-not-allowed disabled:bg-stone-50 disabled:text-stone-500 ${
              passwordError
                ? "border-red-400 focus:border-red-500 focus:ring-red-200"
                : "border-stone-300 focus:border-teal-600 focus:ring-teal-600/20"
            }`}
          />
        </div>
        {passwordError ? (
          <p
            id="login-password-error"
            className="text-xs font-medium text-red-700"
          >
            {passwordError}
          </p>
        ) : null}
      </div>

      <button
        type="submit"
        disabled={isSubmitting}
        className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-teal-800 focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:bg-teal-700/70"
      >
        {isSubmitting ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>Signing in...</span>
          </>
        ) : (
          <>
            <span>Sign in</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </>
        )}
      </button>

      <div className="rounded-xl border border-stone-200 bg-stone-50/80 p-3.5">
        <div className="flex items-start gap-2.5">
          <ShieldCheck
            className="mt-0.5 h-4 w-4 shrink-0 text-teal-700"
            aria-hidden="true"
          />
          <div className="space-y-2 text-xs leading-relaxed text-zinc-600">
            <p className="font-medium text-zinc-800">
              New account registration and password reset are currently
              unavailable.
            </p>
            <p>
              Sign in with a provisioned demo account to access your Mailox
              inbox.
            </p>
            <div>
              <button
                type="button"
                disabled
                aria-disabled="true"
                className="cursor-not-allowed rounded-md border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-stone-400"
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
