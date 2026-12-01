import Link from "next/link";
import {
  Archive,
  ExternalLink,
  FolderInput,
  Forward,
  Mail,
  Reply,
  Sparkles,
  Trash2,
} from "lucide-react";
import { CategoryBadge } from "@/components/CategoryBadge";
import { PreviewBadge } from "@/components/PreviewBadge";
import type { MockEmail } from "@/lib/mock-data/emails";

export interface EmailDetailViewProps {
  email: MockEmail;
  fullViewHref?: string;
}

const PREVIEW_ACTIONS = [
  { label: "Reply", icon: Reply },
  { label: "Forward", icon: Forward },
  { label: "Archive", icon: Archive },
  { label: "Move", icon: FolderInput },
  { label: "Delete", icon: Trash2 },
] as const;

function getSenderInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return "?";
  }
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function EmailDetailView({ email, fullViewHref }: EmailDetailViewProps) {
  const confidencePercent = Math.round(email.confidence * 100);
  const initials = getSenderInitials(email.senderName);

  return (
    <article className="flex h-full flex-col bg-white">
      <div className="border-b border-stone-200 px-6 py-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <h1 className="text-xl font-semibold tracking-tight text-zinc-950 sm:text-2xl">
            {email.subject}
          </h1>
          {fullViewHref ? (
            <Link
              href={fullViewHref}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-3 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:border-stone-300 hover:bg-stone-100 hover:text-zinc-950 focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:outline-none"
            >
              <span>Open full view</span>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          ) : null}
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-teal-200 bg-teal-50 text-xs font-semibold text-teal-800"
              aria-hidden="true"
            >
              {initials}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="text-sm font-semibold text-zinc-950">
                  {email.senderName}
                </span>
                {email.unread ? (
                  <span className="inline-flex items-center rounded-full bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-800 ring-1 ring-teal-200/80">
                    Unread
                  </span>
                ) : null}
              </div>
              <p className="truncate font-mono text-xs text-zinc-500">
                {email.senderEmail}
              </p>
            </div>
          </div>

          <time className="inline-flex items-center gap-1.5 font-mono text-xs text-zinc-500">
            <Mail className="h-3.5 w-3.5 text-stone-400" aria-hidden="true" />
            <span>{email.receivedAt}</span>
          </time>
        </div>

        <div
          aria-label="AI Classification summary"
          className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-stone-200/90 bg-stone-50/90 px-3.5 py-2.5"
        >
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-700">
              <Sparkles
                className="h-3.5 w-3.5 text-teal-700"
                aria-hidden="true"
              />
              <span>Mailox AI</span>
            </span>
            <CategoryBadge
              category={email.category}
              subcategory={email.subcategory}
              size="md"
            />
          </div>
          <span className="font-mono text-xs font-medium text-zinc-600 tabular-nums">
            {confidencePercent}% confidence
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200/80 bg-stone-50/50 px-6 py-2.5">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="Message actions (preview)"
        >
          {PREVIEW_ACTIONS.map(({ label, icon: Icon }) => (
            <button
              key={label}
              type="button"
              disabled
              aria-disabled="true"
              title={`${label} — Preview only (backend not connected)`}
              className="inline-flex cursor-not-allowed items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-400 opacity-75"
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
        </div>
        <PreviewBadge label="Preview" />
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-6">
        <div className="max-w-2xl space-y-4 text-sm leading-relaxed text-zinc-800 sm:text-[15px]">
          {email.body.map((paragraph, index) => (
            <p key={index} className="whitespace-pre-line">
              {paragraph}
            </p>
          ))}
        </div>
      </div>
    </article>
  );
}
