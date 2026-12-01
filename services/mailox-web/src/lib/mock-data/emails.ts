export const MAIL_CATEGORIES = [
  "All",
  "Work",
  "Finance",
  "Purchases",
  "Travel",
  "Education",
  "Security",
  "Social",
  "Promotions",
  "Spam",
  "Personal",
] as const;

export type MailCategory = (typeof MAIL_CATEGORIES)[number];
export type EmailCategory = Exclude<MailCategory, "All">;

export interface MockEmail {
  id: string;
  senderName: string;
  senderEmail: string;
  subject: string;
  preview: string;
  body: string[];
  receivedAt: string;
  category: EmailCategory;
  subcategory: string;
  confidence: number;
  unread: boolean;
}

export const MOCK_EMAILS: MockEmail[] = [
  {
    id: "em-01",
    senderName: "Elena Vance",
    senderEmail: "elena.vance@northstar-labs.io",
    subject: "Q1 Architecture Review & Roadmap Sync — Agenda",
    preview:
      "Sharing the final agenda and pre-read slides ahead of Thursday's 10:00 AM architecture review with the platform team.",
    body: [
      "Hi team,",
      "Ahead of Thursday's Q1 architecture review at 10:00 AM UTC, please review the updated service boundary diagrams and latency targets linked in the workspace.",
      "We will cover three items: (1) migrating the classification worker queue to partitioned streams, (2) finalizing our PostgreSQL read-replica strategy, and (3) agreeing on SLO thresholds before the February release window.",
      "If you have open RFC comments, please resolve or flag them by Wednesday at 5:00 PM so we can keep the session focused on decisions.",
      "Best,\nElena",
    ],
    receivedAt: "Today, 10:42 AM",
    category: "Work",
    subcategory: "Meetings",
    confidence: 0.97,
    unread: true,
  },
  {
    id: "em-02",
    senderName: "Marcus Sterling",
    senderEmail: "legal@meridiancloud.com",
    subject: "Countersigned MSA & Enterprise Addendum — Meridian Cloud",
    preview:
      "Attached is the fully executed Master Services Agreement along with the updated data processing addendum for your records.",
    body: [
      "Hello,",
      "Thank you for completing the final redline review. Please find enclosed the countersigned Master Services Agreement (MSA-2026-0418) and the Standard Contractual Clauses addendum.",
      "Your annual commitment and billing schedule take effect on the first day of next month. No further signatures are required from your legal or procurement team.",
      "Please retain a copy for your compliance archive, and reach out to your account director if you need vendor onboarding forms updated.",
      "Regards,\nMarcus Sterling\nCommercial Counsel, Meridian Cloud",
    ],
    receivedAt: "Today, 9:18 AM",
    category: "Work",
    subcategory: "Contracts",
    confidence: 0.95,
    unread: true,
  },
  {
    id: "em-03",
    senderName: "Clearwater Private Bank",
    senderEmail: "statements@clearwaterbank.com",
    subject: "Monthly Checking Statement Ready — Account •••• 4829",
    preview:
      "Your November statement is now available. Ending balance: $14,820.45 with 24 posted transactions.",
    body: [
      "Your monthly statement for Clearwater Premier Checking (•••• 4829) for the period ending November 30 is ready to view.",
      "Summary: Opening balance $12,940.10, total deposits $6,450.00, total withdrawals $4,569.65, and closing balance $14,820.45.",
      "Direct deposit payroll credits and scheduled utility debits cleared without exceptions. Sign in through your verified banking bookmark to download the PDF statement.",
      "For security, Clearwater Private Bank will never ask for your one-time passcode via email or phone.",
    ],
    receivedAt: "Today, 8:05 AM",
    category: "Finance",
    subcategory: "Banking",
    confidence: 0.98,
    unread: true,
  },
  {
    id: "em-04",
    senderName: "Keychron Direct",
    senderEmail: "dispatch@keychron-orders.com",
    subject: "Your order #KC-89412 has shipped via DHL Express",
    preview:
      "Good news — your Q1 Max Wireless Mechanical Keyboard has left our fulfillment center and is scheduled for Thursday delivery.",
    body: [
      "Hi there,",
      "Your order #KC-89412 has been packed and handed off to DHL Express. Tracking number: 7482-9910-3341.",
      "Package contents: 1x Keychron Q1 Max (Shell White, Gateron Banana Switches) and 1x Coiled Aviator Cable.",
      "Estimated delivery window: Thursday between 1:00 PM and 5:00 PM. Signature release is optional through the carrier portal.",
    ],
    receivedAt: "Yesterday, 6:14 PM",
    category: "Purchases",
    subcategory: "Shipping",
    confidence: 0.96,
    unread: false,
  },
  {
    id: "em-05",
    senderName: "Nordic Air",
    senderEmail: "itinerary@nordicair.example",
    subject: "Flight Confirmation NA-412: Zurich (ZRH) → Stockholm (ARN)",
    preview:
      "Booking reference XK9P2M confirmed. Departure Dec 14 at 08:35 CET from Terminal 2, Seat 11A.",
    body: [
      "Thank you for flying with Nordic Air. Your reservation XK9P2M is confirmed and ticketed.",
      "Outbound Flight NA-412: Sunday, December 14 — Depart Zurich (ZRH) at 08:35 CET, Arrive Stockholm Arlanda (ARN) at 11:05 CET. Cabin: Economy Flex, Seat 11A, 1 carry-on + 1 checked bag included.",
      "Online check-in opens 24 hours prior to departure. Please arrive at Terminal 2 at least 90 minutes before boarding.",
    ],
    receivedAt: "Yesterday, 2:40 PM",
    category: "Travel",
    subcategory: "Flights",
    confidence: 0.99,
    unread: true,
  },
  {
    id: "em-06",
    senderName: "GitHub Security",
    senderEmail: "noreply@github.com",
    subject: "[Security Alert] New passkey added to your account",
    preview:
      "A hardware security key named 'YubiKey 5C NFC' was registered to your GitHub account from Linux Chrome.",
    body: [
      "Hello,",
      "A new WebAuthn passkey ('YubiKey 5C NFC') was added to your account on December 1 at 07:12 UTC from IP 198.51.100.42 (Zurich, CH).",
      "If you performed this action, no further steps are needed. We recommend keeping at least two backup recovery methods stored safely offline.",
      "If you do not recognize this activity, revoke the credential immediately from Account Settings > Password and authentication and rotate your active sessions.",
    ],
    receivedAt: "Yesterday, 11:12 AM",
    category: "Security",
    subcategory: "Alerts",
    confidence: 0.98,
    unread: true,
  },
  {
    id: "em-07",
    senderName: "Linux Foundation Training",
    senderEmail: "certifications@linuxfoundation.org",
    subject: "Congratulations! Your CKA Certification Credential Is Active",
    preview:
      "Your Certified Kubernetes Administrator exam score passed verification. Download your digital badge and certificate ID.",
    body: [
      "Congratulations on passing the Certified Kubernetes Administrator (CKA) practical examination!",
      "Your official credential ID LF-CKA-2026-90418 is now active and valid for 24 months. Employers can verify your status directly through the public registry.",
      "You can download your high-resolution certificate PDF and share your Credly badge from your learner dashboard.",
    ],
    receivedAt: "Nov 29, 4:30 PM",
    category: "Education",
    subcategory: "Certifications",
    confidence: 0.94,
    unread: false,
  },
  {
    id: "em-08",
    senderName: "Hannah Okafor",
    senderEmail: "hannah.okafor@gmail.com",
    subject: "Saturday rooftop dinner & board games at 7?",
    preview:
      "Hey! A few of us from the studio are getting together this Saturday evening at Lukas's place—let me know if you can make it.",
    body: [
      "Hey!",
      "A few of us are finally getting together this Saturday at 7:00 PM at Lukas's apartment on Elm Street for homemade ramen and a round of Brass: Birmingham.",
      "No need to bring anything elaborate, though sparkling water or dessert is always welcome. Let me know by Thursday night so Lukas knows how many bowls to prep!",
      "Hope to see you there,\nHannah",
    ],
    receivedAt: "Nov 29, 1:05 PM",
    category: "Social",
    subcategory: "Events",
    confidence: 0.93,
    unread: false,
  },
  {
    id: "em-09",
    senderName: "Dense Discovery",
    senderEmail: "kai@densediscovery.com",
    subject: "Issue #318: Calm interfaces, local-first tools & typography",
    preview:
      "This week: designing quiet software that respects attention, three open-source type foundries, and an essay on digital craft.",
    body: [
      "Welcome to Dense Discovery Issue #318.",
      "Lead essay: Why calmer productivity software wins long-term trust — eliminating notification theater in favor of crisp hierarchy and predictable keyboard flows.",
      "Plus: our favorite monospace font pairings for developer dashboards, a guide to accessible contrast ratios in Tailwind v4, and four independent climate-tech projects worth following.",
    ],
    receivedAt: "Nov 28, 9:00 AM",
    category: "Promotions",
    subcategory: "Newsletters",
    confidence: 0.92,
    unread: false,
  },
  {
    id: "em-10",
    senderName: "Account Support Notice",
    senderEmail: "urgent-verify@paypa1-resolution-center.biz",
    subject: "URGENT: Your wallet is suspended — Verify within 12 hours",
    preview:
      "Unusual activity detected. Click immediately to confirm your bank card PIN and avoid permanent account closure.",
    body: [
      "Dear Valued Customer,",
      "Our automated fraud gateway has temporarily locked your payment profile due to an unverified login attempt.",
      "To restore access within 12 hours, click the external verification mirror and enter your full card number, expiration date, and security PIN.",
      "Mailox AI flagged this message as high-confidence Phishing due to domain spoofing (paypa1-resolution-center.biz) and credential harvesting indicators.",
    ],
    receivedAt: "Nov 28, 3:22 AM",
    category: "Spam",
    subcategory: "Phishing",
    confidence: 0.99,
    unread: false,
  },
  {
    id: "em-11",
    senderName: "Lakeside Medical Clinic",
    senderEmail: "portal@lakesidemedical.org",
    subject: "Annual Preventive Lab Results & Follow-up Summary",
    preview:
      "Dr. Patel reviewed your routine blood panel from Nov 25. All metabolic and lipid markers are within normal range.",
    body: [
      "Dear Patient,",
      "Dr. Priya Patel has reviewed the results of your annual preventive wellness blood panel completed on November 25.",
      "All primary markers — including complete blood count, fasting glucose, HbA1c, and vitamin D — are within healthy reference ranges. No medication adjustments are recommended at this time.",
      "You can view the detailed lab breakdown anytime in the Lakeside Patient Portal or reply to schedule your next routine checkup.",
    ],
    receivedAt: "Nov 27, 5:48 PM",
    category: "Personal",
    subcategory: "Health",
    confidence: 0.95,
    unread: true,
  },
  {
    id: "em-12",
    senderName: "Helios Energy",
    senderEmail: "billing@heliosenergy.example",
    subject: "November Electricity Bill Due Dec 15 — $84.20",
    preview:
      "Your November electricity statement is $84.20 (312 kWh), down 8% from last month. AutoPay is scheduled for December 15.",
    body: [
      "Hello,",
      "Your November residential electricity statement is now ready. Total amount due: $84.20 for 312 kWh consumed between November 1 and November 30.",
      "Since AutoPay is enabled on your account, the balance will be drafted automatically on December 15. No manual payment is required.",
    ],
    receivedAt: "Nov 27, 10:15 AM",
    category: "Finance",
    subcategory: "Bills",
    confidence: 0.94,
    unread: false,
  },
];

export function getEmailById(id: string): MockEmail | undefined {
  return MOCK_EMAILS.find((email) => email.id === id);
}

export function getEmailsByCategory(category: MailCategory): MockEmail[] {
  if (category === "All") {
    return MOCK_EMAILS;
  }
  return MOCK_EMAILS.filter((email) => email.category === category);
}
