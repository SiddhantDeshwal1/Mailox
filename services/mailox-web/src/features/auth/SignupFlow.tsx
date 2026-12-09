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
  ShieldAlert,
  User,
} from "lucide-react";
import { OtpVerificationForm } from "@/features/auth/OtpVerificationForm";
import { SocialAuthButtons } from "@/features/auth/SocialAuthButtons";
import {
  ApiError,
  DEFAULT_AUTH_CAPABILITIES,
  fetchAuthCapabilities,
  startSignup,
} from "@/lib/apiClient";
import type { AuthCapabilities } from "@/lib/auth/types";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;

export interface SignupFlowProps {
  initialCapabilities?: AuthCapabilities;
  initialCooldownSeconds?: number;
  onOAuthNavigate?: (url: string) => void;
  embedded?: boolean;
  onSwitchToLogin?: () => void;
}

export function SignupFlow({
  initialCapabilities,
  initialCooldownSeconds = 60,
  onOAuthNavigate,
  embedded = false,
  onSwitchToLogin,
}: SignupFlowProps) {
  const router = useRouter();
  const [capabilities, setCapabilities] = useState<AuthCapabilities>(
    initialCapabilities ?? DEFAULT_AUTH_CAPABILITIES
  );
  const [isLoadingCapabilities, setIsLoadingCapabilities] =
    useState(!initialCapabilities);
  const [step, setStep] = useState<"form" | "otp">("form");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pendingEmail, setPendingEmail] = useState("");
  const [otpCooldownSeconds, setOtpCooldownSeconds] = useState(
    initialCooldownSeconds
  );

  useEffect(() => {
    if (initialCapabilities) {
      setCapabilities(initialCapabilities);
      setIsLoadingCapabilities(false);
      return;
    }

    let cancelled = false;
    void fetchAuthCapabilities().then((resolved) => {
      if (!cancelled) {
        setCapabilities(resolved);
        setIsLoadingCapabilities(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [initialCapabilities]);

  async function handleStartSignup(event: FormEvent<HTMLFormElement>) {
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
      password.length < MIN_PASSWORD_LENGTH
        ? `Password must be at least ${MIN_PASSWORD_LENGTH} characters`
        : null;
    const nextConfirmError =
      confirmPassword !== password ? "Passwords do not match" : null;

    setEmailError(nextEmailError);
    setPasswordError(nextPasswordError);
    setConfirmError(nextConfirmError);

    if (nextEmailError || nextPasswordError || nextConfirmError) {
      return;
    }

    const trimmedName = fullName.trim();
    setIsSubmitting(true);
    try {
      const response = await startSignup({
        email: trimmedEmail,
        password,
        ...(trimmedName ? { name: trimmedName } : {}),
      });

      setPendingEmail(trimmedEmail);
      setOtpCooldownSeconds(
        typeof response.resend_cooldown_seconds === "number" &&
          response.resend_cooldown_seconds > 0
          ? response.resend_cooldown_seconds
          : initialCooldownSeconds
      );
      setStep("otp");
    } catch (error) {
      if (error instanceof ApiError) {
        setServerError(error.message);
      } else {
        setServerError(
          "Unable to reach the registration service. Please try again."
        );
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  if (isLoadingCapabilities) {
    return (
      <div
        role="status"
        className="text-ink-secondary flex items-center justify-center gap-2 py-8 text-sm"
      >
        <Loader2
          className="text-accent h-4 w-4 animate-spin"
          strokeWidth={1.5}
          aria-hidden="true"
        />
        <span>Checking registration availability...</span>
      </div>
    );
  }

  if (!capabilities.email_signup_enabled) {
    return (
      <div className="space-y-5">
        <SocialAuthButtons
          capabilities={capabilities}
          mode="signup"
          onNavigate={onOAuthNavigate}
        />

        <div className="border-hairline bg-paper rounded-lg border p-4">
          <div className="flex items-start gap-3">
            <ShieldAlert
              className="text-ink-muted mt-0.5 h-4 w-4 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <div className="space-y-1.5 text-xs leading-relaxed">
              <p className="text-ink font-medium">
                Email registration is currently unavailable
              </p>
              <p className="text-ink-secondary">
                Self-service email sign-up is disabled for this Mailox
                workspace. Sign in with an existing account or an enabled
                identity provider.
              </p>
            </div>
          </div>
        </div>

        {onSwitchToLogin ? (
          <button
            type="button"
            onClick={onSwitchToLogin}
            className="bg-accent hover:bg-accent-hover focus-visible:ring-accent inline-flex h-10 w-full items-center justify-center rounded-lg px-4 text-sm font-medium text-white transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
          >
            Back to sign in
          </button>
        ) : (
          <Link
            href="/login"
            className="bg-accent hover:bg-accent-hover focus-visible:ring-accent inline-flex h-10 w-full items-center justify-center rounded-lg px-4 text-sm font-medium text-white transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
          >
            Back to sign in
          </Link>
        )}
      </div>
    );
  }

  if (step === "otp") {
    return (
      <OtpVerificationForm
        email={pendingEmail}
        initialCooldownSeconds={otpCooldownSeconds}
        onBack={() => {
          setStep("form");
          setServerError(null);
        }}
        onVerified={() => {
          router.replace("/inbox");
        }}
      />
    );
  }

  return (
    <div className="space-y-5">
      <SocialAuthButtons
        capabilities={capabilities}
        disabled={isSubmitting}
        mode="signup"
        onNavigate={onOAuthNavigate}
      />

      <form
        onSubmit={handleStartSignup}
        noValidate
        aria-busy={isSubmitting}
        className="space-y-4"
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
            htmlFor="signup-name"
            className="text-ink flex items-center justify-between text-sm font-medium"
          >
            <span>Full name</span>
            <span className="text-ink-muted text-xs font-normal">Optional</span>
          </label>
          <div className="relative">
            <User
              className="text-ink-muted pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <input
              id="signup-name"
              name="name"
              type="text"
              autoComplete="name"
              value={fullName}
              onChange={(event) => setFullName(event.target.value)}
              placeholder="Alex Mercer"
              disabled={isSubmitting}
              className="border-hairline-strong focus:border-accent focus:ring-accent/15 bg-card text-ink placeholder:text-ink-muted disabled:bg-raised/60 h-10 w-full rounded-lg border pr-3 pl-10 text-sm transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus:ring-2 focus:outline-none disabled:cursor-not-allowed"
            />
          </div>
        </div>

        <div className="space-y-2">
          <label
            htmlFor="signup-email"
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
              id="signup-email"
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
              placeholder="alex@example.com"
              aria-invalid={Boolean(emailError)}
              aria-describedby={emailError ? "signup-email-error" : undefined}
              disabled={isSubmitting}
              className={`bg-card text-ink placeholder:text-ink-muted disabled:bg-raised/60 h-10 w-full rounded-lg border pr-3 pl-10 text-sm transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus:ring-2 focus:outline-none disabled:cursor-not-allowed ${
                emailError
                  ? "border-negative focus:border-negative focus:ring-negative/15"
                  : "border-hairline-strong focus:border-accent focus:ring-accent/15"
              }`}
            />
          </div>
          {emailError ? (
            <p
              id="signup-email-error"
              className="text-negative text-xs font-medium"
            >
              {emailError}
            </p>
          ) : null}
        </div>

        <div className="space-y-2">
          <label
            htmlFor="signup-password"
            className="text-ink block text-sm font-medium"
          >
            Password
          </label>
          <div className="relative">
            <Lock
              className="text-ink-muted pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <input
              id="signup-password"
              name="password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                if (passwordError) {
                  setPasswordError(null);
                }
              }}
              placeholder="Minimum 8 characters"
              aria-invalid={Boolean(passwordError)}
              aria-describedby={
                passwordError ? "signup-password-error" : undefined
              }
              disabled={isSubmitting}
              className={`bg-card text-ink placeholder:text-ink-muted disabled:bg-raised/60 h-10 w-full rounded-lg border pr-3 pl-10 text-sm transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus:ring-2 focus:outline-none disabled:cursor-not-allowed ${
                passwordError
                  ? "border-negative focus:border-negative focus:ring-negative/15"
                  : "border-hairline-strong focus:border-accent focus:ring-accent/15"
              }`}
            />
          </div>
          {passwordError ? (
            <p
              id="signup-password-error"
              className="text-negative text-xs font-medium"
            >
              {passwordError}
            </p>
          ) : null}
        </div>

        <div className="space-y-2">
          <label
            htmlFor="signup-confirm-password"
            className="text-ink block text-sm font-medium"
          >
            Confirm password
          </label>
          <div className="relative">
            <Lock
              className="text-ink-muted pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <input
              id="signup-confirm-password"
              name="confirmPassword"
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(event) => {
                setConfirmPassword(event.target.value);
                if (confirmError) {
                  setConfirmError(null);
                }
              }}
              placeholder="Re-enter your password"
              aria-invalid={Boolean(confirmError)}
              aria-describedby={
                confirmError ? "signup-confirm-error" : undefined
              }
              disabled={isSubmitting}
              className={`bg-card text-ink placeholder:text-ink-muted disabled:bg-raised/60 h-10 w-full rounded-lg border pr-3 pl-10 text-sm transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus:ring-2 focus:outline-none disabled:cursor-not-allowed ${
                confirmError
                  ? "border-negative focus:border-negative focus:ring-negative/15"
                  : "border-hairline-strong focus:border-accent focus:ring-accent/15"
              }`}
            />
          </div>
          {confirmError ? (
            <p
              id="signup-confirm-error"
              className="text-negative text-xs font-medium"
            >
              {confirmError}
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
              <span>Sending verification code...</span>
            </>
          ) : (
            <>
              <span>Create account</span>
              <ArrowRight
                className="h-4 w-4"
                strokeWidth={1.5}
                aria-hidden="true"
              />
            </>
          )}
        </button>
      </form>

      {!embedded ? (
        <div className="border-hairline bg-paper flex items-center justify-between gap-3 rounded-lg border px-4 py-3 text-xs">
          <span className="text-ink-secondary">Already have an account?</span>
          {onSwitchToLogin ? (
            <button
              type="button"
              onClick={onSwitchToLogin}
              className="text-accent hover:text-accent-hover focus-visible:ring-accent rounded-md font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
            >
              Sign in
            </button>
          ) : (
            <Link
              href="/login"
              className="text-accent hover:text-accent-hover focus-visible:ring-accent rounded-md font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
            >
              Sign in
            </Link>
          )}
        </div>
      ) : null}
    </div>
  );
}
