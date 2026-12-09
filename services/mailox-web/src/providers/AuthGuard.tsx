"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { refreshSession } from "@/lib/apiClient";
import { useAuthStore } from "@/stores/authStore";

export interface AuthGuardProps {
  mode: "protected" | "guest";
  redirectTo?: string;
  children: React.ReactNode;
}

export function AuthGuard({
  mode,
  redirectTo = "/inbox",
  children,
}: AuthGuardProps) {
  const router = useRouter();
  const pathname = usePathname();
  const accessToken = useAuthStore((state) => state.accessToken);
  const status = useAuthStore((state) => state.status);
  const user = useAuthStore((state) => state.user);

  useEffect(() => {
    if (status === "unknown" && !accessToken) {
      void refreshSession();
    }
  }, [status, accessToken]);

  useEffect(() => {
    if (mode === "protected" && status === "unauthenticated") {
      const search =
        typeof window !== "undefined" ? window.location.search : "";
      const nextTarget = `${pathname || "/inbox"}${search}`;
      router.replace(`/login?next=${encodeURIComponent(nextTarget)}`);
      return;
    }

    if (mode === "guest" && status === "authenticated" && accessToken && user) {
      router.replace(redirectTo);
    }
  }, [mode, status, accessToken, user, pathname, redirectTo, router]);

  if (mode === "protected") {
    if (status !== "authenticated" || !accessToken || !user) {
      return (
        <div
          role="status"
          aria-live="polite"
          className="bg-paper text-ink flex min-h-screen flex-col items-center justify-center gap-4 px-4"
        >
          <BrandLogo size="md" />
          <div className="text-ink-secondary flex items-center gap-2 text-sm">
            <Loader2
              className="text-accent h-4 w-4 animate-spin"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span>
              {status === "unauthenticated"
                ? "Redirecting to sign in..."
                : "Restoring workspace session..."}
            </span>
          </div>
        </div>
      );
    }

    return <>{children}</>;
  }

  if (
    status === "unknown" ||
    (status === "authenticated" && accessToken && user)
  ) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="bg-paper text-ink flex min-h-screen flex-col items-center justify-center gap-4 px-4"
      >
        <BrandLogo size="md" />
        <div className="text-ink-secondary flex items-center gap-2 text-sm">
          <Loader2
            className="text-accent h-4 w-4 animate-spin"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span>
            {status === "authenticated"
              ? "Opening your workspace..."
              : "Checking session..."}
          </span>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
