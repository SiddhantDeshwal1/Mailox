import type { Metadata } from "next";
import { InboxPageClient } from "@/features/inbox/InboxPageClient";
import { MOCK_EMAILS } from "@/lib/mock-data/emails";

export const metadata: Metadata = {
  title: "Inbox | Mailox",
  description:
    "AI-organized inbox with hierarchical email categories and preview workspace.",
};

export default function InboxPage() {
  return <InboxPageClient emails={MOCK_EMAILS} />;
}
