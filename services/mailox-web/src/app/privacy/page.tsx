import type { Metadata } from "next";
import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { LegalDocumentShell } from "@/components/LegalDocumentShell";
import {
  LEGAL_CONTACT_EMAIL,
  LEGAL_UPDATED_DATE,
  PRIVACY_SECTIONS,
  SITE_URL,
} from "@/lib/legal/documents";

export const metadata: Metadata = {
  title: "Privacy Policy | Mailox",
  description:
    "How Mailox handles account data, Google OAuth identity scopes, authentication cookies, one-time verification codes, and deletion requests.",
  alternates: {
    canonical: "/privacy",
  },
  openGraph: {
    title: "Privacy Policy | Mailox",
    description:
      "Privacy practices, Google OAuth scope disclosure, and session security details for Mailox (mailox.me).",
    url: `${SITE_URL}/privacy`,
    siteName: "Mailox",
    type: "article",
  },
  robots: {
    index: true,
    follow: true,
  },
};

export default function PrivacyPolicyPage() {
  return (
    <LegalDocumentShell
      title="Privacy Policy"
      lead="This Privacy Policy explains what information Mailox collects when you visit mailox.me, sign in with email or Google, or inspect the workspace, and how that information is used, stored, and protected."
      activeDocument="privacy"
      canonicalPath="/privacy"
      sections={PRIVACY_SECTIONS}
    >
      <section id="scope-and-operator" className="scroll-mt-24 space-y-3">
        <h2 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
          1. Overview, Scope &amp; Operator
        </h2>
        <p>
          Mailox (<span className="text-ink font-mono text-sm">{SITE_URL}</span>
          ) is an email workspace and automated email classification web
          application operated as an independent software service (contact:{" "}
          <a
            href={`mailto:${LEGAL_CONTACT_EMAIL}`}
            className="text-accent hover:text-accent-hover underline underline-offset-4"
          >
            {LEGAL_CONTACT_EMAIL}
          </a>
          ).
        </p>
        <p>
          This policy applies to all public pages, authentication flows,
          transactional verification emails, and authenticated workspace routes
          hosted under{" "}
          <span className="text-ink font-mono text-sm">mailox.me</span>{" "}
          (including{" "}
          <span className="text-ink font-mono text-sm">www.mailox.me</span>,
          which permanently redirects to{" "}
          <span className="text-ink font-mono text-sm">mailox.me</span>).
        </p>
      </section>

      <section id="information-we-collect" className="scroll-mt-24 space-y-4">
        <h2 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
          2. Information We Collect
        </h2>
        <p>
          Mailox collects only the account, verification, and security records
          required to authenticate users and operate workspace sessions:
        </p>
        <ul className="marker:text-accent list-disc space-y-2.5 pl-5">
          <li>
            <strong className="text-ink font-medium">
              Account &amp; Workspace Profile:
            </strong>{" "}
            Your email address (stored uniquely case-insensitively), display
            name (optional during signup or supplied by your OAuth provider),
            active status, verification and onboarding email timestamps, and
            default Personal workspace membership role.
          </li>
          <li>
            <strong className="text-ink font-medium">
              Password Credentials (if you register or sign in with email):
            </strong>{" "}
            Your password is stored strictly as a salted cryptographic hash
            along with failed-attempt counters and temporary lockout timestamps.
            Plaintext passwords are never stored or logged.
          </li>
          <li>
            <strong className="text-ink font-medium">
              One-Time Passcode (OTP) Challenges:
            </strong>{" "}
            During email signup verification and login two-factor verification,
            Mailox records HMAC-hashed 6-digit verification codes, expiration
            and attempt counters, resend timestamps, and request IP address /
            user-agent metadata used solely for rate limiting and abuse
            prevention.
          </li>
          <li>
            <strong className="text-ink font-medium">
              Session &amp; OAuth State Telemetry:
            </strong>{" "}
            Refresh session records store a cryptographic hash of your refresh
            token, token-family identifier (to detect token reuse), expiration
            and revocation timestamps, optional client IP address, and browser
            user-agent string. Temporary OAuth state records store PKCE
            verifiers, OIDC nonces, and browser-binding hashes until the sign-in
            redirect completes or expires.
          </li>
          <li>
            <strong className="text-ink font-medium">
              Transactional Email Outbox Records:
            </strong>{" "}
            To deliver verification codes and welcome messages reliably, Mailox
            queues recipient email addresses, email subjects/bodies, delivery
            attempt counts, and provider message IDs in its outbox table.
          </li>
        </ul>
      </section>

      <section id="google-oauth-data-use" className="scroll-mt-24 space-y-4">
        <h2 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
          3. Google Sign-In &amp; API Data Usage
        </h2>
        <div className="border-hairline bg-paper rounded-xl border p-4 sm:p-5">
          <div className="flex items-start gap-3">
            <ShieldCheck
              className="text-accent mt-0.5 h-5 w-5 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <div className="space-y-2 text-sm leading-relaxed">
              <p className="text-ink font-medium">
                Sign-In Identity Only — No Gmail Mailbox Access
              </p>
              <p className="text-ink-secondary">
                When you choose{" "}
                <strong className="text-ink font-medium">
                  Continue with Google
                </strong>{" "}
                or link Google in Settings, Mailox uses Google OpenID Connect
                with{" "}
                <code className="bg-raised text-ink rounded px-1.5 py-0.5 font-mono text-xs">
                  access_type=online
                </code>{" "}
                and requests only basic identity scopes. Mailox does{" "}
                <strong className="text-ink font-medium">not</strong> request
                Gmail API scopes and cannot read, modify, or send messages in
                your Google mailbox.
              </p>
            </div>
          </div>
        </div>

        <div className="border-hairline overflow-x-auto rounded-xl border">
          <table className="w-full border-collapse text-left text-sm">
            <thead className="bg-raised/60 border-hairline text-ink border-b text-xs font-medium">
              <tr>
                <th scope="col" className="px-4 py-3">
                  Google OAuth Scope
                </th>
                <th scope="col" className="px-4 py-3">
                  Data Received
                </th>
                <th scope="col" className="px-4 py-3">
                  How Mailox Uses &amp; Stores It
                </th>
              </tr>
            </thead>
            <tbody className="divide-hairline divide-y">
              <tr>
                <td className="text-ink px-4 py-3 font-mono text-xs whitespace-nowrap">
                  openid
                </td>
                <td className="px-4 py-3">
                  Google subject identifier (
                  <code className="font-mono text-xs">sub</code>) inside a
                  signed OIDC ID token
                </td>
                <td className="px-4 py-3">
                  Stored in{" "}
                  <code className="font-mono text-xs">oauth_identities</code> to
                  recognize your linked Mailox account on future sign-ins.
                </td>
              </tr>
              <tr>
                <td className="text-ink px-4 py-3 font-mono text-xs whitespace-nowrap">
                  email
                </td>
                <td className="px-4 py-3">
                  Verified Google account email address and{" "}
                  <code className="font-mono text-xs">email_verified</code>{" "}
                  status
                </td>
                <td className="px-4 py-3">
                  Creates or identifies your Mailox account and delivers
                  required 6-digit login verification OTP emails. Unverified
                  emails are rejected.
                </td>
              </tr>
              <tr>
                <td className="text-ink px-4 py-3 font-mono text-xs whitespace-nowrap">
                  profile
                </td>
                <td className="px-4 py-3">
                  Display name (fallback to email username if absent)
                </td>
                <td className="px-4 py-3">
                  Shown inside your workspace profile and welcome email.
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <p>
          Mailox verifies Google ID tokens against Google&apos;s RS256 JWKS
          public keys and checks issuer, audience, expiration, and OIDC nonce
          with PKCE S256 protection. Mailox does{" "}
          <strong className="text-ink font-medium">not</strong> store Google
          OAuth access tokens, Google refresh tokens, or raw ID tokens in its
          database, never auto-merges a Google login onto an existing
          password-registered account with the same email (collisions require
          signed-in linking inside Settings), and never sells Google user data,
          uses it for advertising, or transfers it to third parties to train AI
          models.
        </p>
      </section>

      <section id="cookies-and-storage" className="scroll-mt-24 space-y-4">
        <h2 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
          4. Cookies, Tokens &amp; Browser Storage
        </h2>
        <p>
          Mailox uses strictly necessary first-party{" "}
          <code className="font-mono text-xs">HttpOnly</code> cookies scoped
          solely to authentication endpoints (
          <code className="font-mono text-xs">/api/v1/auth</code>). Mailox does
          not set advertising, analytics, or third-party tracking cookies.
        </p>

        <div className="border-hairline overflow-x-auto rounded-xl border">
          <table className="w-full border-collapse text-left text-sm">
            <thead className="bg-raised/60 border-hairline text-ink border-b text-xs font-medium">
              <tr>
                <th scope="col" className="px-4 py-3">
                  Name / Storage
                </th>
                <th scope="col" className="px-4 py-3">
                  Attributes
                </th>
                <th scope="col" className="px-4 py-3">
                  Purpose &amp; Lifetime
                </th>
              </tr>
            </thead>
            <tbody className="divide-hairline divide-y">
              <tr>
                <td className="text-ink px-4 py-3 font-mono text-xs whitespace-nowrap">
                  mailox_refresh
                </td>
                <td className="px-4 py-3 font-mono text-xs">
                  HttpOnly, SameSite=Lax, Secure (HTTPS), Path=/api/v1/auth
                </td>
                <td className="px-4 py-3">
                  Maintains and rotates authenticated sessions (default 30 days;
                  cleared on sign out).
                </td>
              </tr>
              <tr>
                <td className="text-ink px-4 py-3 font-mono text-xs whitespace-nowrap">
                  mailox_oauth_state
                </td>
                <td className="px-4 py-3 font-mono text-xs">
                  HttpOnly, SameSite=Lax, Secure (HTTPS), Path=/api/v1/auth
                </td>
                <td className="px-4 py-3">
                  Binds OAuth authorization redirects to the originating browser
                  to prevent CSRF (default 10 minutes; cleared on callback).
                </td>
              </tr>
              <tr>
                <td className="text-ink px-4 py-3 font-mono text-xs whitespace-nowrap">
                  In-memory JWT
                </td>
                <td className="px-4 py-3 font-mono text-xs">
                  JavaScript memory only (never localStorage / sessionStorage)
                </td>
                <td className="px-4 py-3">
                  Short-lived Bearer access token (default 15 minutes) cleared
                  when the tab closes or on sign out.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section id="how-we-use-data" className="scroll-mt-24 space-y-3">
        <h2 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
          5. How We Use Information
        </h2>
        <p>We use the information described above exclusively to:</p>
        <ul className="marker:text-accent list-disc space-y-2 pl-5">
          <li>
            Create and maintain your Mailox user account and Personal workspace.
          </li>
          <li>
            Verify ownership of your email address via 6-digit one-time
            passcodes during signup and login.
          </li>
          <li>
            Authenticate sessions via password, Google OAuth, or GitHub OAuth
            (when enabled) and allow you to link or unlink sign-in methods in{" "}
            <Link
              href="/settings"
              className="text-accent hover:text-accent-hover underline underline-offset-4"
            >
              Settings
            </Link>
            .
          </li>
          <li>
            Enforce security controls including login lockouts, OTP attempt and
            daily rate caps, OAuth CSRF/PKCE checks, and refresh-token reuse
            revocation.
          </li>
          <li>
            Send transactional verification and onboarding emails requested by
            your account actions.
          </li>
        </ul>
      </section>

      <section id="service-providers" className="scroll-mt-24 space-y-3">
        <h2 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
          6. Service Providers &amp; Infrastructure
        </h2>
        <p>
          Mailox does not sell or rent personal information. Data is processed
          only through the infrastructure and authentication providers needed to
          operate the service:
        </p>
        <ul className="marker:text-accent list-disc space-y-2 pl-5">
          <li>
            <strong className="text-ink font-medium">
              Google LLC (Google Identity / OAuth 2.0):
            </strong>{" "}
            Exchanges authorization codes and supplies signed OIDC identity
            claims when you sign in with or link Google.
          </li>
          <li>
            <strong className="text-ink font-medium">
              GitHub, Inc. (GitHub OAuth):
            </strong>{" "}
            Exchanges authorization codes and verified primary email details
            only when GitHub OAuth is enabled and selected by you.
          </li>
          <li>
            <strong className="text-ink font-medium">
              Resend (api.resend.com):
            </strong>{" "}
            Delivers transactional 6-digit OTP verification emails (from{" "}
            <span className="font-mono text-xs">no-reply@mailox.me</span>) and
            welcome emails (from{" "}
            <span className="font-mono text-xs">
              welcome-no-reply@mailox.me
            </span>
            ).
          </li>
          <li>
            <strong className="text-ink font-medium">
              Oracle Cloud Infrastructure (OCI):
            </strong>{" "}
            Hosts the web application, backend API, PostgreSQL database, and
            Vault secret storage serving{" "}
            <span className="font-mono text-xs">mailox.me</span> over HTTPS.
          </li>
        </ul>
      </section>

      <section id="security-and-retention" className="scroll-mt-24 space-y-3">
        <h2 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
          7. Security Controls &amp; Retention
        </h2>
        <p>
          Mailox protects credentials and session artifacts using salted
          password hashing, HMAC-hashed OTP codes, PKCE S256 OAuth verification,
          rotating refresh tokens with automatic family revocation on token
          reuse, TLS encryption in transit via Caddy, and memory-only runtime
          secret injection with zero secrets stored in the frontend service.
        </p>
        <p>
          Account records remain active until you request deletion. Refresh
          sessions expire automatically after their configured lifetime (30 days
          by default) or immediately upon sign out. Signup and login OTP
          challenges expire after their configured short window (10 minutes by
          default), and temporary OAuth state and exchange codes expire within
          10 minutes and 60 seconds respectively.
        </p>
      </section>

      <section
        id="preview-workspace-disclosure"
        className="scroll-mt-24 space-y-3"
      >
        <h2 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
          8. Preview Workspace Notice
        </h2>
        <p>
          In the current release of{" "}
          <span className="text-ink font-mono text-sm">mailox.me</span>, the
          authenticated Inbox view displays pre-seeded demonstration emails to
          illustrate Mailox&apos;s 10-category classification layout, and
          threshold/digest controls marked{" "}
          <strong className="text-ink font-medium">Preview</strong> in Settings
          are non-persistent UI previews. Mailox does not ingest, sync, or scan
          external email accounts through the web workspace today. If live
          mailbox ingestion or new OAuth scopes are introduced in a future
          release, this Privacy Policy will be updated before activation.
        </p>
      </section>

      <section
        id="your-choices-and-deletion"
        className="scroll-mt-24 space-y-3"
      >
        <h2 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
          9. Your Rights, Unlinking &amp; Deletion
        </h2>
        <ul className="marker:text-accent list-disc space-y-2 pl-5">
          <li>
            <strong className="text-ink font-medium">
              Unlink Google or GitHub OAuth:
            </strong>{" "}
            Signed-in users can open{" "}
            <Link
              href="/settings"
              className="text-accent hover:text-accent-hover underline underline-offset-4"
            >
              Settings → Manage connected accounts
            </Link>{" "}
            to connect or disconnect an OAuth provider, provided at least one
            other sign-in method (a password or another linked provider) remains
            active so you are not locked out.
          </li>
          <li>
            <strong className="text-ink font-medium">
              Revoke Active Sessions:
            </strong>{" "}
            Signing out revokes your active refresh-token family and clears the
            session cookie.
          </li>
          <li>
            <strong className="text-ink font-medium">
              Access, Correction &amp; Account Deletion:
            </strong>{" "}
            To request a copy of your stored account metadata, correct your
            display name, or permanently delete your Mailox account and all
            associated workspace, OAuth identity, and session records, email{" "}
            <a
              href={`mailto:${LEGAL_CONTACT_EMAIL}?subject=Mailox%20Data%20or%20Deletion%20Request`}
              className="text-accent hover:text-accent-hover underline underline-offset-4"
            >
              {LEGAL_CONTACT_EMAIL}
            </a>{" "}
            from the email address associated with your account.
          </li>
        </ul>
      </section>

      <section
        id="policy-updates-and-contact"
        className="scroll-mt-24 space-y-3"
      >
        <h2 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
          10. Policy Updates &amp; Contact
        </h2>
        <p>
          We may update this Privacy Policy to reflect changes in Mailox&apos;s
          functionality, security controls, or legal requirements. Any updates
          will be posted at{" "}
          <Link
            href="/privacy"
            className="text-accent hover:text-accent-hover underline underline-offset-4"
          >
            {SITE_URL}/privacy
          </Link>{" "}
          with a revised{" "}
          <strong className="text-ink font-medium">Last updated</strong> date
          (currently {LEGAL_UPDATED_DATE}).
        </p>
        <address className="border-hairline bg-paper text-ink-secondary rounded-lg border p-4 text-sm not-italic">
          <p className="text-ink font-medium">Mailox Privacy Contact</p>
          <p className="mt-1">
            Email:{" "}
            <a
              href={`mailto:${LEGAL_CONTACT_EMAIL}`}
              className="text-accent hover:text-accent-hover font-mono text-xs underline underline-offset-4"
            >
              {LEGAL_CONTACT_EMAIL}
            </a>
          </p>
          <p className="mt-1">
            Website:{" "}
            <Link
              href="/"
              className="text-accent hover:text-accent-hover font-mono text-xs underline underline-offset-4"
            >
              {SITE_URL}
            </Link>
          </p>
        </address>
      </section>
    </LegalDocumentShell>
  );
}
