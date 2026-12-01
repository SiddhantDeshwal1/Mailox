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
    <div className="flex min-h-screen flex-col bg-stone-50 text-zinc-900">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-4">
            <Link
              href="/inbox"
              className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-3 py-1.5 text-sm font-medium text-zinc-700 transition-colors hover:border-stone-300 hover:bg-stone-100 hover:text-zinc-950 focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:outline-none"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span>Back to Inbox</span>
            </Link>
            <Link
              href="/inbox"
              className="hidden items-center rounded-md focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:outline-none sm:inline-flex"
            >
              <BrandLogo size="sm" />
            </Link>
          </div>

          <div className="flex items-center gap-3">
            <span className="hidden font-mono text-xs text-zinc-500 md:inline">
              {session.user.email}
            </span>
            <LogoutButton />
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-4 py-6 sm:px-6">
        <div className="flex flex-1 flex-col overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-xs">
          <EmailDetailView email={email} />
        </div>
      </main>
    </div>
  );
}
