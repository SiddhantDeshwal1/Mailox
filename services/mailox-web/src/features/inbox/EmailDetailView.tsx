import Link from "next/link";
import {
  Archive,
  ExternalLink,
  FolderInput,
  Forward,
  Reply,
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
    <article className="bg-card flex h-full flex-col">
      <div className="border-hairline bg-card border-b px-6 py-5">
        <div className="flex items-start justify-between gap-4">
          <h1 className="text-ink min-w-0 flex-1 font-serif text-xl font-normal tracking-[-0.015em] sm:text-2xl">
            {email.subject}
          </h1>
          {fullViewHref ? (
            <Link
              href={fullViewHref}
              className="border-hairline bg-paper text-ink-secondary hover:border-hairline-strong hover:bg-raised hover:text-ink focus-visible:ring-accent inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
            >
              <span>Open full view</span>
              <ExternalLink
                className="text-ink-muted h-3.5 w-3.5"
                strokeWidth={1.5}
                aria-hidden="true"
              />
            </Link>
          ) : null}
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className="border-hairline bg-raised/70 text-ink-secondary flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border text-xs font-medium"
              aria-hidden="true"
            >
              {initials}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-ink text-sm font-medium">
                  {email.senderName}
                </span>
                {email.unread ? (
                  <span className="text-accent inline-flex items-center gap-1.5 text-xs font-medium">
                    <span
                      className="bg-accent h-1.5 w-1.5 rounded-full"
                      aria-hidden="true"
                    />
                    <span>Unread</span>
                  </span>
                ) : null}
              </div>
              <p className="text-ink-muted truncate font-mono text-xs">
                {email.senderEmail}
              </p>
            </div>
          </div>

          <time className="text-ink-muted font-mono text-xs tabular-nums">
            {email.receivedAt}
          </time>
        </div>

        <div
          aria-label="AI Classification summary"
          className="border-hairline bg-paper mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-2.5"
        >
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-ink-secondary text-xs font-medium">
              Classification
            </span>
            <CategoryBadge
              category={email.category}
              subcategory={email.subcategory}
              size="md"
            />
          </div>
          <span className="text-ink-secondary font-mono text-xs font-medium tabular-nums">
            {confidencePercent}% confidence
          </span>
        </div>
      </div>

      <div className="border-hairline bg-paper/60 flex flex-wrap items-center justify-between gap-2 border-b px-6 py-2.5">
        <div
          className="flex flex-wrap items-center gap-2"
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
              className="border-hairline bg-card text-ink-muted inline-flex cursor-not-allowed items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium opacity-75"
            >
              <Icon
                className="text-ink-muted h-4 w-4"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span>{label}</span>
            </button>
          ))}
        </div>
        <PreviewBadge label="Preview" />
      </div>

      <div className="bg-card flex-1 overflow-y-auto px-6 py-6">
        <div className="text-ink max-w-2xl space-y-4 text-[15px] leading-[1.65]">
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
