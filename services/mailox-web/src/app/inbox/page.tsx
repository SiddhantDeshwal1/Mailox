import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { InboxShell } from "@/features/inbox/InboxShell";
import { getCurrentSession } from "@/lib/auth";
import { MOCK_EMAILS } from "@/lib/mock-data/emails";

export const metadata: Metadata = {
  title: "Inbox | Mailox",
  description:
    "AI-organized inbox with hierarchical email categories and preview workspace.",
};

export default async function InboxPage() {
  const session = await getCurrentSession();
  if (!session) {
    redirect("/login?next=/inbox");
  }

  return <InboxShell user={session.user} emails={MOCK_EMAILS} />;
}
