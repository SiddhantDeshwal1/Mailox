export const SITE_URL = "https://mailox.me";
export const LEGAL_CONTACT_EMAIL = "siddhantdeshwalwork@gmail.com";
export const LEGAL_UPDATED_DATE = "December 10, 2026";
export const LEGAL_UPDATED_ISO = "2026-12-10";

export interface LegalSectionIndexItem {
  id: string;
  title: string;
  summary: string;
}

export const PRIVACY_SECTIONS: readonly LegalSectionIndexItem[] = [
  {
    id: "scope-and-operator",
    title: "1. Overview, Scope & Operator",
    summary: "Applies to mailox.me and Mailox authentication services.",
  },
  {
    id: "information-we-collect",
    title: "2. Information We Collect",
    summary:
      "Account details, hashed credentials, OTP challenges, and security telemetry.",
  },
  {
    id: "google-oauth-data-use",
    title: "3. Google Sign-In & API Data Usage",
    summary:
      "Restricted to openid, email, and profile scopes; no Gmail access.",
  },
  {
    id: "cookies-and-storage",
    title: "4. Cookies, Tokens & Browser Storage",
    summary:
      "Strictly necessary same-origin HttpOnly cookies and in-memory JWTs.",
  },
  {
    id: "how-we-use-data",
    title: "5. How We Use Information",
    summary:
      "Authentication, fraud/rate-limit protection, and transactional delivery.",
  },
  {
    id: "service-providers",
    title: "6. Service Providers & Infrastructure",
    summary:
      "Google, GitHub (when enabled), Resend, and Oracle Cloud Infrastructure.",
  },
  {
    id: "security-and-retention",
    title: "7. Security Controls & Retention",
    summary:
      "PKCE, JWKS verification, HMAC OTPs, rotated refresh tokens, and retention.",
  },
  {
    id: "preview-workspace-disclosure",
    title: "8. Preview Workspace Notice",
    summary:
      "Current web inbox displays sample classification data without live mailbox sync.",
  },
  {
    id: "your-choices-and-deletion",
    title: "9. Your Rights, Unlinking & Deletion",
    summary:
      "Unlink OAuth providers in Settings or request account removal by email.",
  },
  {
    id: "policy-updates-and-contact",
    title: "10. Policy Updates & Contact",
    summary: "How updates are published and how to contact the operator.",
  },
] as const;

export const TERMS_SECTIONS: readonly LegalSectionIndexItem[] = [
  {
    id: "acceptance-of-terms",
    title: "1. Acceptance of Terms",
    summary: "Agreement governing access to mailox.me and Mailox services.",
  },
  {
    id: "service-description",
    title: "2. Service Description & Preview Scope",
    summary:
      "Authentication workspace and sample automated classification experience.",
  },
  {
    id: "accounts-and-authentication",
    title: "3. Accounts, Verification & OAuth",
    summary:
      "Email OTP verification, password rules, and Google/GitHub sign-in.",
  },
  {
    id: "acceptable-use",
    title: "4. Acceptable Use & Rate Limits",
    summary:
      "Lawful use, abuse prevention, and respecting OTP/authentication caps.",
  },
  {
    id: "third-party-services",
    title: "5. Third-Party Services",
    summary:
      "Use of Google OAuth, GitHub OAuth, and Resend transactional mail.",
  },
  {
    id: "intellectual-property",
    title: "6. Intellectual Property & Open Source",
    summary:
      "Rights in the Mailox workspace interface and user-supplied details.",
  },
  {
    id: "suspension-and-termination",
    title: "7. Suspension & Termination",
    summary: "Closing your account or disabling abusive sessions.",
  },
  {
    id: "disclaimers",
    title: "8. Disclaimers & Service Availability",
    summary:
      "Provided as-is without uptime warranties during preview operation.",
  },
  {
    id: "limitation-of-liability",
    title: "9. Limitation of Liability",
    summary:
      "Standard liability limits to the fullest extent permitted by law.",
  },
  {
    id: "changes-and-contact",
    title: "10. Changes to Terms & Contact",
    summary: "Notice of updates and operator contact information.",
  },
] as const;
