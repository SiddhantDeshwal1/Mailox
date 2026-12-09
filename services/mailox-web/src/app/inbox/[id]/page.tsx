import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { InboxDetailClient } from "@/features/inbox/InboxDetailClient";
import { getEmailById } from "@/lib/mock-data/emails";

interface InboxDetailPageProps {
  params: Promise<{ id: string }>;
}

export async function generateMetadata({
  params,
}: InboxDetailPageProps): Promise<Metadata> {
  const { id } = await params;
  const email = getEmailById(id);

  if (!email) {
    return {
      title: "Message not found | Mailox",
    };
  }

  return {
    title: `${email.subject} | Mailox`,
    description: email.preview,
  };
}

export default async function InboxDetailPage({
  params,
}: InboxDetailPageProps) {
  const { id } = await params;
  const email = getEmailById(id);

  if (!email) {
    notFound();
  }

  return <InboxDetailClient email={email} />;
}
