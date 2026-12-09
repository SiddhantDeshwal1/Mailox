import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { OAuthCallbackClient } from "@/features/auth/OAuthCallbackClient";

export const metadata: Metadata = {
  title: "OAuth Callback | Mailox",
  description: "Completing your Mailox authentication.",
};

export default function AuthCallbackPage() {
  return (
    <div className="bg-paper text-ink flex min-h-screen flex-col">
      <header className="border-hairline bg-card/80 border-b backdrop-blur-xs">
        <div className="mx-auto flex h-16 w-full max-w-5xl items-center justify-between px-4 sm:px-6">
          <Link
            href="/"
            className="focus-visible:ring-accent inline-flex items-center rounded-md focus-visible:ring-2 focus-visible:outline-none"
          >
            <BrandLogo size="md" />
          </Link>
        </div>
      </header>

      <main className="flex flex-1 items-center justify-center px-4 py-12 sm:px-6">
        <div className="border-hairline bg-card w-full max-w-md rounded-xl border p-6 sm:p-8">
          <Suspense
            fallback={
              <div className="text-ink-secondary flex items-center justify-center gap-2 py-8 text-sm">
                <Loader2
                  className="text-accent h-4 w-4 animate-spin"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span>Completing authentication...</span>
              </div>
            }
          >
            <OAuthCallbackClient />
          </Suspense>
        </div>
      </main>
    </div>
  );
}
