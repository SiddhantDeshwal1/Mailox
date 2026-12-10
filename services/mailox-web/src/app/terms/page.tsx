import type { Metadata } from "next";
import Link from "next/link";
import { LegalDocumentShell } from "@/components/LegalDocumentShell";
import {
  LEGAL_CONTACT_EMAIL,
  LEGAL_UPDATED_DATE,
  SITE_URL,
  TERMS_SECTIONS,
} from "@/lib/legal/documents";

export const metadata: Metadata = {
  title: "Terms of Service | Mailox",
  description:
    "Terms governing your access to and use of the Mailox web workspace, authentication endpoints, optional Gmail integration, and AI features at mailox.me.",
  alternates: {
    canonical: "/terms",
  },
  openGraph: {
    title: "Terms of Service | Mailox",
    description:
      "Terms of Service, acceptable use, Gmail integration rules, and authentication terms for Mailox (mailox.me).",
    url: `${SITE_URL}/terms`,
    siteName: "Mailox",
    type: "article",
  },
  robots: {
    index: true,
    follow: true,
  },
};

export default function TermsOfServicePage() {
  return (
    <LegalDocumentShell
      title="Terms of Service"
      lead="These Terms of Service govern your access to and use of Mailox at mailox.me, including workspace account creation, email and OAuth authentication, optional Gmail mailbox synchronization, and AI-assisted email workflows."
      activeDocument="terms"
      canonicalPath="/terms"
      sections={TERMS_SECTIONS}
    >
      <section id="acceptance-of-terms" className="scroll-mt-24 space-y-3">
        <h2 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
          1. Acceptance of Terms
        </h2>
        <p>
          By accessing{" "}
          <span className="text-ink font-mono text-sm">{SITE_URL}</span>,
          creating an account, signing in with email or a supported OAuth
          provider, connecting a Gmail mailbox, or otherwise using Mailox, you
          agree to be bound by these Terms of Service and our{" "}
          <Link
            href="/privacy"
            className="text-accent hover:text-accent-hover underline underline-offset-4"
          >
            Privacy Policy
          </Link>
          . If you do not agree to these Terms, do not access or use Mailox.
        </p>
      </section>

      <section id="service-description" className="scroll-mt-24 space-y-3">
        <h2 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
          2. Service Description &amp; Workspace Features
        </h2>
        <p>
          Mailox provides an authenticated email workspace featuring automated
          classification across ten core categories (Work, Finance, Purchases,
          Travel, Education, Security, Social, Promotions, Personal, and Spam)
          with subcategories and confidence indicators.
        </p>
        <p>
          Signed-in users can manage authentication sessions and connected OAuth
          identities, connect an external Gmail account (with explicit{" "}
          <code className="font-mono text-xs">gmail.modify</code> consent where
          enabled) to synchronize threads, compose and schedule messages, manage
          attachments, and configure triage and privacy preferences in{" "}
          <Link
            href="/inbox"
            className="text-accent hover:text-accent-hover underline underline-offset-4"
          >
            Inbox
          </Link>{" "}
          and{" "}
          <Link
            href="/settings"
            className="text-accent hover:text-accent-hover underline underline-offset-4"
          >
            Settings
          </Link>
          . Optional AI summarization and drafting features require your
          explicit AI consent and remain subject to your review before sending.
        </p>
      </section>

      <section
        id="accounts-and-authentication"
        className="scroll-mt-24 space-y-3"
      >
        <h2 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
          3. Accounts, Verification &amp; OAuth
        </h2>
        <ul className="marker:text-accent list-disc space-y-2.5 pl-5">
          <li>
            <strong className="text-ink font-medium">
              Accurate Information:
            </strong>{" "}
            You must provide a valid email address that you own or are
            authorized to use when registering, signing in, or connecting a
            Gmail mailbox.
          </li>
          <li>
            <strong className="text-ink font-medium">
              Verification &amp; Password Rules:
            </strong>{" "}
            Email registrations require confirming ownership via a 6-digit
            one-time passcode. Passwords must be 8 to 128 characters. Sign-ins
            may require an additional 6-digit email verification code when login
            two-factor verification is active.
          </li>
          <li>
            <strong className="text-ink font-medium">
              OAuth Account Linking &amp; Gmail Consent:
            </strong>{" "}
            You may register with Google (or GitHub where enabled), link an
            OAuth sign-in provider from Settings, or separately authorize Gmail
            mailbox access. For account security, Mailox does not automatically
            merge an unlinked OAuth login onto an existing account that already
            uses the same email address; you must sign in to the existing
            account first and link the provider intentionally.
          </li>
          <li>
            <strong className="text-ink font-medium">
              Credential Responsibility:
            </strong>{" "}
            You are responsible for safeguarding your password, email inbox used
            to receive OTP codes, and signed-in browser sessions, and for
            reviewing recipients and content before sending messages. Notify{" "}
            <a
              href={`mailto:${LEGAL_CONTACT_EMAIL}`}
              className="text-accent hover:text-accent-hover underline underline-offset-4"
            >
              {LEGAL_CONTACT_EMAIL}
            </a>{" "}
            promptly if you suspect unauthorized access.
          </li>
        </ul>
      </section>

      <section id="acceptable-use" className="scroll-mt-24 space-y-3">
        <h2 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
          4. Acceptable Use &amp; Rate Limits
        </h2>
        <p>
          You agree not to misuse Mailox or interfere with other users. In
          particular, you must not:
        </p>
        <ul className="marker:text-accent list-disc space-y-2 pl-5">
          <li>
            Send unsolicited bulk email, spam, phishing messages, or malware
            through connected accounts or Mailox compose/send endpoints.
          </li>
          <li>
            Trigger automated or high-volume verification code (OTP) requests to
            harass third-party email addresses or bypass per-email and per-IP
            rate limits.
          </li>
          <li>
            Attempt to probe, bypass, or defeat authentication controls, OAuth
            state/PKCE bindings, refresh-token protections, HTML sanitization,
            or service isolation boundaries.
          </li>
          <li>
            Impersonate another individual or register/connect an email account
            you do not control.
          </li>
          <li>
            Use the service in violation of applicable laws, anti-spam rules, or
            provider terms.
          </li>
        </ul>
      </section>

      <section id="third-party-services" className="scroll-mt-24 space-y-3">
        <h2 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
          5. Third-Party Services
        </h2>
        <p>
          Mailox relies on third-party providers to verify identities,
          synchronize authorized mailboxes, and send transactional emails,
          including Google OAuth and Gmail API (Google LLC), GitHub OAuth
          (GitHub, Inc., when enabled), and Resend for transactional OTP and
          onboarding email delivery. Your use of Google or GitHub services is
          also subject to the respective provider&apos;s terms and privacy
          policies, and Mailox&apos;s handling of Google API data is strictly
          governed by the Google API Services User Data Policy (Limited Use) as
          detailed in our{" "}
          <Link
            href="/privacy"
            className="text-accent hover:text-accent-hover underline underline-offset-4"
          >
            Privacy Policy
          </Link>
          .
        </p>
      </section>

      <section id="intellectual-property" className="scroll-mt-24 space-y-3">
        <h2 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
          6. Intellectual Property &amp; Open Source
        </h2>
        <p>
          The Mailox name, interface design, classification taxonomy, and
          application code belong to the Mailox operator and contributors,
          subject to any applicable open-source notices in the project
          repository. You retain all rights to your own account details, email
          content, drafts, and attachments processed through the service.
        </p>
      </section>

      <section
        id="suspension-and-termination"
        className="scroll-mt-24 space-y-3"
      >
        <h2 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
          7. Suspension &amp; Termination
        </h2>
        <p>
          You may stop using Mailox at any time, sign out to revoke your current
          session, disconnect connected Gmail accounts or linked OAuth sign-in
          providers from Settings, or request complete account deletion by
          writing to{" "}
          <a
            href={`mailto:${LEGAL_CONTACT_EMAIL}`}
            className="text-accent hover:text-accent-hover underline underline-offset-4"
          >
            {LEGAL_CONTACT_EMAIL}
          </a>
          .
        </p>
        <p>
          We may temporarily lock authentication after repeated failed attempts
          or suspend/disable accounts and revoke refresh sessions if required to
          prevent abuse, respond to security incidents, or enforce these Terms.
        </p>
      </section>

      <section id="disclaimers" className="scroll-mt-24 space-y-3">
        <h2 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
          8. Disclaimers &amp; Service Availability
        </h2>
        <p>
          Mailox is provided on an{" "}
          <strong className="text-ink font-medium">
            &ldquo;as is&rdquo; and &ldquo;as available&rdquo;
          </strong>{" "}
          basis without warranties of any kind, whether express, implied, or
          statutory, including implied warranties of merchantability, fitness
          for a particular purpose, non-infringement, or uninterrupted
          availability. AI classifications, summaries, and draft suggestions may
          occasionally be inaccurate and should be reviewed by you before acting
          on or sending them.
        </p>
      </section>

      <section id="limitation-of-liability" className="scroll-mt-24 space-y-3">
        <h2 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
          9. Limitation of Liability
        </h2>
        <p>
          To the fullest extent permitted by applicable law, the Mailox operator
          will not be liable for any indirect, incidental, special,
          consequential, or punitive damages, or any loss of data, profits, or
          revenue arising out of or related to your use of or inability to use{" "}
          <span className="text-ink font-mono text-sm">mailox.me</span>.
        </p>
      </section>

      <section id="changes-and-contact" className="scroll-mt-24 space-y-3">
        <h2 className="text-ink font-serif text-2xl font-normal tracking-[-0.02em]">
          10. Changes to Terms &amp; Contact
        </h2>
        <p>
          We may update these Terms of Service from time to time. The current
          version is published at{" "}
          <Link
            href="/terms"
            className="text-accent hover:text-accent-hover underline underline-offset-4"
          >
            {SITE_URL}/terms
          </Link>{" "}
          with its{" "}
          <strong className="text-ink font-medium">Last updated</strong> date (
          {LEGAL_UPDATED_DATE}). Continued use of Mailox after updated Terms
          take effect constitutes acceptance of the revised Terms.
        </p>
        <address className="border-hairline bg-paper text-ink-secondary rounded-lg border p-4 text-sm not-italic">
          <p className="text-ink font-medium">Mailox Terms Contact</p>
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
