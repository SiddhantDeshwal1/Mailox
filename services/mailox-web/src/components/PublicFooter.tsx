import Link from "next/link";
import { BrandLogo } from "@/components/BrandLogo";

export interface PublicFooterProps {
  compact?: boolean;
}

export function PublicFooter({ compact = false }: PublicFooterProps) {
  if (compact) {
    return (
      <footer className="border-hairline text-ink-muted border-t py-4">
        <div className="mx-auto flex max-w-5xl flex-col items-center justify-between gap-2 px-4 text-xs sm:flex-row sm:px-6">
          <span>Mailox workspace · Same-origin session</span>
          <nav
            aria-label="Legal navigation"
            className="text-ink-secondary flex flex-wrap items-center justify-center gap-4 font-medium"
          >
            <Link
              href="/privacy"
              className="hover:text-ink focus-visible:ring-accent rounded-md py-0.5 transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
            >
              Privacy Policy
            </Link>
            <Link
              href="/terms"
              className="hover:text-ink focus-visible:ring-accent rounded-md py-0.5 transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
            >
              Terms of Service
            </Link>
            <Link
              href="/legal"
              className="hover:text-ink focus-visible:ring-accent rounded-md py-0.5 transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
            >
              Legal Index
            </Link>
          </nav>
        </div>
      </footer>
    );
  }

  return (
    <footer className="border-hairline bg-paper border-t py-6">
      <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-4 px-4 sm:flex-row sm:items-center sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-center gap-3">
          <BrandLogo size="sm" />
          <span className="text-ink-muted text-xs">Automated email triage</span>
        </div>

        <nav
          aria-label="Footer navigation"
          className="text-ink-secondary flex flex-wrap items-center gap-x-6 gap-y-2 text-xs font-medium"
        >
          <Link
            href="/privacy"
            className="hover:text-ink focus-visible:ring-accent rounded-md py-1 transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
          >
            Privacy Policy
          </Link>
          <Link
            href="/terms"
            className="hover:text-ink focus-visible:ring-accent rounded-md py-1 transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
          >
            Terms of Service
          </Link>
          <Link
            href="/legal"
            className="hover:text-ink focus-visible:ring-accent rounded-md py-1 transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
          >
            Legal Index
          </Link>
          <Link
            href="/signup"
            className="hover:text-ink focus-visible:ring-accent rounded-md py-1 transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
          >
            Create account
          </Link>
          <Link
            href="/login"
            className="hover:text-ink focus-visible:ring-accent rounded-md py-1 transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
          >
            Sign in
          </Link>
          <Link
            href="/inbox"
            className="hover:text-ink focus-visible:ring-accent rounded-md py-1 transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none"
          >
            Inbox
          </Link>
        </nav>
      </div>
    </footer>
  );
}
