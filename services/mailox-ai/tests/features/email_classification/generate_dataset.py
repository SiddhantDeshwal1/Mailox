#!/usr/bin/env python3
"""Generate or sanitize synthetic email classification test datasets.

Consolidates synthetic dataset generation and reference-leak sanitization
into a single CLI-driven test utility for ``mailox-ai``.
"""

from __future__ import annotations

import argparse
import datetime
import random
import re
import sys
from collections.abc import Sequence
from pathlib import Path

DEFAULT_OUTPUT_DIR = Path(__file__).resolve().parent / "email_dataset"
NUMBERED_EMAIL_RE = re.compile(r"^\d+\.txt$")
REF_LEAK_RE = re.compile(r"Ref: [A-Z]+-[A-Z]+-\d+")

TAXONOMY: dict[str, list[str]] = {
    "Work": [
        "Meetings",
        "Projects",
        "Payroll",
        "Clients",
        "Recruitment",
        "Schedules",
        "Memos",
        "Approvals",
        "Training",
        "Reviews",
        "Expenses",
        "Contracts",
        "Strategy",
        "Equipment",
        "Onboarding",
        "Operations",
        "Others",
    ],
    "Finance": [
        "Banking",
        "Investments",
        "Taxes",
        "Bills",
        "Loans",
        "Insurance",
        "Crypto",
        "Mortgages",
        "Grants",
        "Others",
    ],
    "Purchases": [
        "Orders",
        "Shipping",
        "Subscriptions",
        "Refunds",
        "Groceries",
        "Services",
        "Receipts",
        "Invoices",
        "Memberships",
        "Others",
    ],
    "Travel": [
        "Flights",
        "Hotels",
        "Transit",
        "Itineraries",
        "Visas",
        "Rewards",
        "Trains",
        "Cruises",
        "Rentals",
        "Others",
    ],
    "Education": [
        "Classes",
        "Assignments",
        "Notices",
        "Exams",
        "Certifications",
        "Grades",
        "Alumni",
        "Scholarships",
        "Admissions",
        "Others",
    ],
    "Security": [
        "Verification",
        "Passwords",
        "Alerts",
        "Privacy",
        "Fraud",
        "Devices",
        "Backups",
        "Breaches",
        "Compliance",
        "Others",
    ],
    "Social": [
        "Family",
        "Friends",
        "Platforms",
        "Events",
        "Groups",
        "Dating",
        "Networking",
        "Forums",
        "Messages",
        "Others",
    ],
    "Promotions": [
        "Newsletters",
        "Sales",
        "Updates",
        "Surveys",
        "Charity",
        "Giveaways",
        "Coupons",
        "Campaigns",
        "Partnerships",
        "Others",
    ],
    "Spam": [
        "Phishing",
        "Scams",
        "Junk",
        "Fakes",
        "Malware",
        "Clickbait",
        "Spoofing",
        "Blackmail",
        "Others",
    ],
    "Personal": [
        "Health",
        "Fitness",
        "Legal",
        "Housing",
        "Pets",
        "Hobbies",
        "Civic",
        "Medical",
        "Auto",
        "Others",
    ],
}

ATTACHMENT_PREFIXES: tuple[str, ...] = (
    "Document",
    "Report",
    "Summary",
    "Details",
    "Invoice_Draft",
    "Brief",
    "Scan",
)
ATTACHMENT_EXTENSIONS: tuple[str, ...] = (".pdf", ".docx", ".xlsx")


