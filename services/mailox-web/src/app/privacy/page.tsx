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
    "How Mailox handles account data, Google OAuth scopes including optional gmail.modify access, Google API Services User Data Policy Limited Use compliance, AI processing, and deletion requests.",
  alternates: {
    canonical: "/privacy",
  },
  openGraph: {
    title: "Privacy Policy | Mailox",
    description:
      "Privacy practices, Google API Services Limited Use disclosure, and session security details for Mailox (mailox.me).",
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
      lead="This Privacy Policy explains what information Mailox collects when you visit mailox.me, sign in with email or Google, or connect a Gmail mailbox, and how that information is used, protected, and deleted."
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
          ) is an intelligent email workspace and automated email classification
          web application operated as an independent software service (contact:{" "}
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
          transactional verification emails, optional connected Gmail mailbox
          synchronization, and authenticated workspace routes hosted under{" "}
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
          Mailox collects only the account, security, and user-authorized
          mailbox records required to operate your workspace:
        </p>
        <ul className="marker:text-accent list-disc space-y-2.5 pl-5">
          <li>
            <strong className="text-ink font-medium">
              Account &amp; Workspace Profile:
            </strong>{" "}
            Your email address (stored uniquely case-insensitively), display
            name (optional during signup or supplied by your OAuth provider),
            active status, verification and onboarding email timestamps,
            timezone/display preferences, and default Personal workspace
            membership role.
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
            or mailbox-connection flow completes or expires.
          </li>
          <li>
            <strong className="text-ink font-medium">
              Connected Gmail Mailbox Data (only if you connect Gmail):
            </strong>{" "}
            When you explicitly authorize Gmail mailbox access, Mailox stores
            encrypted OAuth credentials for your connected Gmail account along
            with synced thread headers, sanitized message bodies, attachment
            metadata, drafts, scheduled sends, and classification labels so your
            workspace functions cleanly.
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
                Sign-In Identity Only — No Gmail Mailbox Access (Basic Login)
              </p>
              <p className="text-ink-secondary">
                When you choose{" "}
                <strong className="text-ink font-medium">
                  Continue with Google
                </strong>{" "}
                or link Google solely for authentication, Mailox uses Google
                OpenID Connect with{" "}
                <code className="bg-raised text-ink rounded px-1.5 py-0.5 font-mono text-xs">
                  access_type=online
                </code>{" "}
                and requests only basic identity scopes (
                <code className="font-mono text-xs">openid email profile</code>
                ). Basic sign-in does{" "}
                <strong className="text-ink font-medium">not</strong> grant
                Gmail mailbox access.
              </p>
            </div>
          </div>
        </div>

        <div className="border-accent/25 bg-accent-soft/45 rounded-xl border p-4 sm:p-5">
          <div className="flex items-start gap-3">
            <ShieldCheck
              className="text-accent mt-0.5 h-5 w-5 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <div className="space-y-2 text-sm leading-relaxed">
              <p className="text-ink font-medium">
                Google API Services User Data Policy (&ldquo;Limited Use&rdquo;)
                — Optional Gmail Mailbox Connection
              </p>
              <p className="text-ink-secondary">
                When you explicitly choose to connect your Gmail account inside
                Mailox, Mailox requests consent for the{" "}
                <code className="bg-card text-ink rounded px-1.5 py-0.5 font-mono text-xs">
                  https://www.googleapis.com/auth/gmail.modify
                </code>{" "}
                scope. Mailox&apos;s use and transfer to any other app of
                information received from Google APIs adheres strictly to the{" "}
                <strong className="text-ink font-medium">
                  Google API Services User Data Policy
                </strong>
                , including the{" "}
                <strong className="text-ink font-medium">Limited Use</strong>{" "}
                requirements:
              </p>
              <ul className="marker:text-accent text-ink-secondary list-disc space-y-1.5 pl-5">
                <li>
                  Gmail data is accessed strictly with your explicit{" "}
                  <code className="font-mono text-xs">gmail.modify</code>{" "}
                  consent and used{" "}
                  <strong className="text-ink font-medium">only</strong> to
                  provide user-facing email synchronization, search, folder and
                  category organization, compose/reply/send features, and
                  consented AI assistance requested by you.
                </li>
                <li>
                  Gmail data is{" "}
                  <strong className="text-ink font-medium">never sold</strong>,
                  never used for targeted advertising, and{" "}
                  <strong className="text-ink font-medium">
                    never used to train generalized or public machine learning
                    or AI models
                  </strong>
                  .
                </li>
                <li>
                  Human access to Gmail data is prohibited unless explicitly
                  authorized by you for support, required for security
                  investigation, or required by applicable law.
                </li>
                <li>
                  You may revoke access and delete stored Gmail tokens and
                  synced mailbox data at any time by disconnecting the Gmail
                  account in Settings / Connected Accounts.
                </li>
              </ul>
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
              <tr>
                <td className="text-ink px-4 py-3 font-mono text-xs whitespace-nowrap">
                  gmail.modify
                </td>
                <td className="px-4 py-3">
                  Mailbox messages, threads, labels, drafts, and attachments for
                  an explicitly connected Gmail account
                </td>
                <td className="px-4 py-3">
                  Synchronizes your inbox, applies triage actions (archive,
                  star, trash, labels), sends user-composed messages, and powers
                  user-consented classification or summaries. Tokens are
                  encrypted at rest and deleted upon account disconnection.
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <p>
          Mailox verifies Google ID tokens against Google&apos;s RS256 JWKS
          public keys and checks issuer, audience, expiration, and OIDC nonce
          with PKCE S256 protection. Basic authentication logins never
          auto-merge onto existing password accounts with the same email
          (collisions require signed-in linking inside Settings).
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
            Synchronize, display, organize, compose, schedule, and send email
            strictly for your connected Gmail account when you authorize{" "}
            <code className="font-mono text-xs">gmail.modify</code>.
          </li>
          <li>
            Provide user-consented AI classification, thread summaries, and
            drafting assistance without training public or generalized models on
            your mailbox data.
          </li>
          <li>
            Enforce security controls including login lockouts, OTP attempt and
            daily rate caps, OAuth CSRF/PKCE checks, attachment safety checks,
            HTML sanitization, and refresh-token reuse revocation.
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
          only through the infrastructure and providers needed to operate the
          service:
        </p>
        <ul className="marker:text-accent list-disc space-y-2 pl-5">
          <li>
            <strong className="text-ink font-medium">
              Google LLC (Google Identity &amp; Gmail API):
            </strong>{" "}
            Exchanges authorization codes, supplies signed OIDC identity claims,
            and executes user-authorized Gmail sync and send requests under
            Limited Use protections.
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
          Mailox protects credentials, tokens, and mailbox data using salted
          password hashing, HMAC-hashed OTP codes, PKCE S256 OAuth verification,
          encrypted-at-rest Gmail OAuth credentials, rotating refresh tokens
          with automatic family revocation on token reuse, isolated sandboxed
          HTML message rendering with remote-image blocking by default, TLS
          encryption in transit via Caddy, and memory-only runtime secret
          injection with zero secrets stored in the frontend service.
        </p>
        <p>
          Account records remain active until you request deletion. Synced Gmail
          messages and encrypted tokens are deleted when you disconnect your
          Gmail account or delete your Mailox account. Refresh sessions expire
          automatically after their configured lifetime (30 days by default) or
          immediately upon sign out. Signup and login OTP challenges expire
          after their configured short window (10 minutes by default), and
          temporary OAuth state and exchange codes expire within 10 minutes and
          60 seconds respectively.
        </p>
      </section>

      <section
        id="preview-workspace-disclosure"
        className="scroll-mt-24 space-y-3"
      >
        <h2 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
          8. Workspace Modes &amp; AI Consent Controls
        </h2>
        <p>
          When no Gmail account is connected—or when optional Gmail/AI
          capabilities are disabled on an instance—Mailox clearly indicates
          disconnected or preview states in the interface and does not access
          external email accounts. Optional AI summarization and compose
          assistance require explicit user consent in Settings or the
          reader/composer prompt before any message content is processed for AI
          features, and you may withdraw consent at any time.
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
              Disconnect Gmail Mailbox Access:
            </strong>{" "}
            You can disconnect any linked Gmail account directly in{" "}
            <Link
              href="/settings"
              className="text-accent hover:text-accent-hover underline underline-offset-4"
            >
              Settings
            </Link>{" "}
            (or revoke Mailox&apos;s access in your Google Account security
            settings) to halt synchronization and delete stored Gmail OAuth
            tokens and synced mailbox records.
          </li>
          <li>
            <strong className="text-ink font-medium">
              Unlink Google or GitHub Sign-In OAuth:
            </strong>{" "}
            Signed-in users can open{" "}
            <Link
              href="/settings"
              className="text-accent hover:text-accent-hover underline underline-offset-4"
            >
              Settings → Manage connected accounts
            </Link>{" "}
            to connect or disconnect a sign-in provider, provided at least one
            other sign-in method remains active so you are not locked out.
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
            associated workspace, mailbox, OAuth identity, and session records,
            email{" "}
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
