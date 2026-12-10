"use client";

import { useEffect, useState, type FormEvent } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  KeyRound,
  Loader2,
  RotateCw,
} from "lucide-react";
import {
  ApiError,
  resendLoginOtp,
  resendSignupOtp,
  verifyLoginOtp,
  verifySignupOtp,
} from "@/lib/apiClient";

export interface OtpVerificationFormProps {
  mode?: "signup" | "login";
  email: string;
  challengeToken?: string;
  authMethod?: "password" | "google" | "github" | string;
  initialCooldownSeconds?: number;
  onBack: () => void;
  onVerified: () => void;
}

const OTP_PATTERN = /^\d{6}$/;

export function OtpVerificationForm({
  mode = "signup",
  email,
  challengeToken,
  authMethod,
  initialCooldownSeconds = 60,
  onBack,
  onVerified,
}: OtpVerificationFormProps) {
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [resendNotice, setResendNotice] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(
    Math.max(0, initialCooldownSeconds)
  );

  useEffect(() => {
    if (cooldownSeconds <= 0) {
      return;
    }

    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);

    return () => {
      window.clearInterval(timer);
    };
  }, [cooldownSeconds]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }

    setServerError(null);
    setResendNotice(null);

    const normalizedCode = code.trim();
    if (!OTP_PATTERN.test(normalizedCode)) {
      setCodeError("Please enter the 6-digit verification code");
      return;
    }
    setCodeError(null);

    setIsSubmitting(true);
    try {
      if (mode === "login") {
        if (!challengeToken) {
          setServerError(
            "Your sign-in verification session is missing or expired. Please sign in again."
          );
          return;
        }
        await verifyLoginOtp({
          challengeToken,
          code: normalizedCode,
        });
      } else {
        await verifySignupOtp({
          email,
          code: normalizedCode,
        });
      }
      onVerified();
    } catch (error) {
      if (error instanceof ApiError) {
        setServerError(error.message);
      } else {
        setServerError("Unable to verify code right now. Please try again.");
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleResend() {
    if (isResending || cooldownSeconds > 0) {
      return;
    }

    setServerError(null);
    setResendNotice(null);
    setIsResending(true);

    try {
      if (mode === "login" && !challengeToken) {
        setServerError(
          "Your sign-in verification session is missing or expired. Please sign in again."
        );
        return;
      }

      const response =
        mode === "login"
          ? await resendLoginOtp({ challengeToken: challengeToken! })
          : await resendSignupOtp({ email });
      const nextCooldown =
        typeof response.resend_cooldown_seconds === "number" &&
        response.resend_cooldown_seconds > 0
          ? response.resend_cooldown_seconds
          : 60;
      setCooldownSeconds(nextCooldown);
      setResendNotice("A new 6-digit verification code has been sent.");
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.retryAfterSeconds) {
          setCooldownSeconds(error.retryAfterSeconds);
        }
        setServerError(error.message);
      } else {
        setServerError("Unable to resend verification code right now.");
      }
    } finally {
      setIsResending(false);
    }
  }

  const otpInputId = mode === "login" ? "login-otp" : "signup-otp";
  const otpErrorId = mode === "login" ? "login-otp-error" : "signup-otp-error";

  return (
    <div className="space-y-5">
      <div className="border-hairline bg-paper rounded-lg border px-4 py-3 text-xs">
        <p className="text-ink-secondary">
          {mode === "login" ? (
            authMethod === "google" ? (
              <>
                Confirm Google sign-in: enter the 6-digit verification code sent
                to{" "}
                <span className="text-ink font-mono font-medium">{email}</span>.
              </>
            ) : (
              <>
                We sent a 6-digit sign-in code to{" "}
                <span className="text-ink font-mono font-medium">{email}</span>.
              </>
            )
          ) : (
            <>
              We sent a 6-digit verification code to{" "}
              <span className="text-ink font-mono font-medium">{email}</span>
            </>
          )}
        </p>
      </div>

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

      {resendNotice ? (
        <div
          role="status"
          className="border-positive/25 bg-positive/5 text-positive flex items-start gap-3 rounded-lg border px-4 py-3 text-sm"
        >
          <CheckCircle2
            className="text-positive mt-0.5 h-4 w-4 shrink-0"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span>{resendNotice}</span>
        </div>
      ) : null}

      <form
        onSubmit={handleSubmit}
        noValidate
        aria-busy={isSubmitting}
        className="space-y-4"
      >
        <div className="space-y-2">
          <label
            htmlFor={otpInputId}
            className="text-ink block text-sm font-medium"
          >
            Verification code
          </label>
          <div className="relative">
            <KeyRound
              className="text-ink-muted pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <input
              id={otpInputId}
              name="code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(event) => {
                const digitsOnly = event.target.value
                  .replace(/\D/g, "")
                  .slice(0, 6);
                setCode(digitsOnly);
                if (codeError) {
                  setCodeError(null);
                }
              }}
              placeholder="000000"
              aria-invalid={Boolean(codeError)}
              aria-describedby={codeError ? otpErrorId : undefined}
              disabled={isSubmitting}
              className={`bg-card text-ink placeholder:text-ink-muted disabled:bg-raised/60 h-11 w-full rounded-lg border pr-4 pl-10 text-center font-mono text-lg tracking-[0.35em] tabular-nums transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus:ring-2 focus:outline-none disabled:cursor-not-allowed ${
                codeError
                  ? "border-negative focus:border-negative focus:ring-negative/15"
                  : "border-hairline-strong focus:border-accent focus:ring-accent/15"
              }`}
            />
          </div>
          {codeError ? (
            <p id={otpErrorId} className="text-negative text-xs font-medium">
              {codeError}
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
              <span>Verifying code...</span>
            </>
          ) : (
            <>
              <span>Verify &amp; open inbox</span>
              <ArrowRight
                className="h-4 w-4"
                strokeWidth={1.5}
                aria-hidden="true"
              />
            </>
          )}
        </button>
      </form>

      <div className="border-hairline flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        <button
          type="button"
          onClick={onBack}
          disabled={isSubmitting || isResending}
          className="text-ink-secondary hover:text-ink focus-visible:ring-accent inline-flex items-center gap-1.5 rounded-md text-xs font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60"
        >
          <ArrowLeft
            className="h-3.5 w-3.5"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span>
            {mode === "login" ? "Back to sign in" : "Use another email"}
          </span>
        </button>

        <button
          type="button"
          onClick={handleResend}
          disabled={isResending || cooldownSeconds > 0}
          className="border-hairline bg-paper text-ink-secondary hover:border-hairline-strong hover:bg-raised hover:text-ink focus-visible:ring-accent inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-xs font-medium tabular-nums transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isResending ? (
            <>
              <Loader2
                className="h-3.5 w-3.5 animate-spin"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span>Sending...</span>
            </>
          ) : cooldownSeconds > 0 ? (
            <span>Resend code in {cooldownSeconds}s</span>
          ) : (
            <>
              <RotateCw
                className="h-3.5 w-3.5"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span>Resend code</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
}