class SimpleFaker:
    """Lightweight deterministic-friendly synthetic data generator."""

    def __init__(self) -> None:
        self.first_names = [
            "James",
            "Mary",
            "John",
            "Patricia",
            "Robert",
            "Jennifer",
            "Michael",
            "Linda",
            "William",
            "Elizabeth",
            "David",
            "Barbara",
            "Richard",
            "Susan",
            "Joseph",
            "Jessica",
            "Thomas",
            "Sarah",
            "Charles",
            "Karen",
        ]
        self.last_names = [
            "Smith",
            "Johnson",
            "Williams",
            "Brown",
            "Jones",
            "Garcia",
            "Miller",
            "Davis",
            "Rodriguez",
            "Martinez",
            "Hernandez",
            "Lopez",
            "Gonzalez",
            "Wilson",
            "Anderson",
            "Thomas",
            "Taylor",
            "Moore",
            "Jackson",
            "Martin",
        ]
        self.companies = [
            "Acme Corp",
            "Globex",
            "Soylent Corp",
            "Initech",
            "Umbrella Corp",
            "Cyberdyne",
            "Massive Dynamic",
            "Hooli",
            "Vehement Capital",
            "Stark Ind",
            "Wayne Ent",
            "Oscorp",
        ]
        self.domains = [
            "example.com",
            "test.net",
            "demo.org",
            "company.co",
            "biz.info",
            "secure-bank.net",
            "fast-shipping.com",
            "edu-mail.org",
            "gov-service.us",
            "cloud-host.io",
        ]

    def name(self) -> str:
        return f"{random.choice(self.first_names)} {random.choice(self.last_names)}"

    def email(self, name: str | None = None) -> str:
        if not name:
            name = self.name()
        local = name.lower().replace(" ", ".")
        domain = random.choice(self.domains)
        return f"{local}@{domain}"

    def company(self) -> str:
        return random.choice(self.companies)

    def date(self) -> str:
        start_date = datetime.date(2023, 1, 1)
        end_date = datetime.date(2024, 12, 31)
        days_between_dates = (end_date - start_date).days
        random_number_of_days = random.randrange(days_between_dates)
        random_date = start_date + datetime.timedelta(days=random_number_of_days)
        return random_date.strftime("%a, %d %b %Y")

    def sentence(self) -> str:
        words = [
            "lorem",
            "ipsum",
            "dolor",
            "sit",
            "amet",
            "consectetur",
            "adipiscing",
            "elit",
            "sed",
            "do",
            "eiusmod",
            "tempor",
            "incididunt",
            "ut",
            "labore",
            "et",
            "dolore",
            "magna",
            "aliqua",
            "ut",
            "enim",
            "ad",
            "minim",
            "veniam",
        ]
        return " ".join(random.choices(words, k=random.randint(5, 12))).capitalize() + "."

    def paragraph(self) -> str:
        return " ".join(self.sentence() for _ in range(random.randint(3, 6)))


TEMPLATES: dict[str, str] = {
    "Work:Meetings": """Subject: Meeting Reminder: {topic}

Hi Team,

Just a reminder about our {topic} meeting scheduled for {date}. We will be discussing the Q3 roadmap and budget allocation. Please ensure your slides are updated.

Best,
{sender}""",
    "Work:Projects": """Subject: Project Update: {project_name}

Hi All,

The latest build for {project_name} has been deployed to staging. Please review the attached changelog. We need sign-off by EOD Friday.

Regards,
{sender}""",
    "Work:Payroll": """Subject: Payroll Confirmation - {date}

Dear Employee,

Your payslip for the period ending {date} is now available for download. Please log in to the portal to view details.

HR Team""",
    "Finance:Banking": """Subject: Account Alert: Unusual Activity

Dear Customer,

We detected a login attempt from a new device on {date}. If this was not you, please secure your account immediately.

Security Team""",
    "Finance:Bills": """Subject: Invoice Due: INV-{id}

Dear Customer,

Please find attached the invoice for services rendered. The total amount due is ${amount}. Payment is due by {date}.

Accounts Receivable""",
    "Purchases:Orders": """Subject: Order Confirmation #{id}

Hi {name},

Thanks for your order! We are processing it now. You will receive another email when it ships.

Order Details:
Item: {item}
Total: ${amount}

Customer Service""",
    "Purchases:Shipping": """Subject: Your package has shipped! Trk: {id}

Hi {name},

Great news! Your order is on its way. Track your package here: http://track.com/{id}. Expected delivery: {date}.

Shipping Dept""",
    "Travel:Flights": """Subject: Flight Confirmation: {id}

Dear {name},

Your flight to Paris is confirmed. Booking Ref: {id}. Departure: {date} at 10:00 AM. Please arrive 3 hours early.

Airline Reservations""",
    "Travel:Hotels": """Subject: Hotel Booking: {hotel_name}

Dear Guest,

Your reservation at {hotel_name} for {date} is confirmed. Check-in is at 3 PM.

Concierge""",
    "Security:Verification": """Subject: Your Verification Code: {code}

Hello,

Use code {code} to verify your login. This code expires in 10 minutes. Do not share it with anyone.

Security Team""",
    "Security:Alerts": """Subject: Security Alert: Password Changed

Hi {name},

The password for your account was changed on {date}. If you did not make this change, contact support immediately.

Trust & Safety""",
    "Spam:Phishing": """Subject: URGENT: Account Suspended!

Dear User,

Your account has been flagged for suspicious activity. Click here to verify your identity or your account will be deleted in 24 hours.

Admin""",
    "Spam:Scams": """Subject: You won $1,000,000!

CONGRATULATIONS!

You have been selected as the winner of our grand prize. Reply with your bank details to claim your money now!

Prize Center""",
}

