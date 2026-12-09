import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { LogoutButton } from "@/features/auth/LogoutButton";
import { EmailDetailView } from "@/features/inbox/EmailDetailView";
import { getCurrentSession } from "@/lib/auth";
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
  const session = await getCurrentSession();
  if (!session) {
    redirect("/login");
  }

  const { id } = await params;
  const email = getEmailById(id);

  if (!email) {
    notFound();
  }

  return (
    <div className="bg-paper text-ink flex min-h-screen flex-col">
      <header className="border-hairline bg-card h-14 border-b">
        <div className="mx-auto flex h-full w-full max-w-5xl items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-center gap-4">
            <Link
              href="/inbox"
              className="border-hairline bg-paper text-ink-secondary hover:border-hairline-strong hover:bg-raised hover:text-ink focus-visible:ring-accent inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
            >
              <ArrowLeft
                className="text-ink-muted h-4 w-4"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span>Back to Inbox</span>
            </Link>
            <Link
              href="/inbox"
              className="focus-visible:ring-accent hidden items-center rounded-md focus-visible:ring-2 focus-visible:outline-none sm:inline-flex"
            >
              <BrandLogo size="sm" />
            </Link>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-ink-muted hidden font-mono text-xs md:inline">
              {session.user.email}
            </span>
            <LogoutButton />
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-4 py-6 sm:px-6">
        <div className="border-hairline bg-card flex flex-1 flex-col overflow-hidden rounded-xl border">
          <EmailDetailView email={email} />
        </div>
      </main>
    </div>
  );
}
