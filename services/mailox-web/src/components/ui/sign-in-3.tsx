"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowLeft,
  EyeIcon,
  EyeOffIcon,
  Loader2,
  ShieldCheck,
  StarIcon,
  UserIcon,
} from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { FancyButton } from "@/components/ui/fancy-button";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/components/ui/sign-in-3-utils/avatar";
import { Button } from "@/components/ui/sign-in-3-utils/button";
import { Checkbox } from "@/components/ui/sign-in-3-utils/checkbox";
import {
  Field,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/sign-in-3-utils/field";
import { Icons } from "@/components/ui/sign-in-3-utils/icons";
import { Input } from "@/components/ui/sign-in-3-utils/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/sign-in-3-utils/input-group";
import type { AuthCapabilities, OAuthProvider } from "@/lib/auth/types";

export interface SignInProps {
  mode: "login" | "signup";
  onModeChange: (mode: "login" | "signup") => void;
  email: string;
  onEmailChange: (value: string) => void;
  password: string;
  onPasswordChange: (value: string) => void;
  emailError: string | null;
  passwordError: string | null;
  serverError: string | null;
  oauthError: string | null;
  isSubmitting: boolean;
  capabilities: AuthCapabilities;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onOAuthStart: (provider: OAuthProvider) => void;
  signupSlot?: ReactNode;
  otpSlot?: ReactNode;
}

export function SignIn({
  mode,
  onModeChange,
  email,
  onEmailChange,
  password,
  onPasswordChange,
  emailError,
  passwordError,
  serverError,
  oauthError,
  isSubmitting,
  capabilities,
  onSubmit,
  onOAuthStart,
  signupSlot,
  otpSlot,
}: SignInProps) {
  const [showPassword, setShowPassword] = useState(false);
  const [keepLoggedIn, setKeepLoggedIn] = useState(true);

  const hasOAuth =
    capabilities.google_oauth_enabled || capabilities.github_oauth_enabled;

  return (
    <main
      aria-label="Sign in"
      className="style-nova bg-background text-foreground grid min-h-svh w-full grid-cols-1 lg:grid-cols-2 lg:p-2"
    >
      <section className="flex flex-col px-4 py-6 sm:px-8">
        <div className="flex items-center justify-between gap-4">
          <Link
            href="/"
            className="focus-visible:ring-ring inline-flex items-center rounded-md focus-visible:ring-2 focus-visible:outline-none"
          >
            <BrandLogo size="md" />
          </Link>
          <Link
            href="/"
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring transition-liquid inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm font-medium focus-visible:ring-2 focus-visible:outline-none"
          >
            <ArrowLeft className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
            <span>Back to home</span>
          </Link>
        </div>

        <div className="flex flex-1 flex-col items-center justify-center py-8">
          <div className="animate-liquid-page w-full max-w-sm space-y-6">
            <div className="flex flex-col items-center space-y-2 text-center">
              <div
                className="relative mb-1 flex size-14 items-center justify-center rounded-full"
                style={{
                  background:
                    "radial-gradient(circle, color-mix(in oklab, var(--color-primary) 16%, transparent) 0%, color-mix(in oklab, var(--color-primary) 4%, transparent) 68%, transparent 100%)",
                }}
              >
                <div className="bg-card border-border flex size-10 items-center justify-center rounded-full border shadow-xs">
                  <UserIcon
                    className="text-primary size-5"
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                </div>
              </div>

              <h1 className="font-serif text-2xl font-normal tracking-[-0.02em] sm:text-3xl">
                {mode === "signup"
                  ? "Create your account"
                  : "Sign in to your account"}
              </h1>
              <p className="text-muted-foreground text-sm">
                {mode === "signup"
                  ? "Enter your details to get started."
                  : "Enter your details to sign in."}
              </p>
            </div>

            <div
              role="tablist"
              aria-label="Authentication mode"
              className="border-border bg-muted grid grid-cols-2 gap-1 rounded-xl border p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mode === "login"}
                onClick={() => onModeChange("login")}
                className={`focus-visible:ring-ring transition-liquid rounded-lg px-3 py-1.5 text-sm font-medium focus-visible:ring-2 focus-visible:outline-none ${
                  mode === "login"
                    ? "bg-card text-foreground border-border border shadow-xs"
                    : "text-muted-foreground hover:text-foreground border border-transparent"
                }`}
              >
                Sign in
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "signup"}
                onClick={() => onModeChange("signup")}
                className={`focus-visible:ring-ring transition-liquid rounded-lg px-3 py-1.5 text-sm font-medium focus-visible:ring-2 focus-visible:outline-none ${
                  mode === "signup"
                    ? "bg-card text-foreground border-border border shadow-xs"
                    : "text-muted-foreground hover:text-foreground border border-transparent"
                }`}
              >
                Sign up
              </button>
            </div>

            {mode === "signup" ? (
              signupSlot
            ) : otpSlot ? (
              otpSlot
            ) : (
              <div className="space-y-5">
                {oauthError ? (
                  <div
                    role="alert"
                    className="border-destructive/25 bg-destructive/5 text-destructive flex items-start gap-3 rounded-lg border px-4 py-3 text-sm"
                  >
                    <AlertCircle
                      className="text-destructive mt-0.5 h-4 w-4 shrink-0"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                    <span>{oauthError}</span>
                  </div>
                ) : null}

                {serverError ? (
                  <div
                    role="alert"
                    className="border-destructive/25 bg-destructive/5 text-destructive flex items-start gap-3 rounded-lg border px-4 py-3 text-sm"
                  >
                    <AlertCircle
                      className="text-destructive mt-0.5 h-4 w-4 shrink-0"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                    <span>{serverError}</span>
                  </div>
                ) : null}

                <form
                  onSubmit={onSubmit}
                  noValidate
                  aria-busy={isSubmitting}
                  className="space-y-4"
                >
                  <FieldGroup>
                    <Field>
                      <FieldLabel htmlFor="login-email">
                        Email address
                      </FieldLabel>
                      <Input
                        id="login-email"
                        name="email"
                        type="email"
                        autoComplete="email"
                        value={email}
                        onChange={(event) => onEmailChange(event.target.value)}
                        placeholder="alex@mailox.me"
                        aria-invalid={Boolean(emailError)}
                        aria-describedby={
                          emailError ? "login-email-error" : undefined
                        }
                        disabled={isSubmitting}
                        className="h-10"
                      />
                      {emailError ? (
                        <p
                          id="login-email-error"
                          className="text-destructive text-xs font-medium"
                        >
                          {emailError}
                        </p>
                      ) : null}
                    </Field>

                    <Field>
                      <FieldLabel htmlFor="login-password">Password</FieldLabel>
                      <InputGroup className="h-10">
                        <InputGroupInput
                          id="login-password"
                          name="password"
                          type={showPassword ? "text" : "password"}
                          autoComplete="current-password"
                          value={password}
                          onChange={(event) =>
                            onPasswordChange(event.target.value)
                          }
                          placeholder="Enter your password"
                          aria-invalid={Boolean(passwordError)}
                          aria-describedby={
                            passwordError ? "login-password-error" : undefined
                          }
                          disabled={isSubmitting}
                        />
                        <InputGroupAddon align="inline-end">
                          <InputGroupButton
                            size="icon-xs"
                            disabled={isSubmitting}
                            aria-label={
                              showPassword ? "Hide secret" : "Reveal secret"
                            }
                            aria-pressed={showPassword}
                            onClick={() => setShowPassword((prev) => !prev)}
                          >
                            {showPassword ? (
                              <EyeOffIcon
                                className="size-4"
                                strokeWidth={2}
                                aria-hidden="true"
                              />
                            ) : (
                              <EyeIcon
                                className="size-4"
                                strokeWidth={2}
                                aria-hidden="true"
                              />
                            )}
                          </InputGroupButton>
                        </InputGroupAddon>
                      </InputGroup>
                      {passwordError ? (
                        <p
                          id="login-password-error"
                          className="text-destructive text-xs font-medium"
                        >
                          {passwordError}
                        </p>
                      ) : null}
                    </Field>
                  </FieldGroup>

                  <div className="flex items-center gap-2">
                    <Checkbox
                      id="login-remember"
                      checked={keepLoggedIn}
                      onCheckedChange={(checked) =>
                        setKeepLoggedIn(Boolean(checked))
                      }
                      disabled={isSubmitting}
                    />
                    <label
                      htmlFor="login-remember"
                      className="text-muted-foreground cursor-pointer text-sm select-none"
                    >
                      Keep me logged in
                    </label>
                  </div>

                  <FancyButton
                    type="submit"
                    size="lg"
                    disabled={isSubmitting}
                    className="w-full"
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2
                          className="size-4 animate-spin"
                          strokeWidth={2}
                          aria-hidden="true"
                        />
                        <span>Signing in...</span>
                      </>
                    ) : (
                      <span>Sign in</span>
                    )}
                  </FancyButton>
                </form>

                {hasOAuth ? (
                  <div className="space-y-4">
                    <div className="relative flex items-center py-0.5">
                      <div className="border-border flex-grow border-t" />
                      <span className="text-muted-foreground mx-3 shrink-0 text-xs">
                        or continue with
                      </span>
                      <div className="border-border flex-grow border-t" />
                    </div>

                    <div className="grid grid-cols-1 gap-2.5">
                      {capabilities.google_oauth_enabled ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="lg"
                          disabled={isSubmitting}
                          onClick={() => onOAuthStart("google")}
                          className="w-full"
                        >
                          <Icons.Google className="size-4" />
                          <span>Continue with Google</span>
                        </Button>
                      ) : null}

                      {capabilities.github_oauth_enabled ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="lg"
                          disabled={isSubmitting}
                          onClick={() => onOAuthStart("github")}
                          className="w-full"
                        >
                          <Icons.GitHub className="size-4" />
                          <span>Continue with GitHub</span>
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {capabilities.email_signup_enabled ? (
                  <p className="text-muted-foreground text-center text-sm">
                    New to Mailox?{" "}
                    <Link
                      href="/signup"
                      className="text-primary hover:text-accent-hover focus-visible:ring-ring transition-liquid rounded-sm font-medium underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:outline-none"
                    >
                      Create an account
                    </Link>
                  </p>
                ) : (
                  <div className="border-border bg-card rounded-xl border p-4">
                    <div className="flex items-start gap-3">
                      <ShieldCheck
                        className="text-muted-foreground mt-0.5 h-4 w-4 shrink-0"
                        strokeWidth={2}
                        aria-hidden="true"
                      />
                      <div className="text-muted-foreground space-y-1 text-xs leading-relaxed">
                        <p className="text-foreground font-medium">
                          New email registration is currently disabled
                        </p>
                        <p>
                          Sign in with an existing workspace account to access
                          your Mailox inbox.
                        </p>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </section>

      <div
        aria-hidden="true"
        className="bg-muted relative flex flex-col justify-between overflow-hidden rounded-4xl p-12 max-lg:hidden"
        style={{
          backgroundImage:
            "radial-gradient(circle at 82% 16%, color-mix(in oklab, var(--color-primary) 18%, transparent) 0%, transparent 55%), radial-gradient(circle at 18% 84%, color-mix(in oklab, var(--color-primary) 10%, transparent) 0%, transparent 50%), linear-gradient(155deg, var(--color-card) 0%, var(--color-muted) 100%)",
        }}
      >
        <div className="flex items-center justify-between">
          <span className="border-border bg-card/80 text-muted-foreground inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-medium backdrop-blur-xs">
            <span className="bg-primary size-1.5 rounded-full" />
            Calm, sorted email
          </span>
        </div>

        <div className="max-w-lg space-y-6">
          <div className="flex items-center gap-1">
            {Array.from({ length: 5 }).map((_, index) => (
              <StarIcon
                key={index}
                className="text-primary fill-primary size-4"
                strokeWidth={2}
              />
            ))}
          </div>

          <blockquote className="text-foreground font-serif text-2xl leading-snug font-normal tracking-[-0.015em] xl:text-3xl">
            &ldquo;Mailox turned my morning inbox check from twenty minutes of
            sorting clutter into two minutes of reading what actually
            matters.&rdquo;
          </blockquote>

          <div className="flex items-center gap-3.5 pt-2">
            <Avatar size="lg" className="border-border border">
              <AvatarImage src="/images/feature-focus.jpg" alt="" />
              <AvatarFallback>EC</AvatarFallback>
            </Avatar>
            <div>
              <p className="text-foreground text-sm font-medium">Elena Chen</p>
              <p className="text-muted-foreground text-xs">
                Product Designer, Northstar Studio
              </p>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