GENERIC_TEMPLATE = """Subject: {subject}

Dear {name},

I am writing regarding the {topic}. {body}

Please let me know if you have any questions.

Best regards,
{sender}
{company}"""


def generate_random_attachment() -> str:
    """Return a non-revealing attachment reference line."""
    prefix = random.choice(ATTACHMENT_PREFIXES)
    num = random.randint(1000, 9999)
    ext = random.choice(ATTACHMENT_EXTENSIONS)
    return f"Attachment: {prefix}_{num}{ext}"


def generate_metadata(category: str) -> str:
    """Build realistic category-specific metadata without leaking labels."""
    if category == "Purchases":
        return (
            f"Order ID: ORD-{random.randint(100000, 999999)}\n"
            f"Tracking: TRK-{random.randint(100000000, 999999999)}"
        )
    if category == "Finance":
        return (
            f"Invoice: INV-2024-{random.randint(1000, 9999)}\n"
            f"Account: XXXX-{random.randint(1000, 9999)}"
        )
    if category == "Travel":
        pnr = (
            f"{random.choice('ABCDEFGHIJKLMNOPQRSTUVWXYZ')}"
            f"{random.randint(100, 999)}"
            f"{random.choice('ABCDEFGHIJKLMNOPQRSTUVWXYZ')}"
        )
        flight = f"{random.choice(['AA', 'DL', 'UA'])}{random.randint(100, 999)}"
        return f"PNR: {pnr}\nFlight: {flight}"
    if category == "Security":
        return (
            f"Case ID: SEC-{random.randint(10000, 99999)}\n"
            f"Device: {random.choice(['iPhone 15', 'Pixel 8', 'MacBook Pro'])}\n"
            f"Location: {random.choice(['London, UK', 'New York, USA', 'Tokyo, JP'])}"
        )
    return generate_random_attachment()


def generate_email_content(faker: SimpleFaker, category: str, subcategory: str) -> str:
    """Render one synthetic email with realistic headers, body, and padding."""
    key = f"{category}:{subcategory}"
    sender_name = faker.name()
    recipient_name = faker.name()
    company = faker.company()
    date_str = faker.date()

    if key in TEMPLATES:
        content = TEMPLATES[key].format(
            topic=subcategory,
            date=date_str,
            sender=sender_name,
            project_name=f"Project-{random.randint(100, 999)}",
            name=recipient_name,
            id=f"{random.randint(10000, 99999)}",
            amount=f"{random.randint(50, 500)}",
            item=f"Widget-{random.randint(1, 9)}",
            hotel_name=f"{faker.last_names[0]} Hotel",
            code=f"{random.randint(100000, 999999)}",
        )
        if not content.startswith("From:"):
            header = (
                f'From: "{sender_name}" <{faker.email(sender_name)}>\n'
                f'To: "{recipient_name}" <{faker.email(recipient_name)}>\n'
                f"Date: {date_str} 09:00:00 +0000\n"
            )
            content = header + content
    else:
        subject = f"Regarding {subcategory} - {faker.company()}"
        body = f"{faker.paragraph()}\n\n{faker.paragraph()}"
        header = (
            f'From: "{sender_name}" <{faker.email(sender_name)}>\n'
            f'To: "{recipient_name}" <{faker.email(recipient_name)}>\n'
            f"Date: {date_str} 10:30:00 +0000\n"
        )
        content = header + GENERIC_TEMPLATE.format(
            subject=subject,
            name=recipient_name,
            topic=subcategory,
            body=body,
            sender=sender_name,
            company=company,
        )

    content += f"\n\n{generate_metadata(category)}"

    current_words = len(content.split())
    needed = random.randint(180, 350) - current_words
    if needed > 0:
        filler = "\n\n" + "=" * 20 + "\n"
        filler += (
            "CONFIDENTIALITY NOTICE: The contents of this email message and any "
            "attachments are intended solely for the addressee(s) and may contain "
            "confidential and/or privileged information and may be legally protected "
            "from disclosure. "
        )
        filler += faker.paragraph()
        filler += (
            "\n\nIf you are not the intended recipient of this message or their agent, "
            "or if this message has been addressed to you in error, please immediately "
            "alert the sender by reply email and then delete this message and any "
            "attachments. "
        )
        filler += faker.paragraph()
        content += filler

        while len(content.split()) < 180:
            content += "\n\n" + faker.paragraph()

    return content


