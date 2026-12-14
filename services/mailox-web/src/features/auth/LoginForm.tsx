"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { SignIn } from "@/components/ui/sign-in-3";
import { OtpVerificationForm } from "@/features/auth/OtpVerificationForm";
import { SignupFlow } from "@/features/auth/SignupFlow";
import {
  ApiError,
  DEFAULT_AUTH_CAPABILITIES,
  fetchAuthCapabilities,
  formatOAuthErrorMessage,
  loginWithPassword,
} from "@/lib/apiClient";
import type {
  AuthCapabilities,
  LoginOtpChallenge,
  OAuthProvider,
} from "@/lib/auth/types";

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

  function handleModeChange(nextMode: "login" | "signup") {
    setMode(nextMode);
    if (nextMode === "signup") {
      setPendingOtp(null);
    }
  }

  function handleOAuthStart(provider: OAuthProvider) {
    const startUrl = `/api/v1/auth/oauth/${provider}/start`;
    if (onOAuthNavigate) {
      onOAuthNavigate(startUrl);
      return;
    }
    window.location.assign(startUrl);
  }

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
    <SignIn
      mode={mode}
      onModeChange={handleModeChange}
      email={email}
      onEmailChange={(value) => {
        setEmail(value);
        if (emailError) {
          setEmailError(null);
        }
      }}
      password={password}
      onPasswordChange={(value) => {
        setPassword(value);
        if (passwordError) {
          setPasswordError(null);
        }
      }}
      emailError={emailError}
      passwordError={passwordError}
      serverError={serverError}
      oauthError={mappedOAuthError}
      isSubmitting={isSubmitting}
      capabilities={capabilities}
      onSubmit={handleSubmit}
      onOAuthStart={handleOAuthStart}
      signupSlot={
        <SignupFlow
          embedded
          initialCapabilities={capabilities}
          onOAuthNavigate={onOAuthNavigate}
          onSwitchToLogin={() => setMode("login")}
        />
      }
      otpSlot={
        pendingOtp ? (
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
        ) : null
      }
    />
  );
}

export default LoginForm;