def _balanced_label_pairs(count: int) -> list[tuple[str, str]]:
    """Build a shuffled list of ``count`` (category, subcategory) pairs."""
    all_pairs = [
        (cat, sub)
        for cat, subcats in TAXONOMY.items()
        for sub in subcats
    ]
    repeats = (count // len(all_pairs)) + 1
    pool = all_pairs * repeats
    random.shuffle(pool)
    return pool[:count]


def run_generate(output_dir: Path, count: int, overwrite: bool) -> int:
    """Generate ``count`` synthetic emails and ``answer.txt``."""
    if count <= 0:
        print("ERROR: --count must be a positive integer.", file=sys.stderr)
        return 1

    if output_dir.exists() and not overwrite:
        existing_answer = (output_dir / "answer.txt").exists()
        existing_emails = any(
            NUMBERED_EMAIL_RE.match(p.name)
            for p in output_dir.iterdir()
            if p.is_file()
        )
        if existing_answer or existing_emails:
            print(
                f"ERROR: Dataset files already exist in {output_dir}. "
                "Re-run with --overwrite to replace existing files.",
                file=sys.stderr,
            )
            return 1

    output_dir.mkdir(parents=True, exist_ok=True)
    faker = SimpleFaker()
    label_pairs = _balanced_label_pairs(count)
    pad_width = max(3, len(str(count)))
    answers: list[str] = []

    for idx, (cat, sub) in enumerate(label_pairs, start=1):
        filepath = output_dir / f"{idx:0{pad_width}d}.txt"
        filepath.write_text(
            generate_email_content(faker, cat, sub), encoding="utf-8"
        )
        answers.append(f"{cat},{sub}")

    answer_file = output_dir / "answer.txt"
    answer_file.write_text("\n".join(answers) + "\n", encoding="utf-8")
    print(f"Generated {count} emails and {answer_file}")
    return 0


def run_sanitize_refs(output_dir: Path, overwrite: bool) -> int:
    """Replace leaking ``Ref: CATEGORY-SUBCATEGORY-XXX`` markers in existing emails."""
    if not output_dir.is_dir():
        print(f"ERROR: Output directory not found: {output_dir}", file=sys.stderr)
        return 1

    email_files = sorted(
        p
        for p in output_dir.iterdir()
        if p.is_file() and p.suffix == ".txt" and p.name != "answer.txt"
    )
    matched = 0
    updated = 0

    for filepath in email_files:
        content = filepath.read_text(encoding="utf-8")
        if not REF_LEAK_RE.search(content):
            continue
        matched += 1
        if not overwrite:
            continue
        new_content = REF_LEAK_RE.sub(
            lambda _m: generate_random_attachment(), content
        )
        filepath.write_text(new_content, encoding="utf-8")
        updated += 1

    if not overwrite:
        print(
            f"Dry-run: {matched} of {len(email_files)} file(s) contain leaking "
            "Ref markers. Pass --overwrite to rewrite them."
        )
        return 0

    print(f"Sanitized {updated} of {len(email_files)} file(s) in {output_dir}.")
    return 0


def build_parser() -> argparse.ArgumentParser:
    """Create the CLI argument parser."""
    parser = argparse.ArgumentParser(
        description=(
            "Generate synthetic email classification datasets or sanitize "
            "leaking reference markers in existing datasets."
        )
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=None,
        help="Optional PRNG seed for reproducible generation/sanitization.",
    )
    parser.add_argument(
        "--count",
        type=int,
        default=212,
        help="Number of synthetic emails to generate in generate mode (default: 212).",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=DEFAULT_OUTPUT_DIR,
        help=(
            "Target dataset directory (default: "
            "services/mailox-ai/tests/features/email_classification/email_dataset "
            "resolved relative to this script)."
        ),
    )
    parser.add_argument(
        "--mode",
        choices=("generate", "sanitize-refs"),
        default="generate",
        help="Operation mode: generate synthetic emails or sanitize Ref markers.",
    )
    parser.add_argument(
        "--overwrite",
        action="store_true",
        help="Allow overwriting existing dataset files or modifying files in-place.",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    """CLI entry point."""
    parser = build_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)

    if args.seed is not None:
        random.seed(args.seed)

    output_dir = args.output_dir.resolve()
    if args.mode == "generate":
        return run_generate(output_dir, args.count, args.overwrite)
    return run_sanitize_refs(output_dir, args.overwrite)


if __name__ == "__main__":
    sys.exit(main())
