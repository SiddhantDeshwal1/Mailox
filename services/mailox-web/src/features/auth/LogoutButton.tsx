"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, LogOut } from "lucide-react";

export interface LogoutButtonProps {
  className?: string;
  variant?: "sidebar" | "header";
}

export function LogoutButton({
  className,
  variant = "header",
}: LogoutButtonProps) {
  const router = useRouter();
  const [isSigningOut, setIsSigningOut] = useState(false);

  async function handleLogout() {
    if (isSigningOut) {
      return;
    }

    setIsSigningOut(true);
    try {
      const response = await fetch("/api/auth/logout", {
        method: "POST",
      });

      if (response && !response.ok) {
        return;
      }

      router.replace("/login");
      router.refresh();
    } catch {
      // Leave user on page so they can retry if the network request fails.
    } finally {
      setIsSigningOut(false);
    }
  }

  const variantClasses =
    variant === "sidebar"
      ? "flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-zinc-700 transition-colors hover:bg-stone-200/70 hover:text-zinc-950 focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60"
      : "inline-flex items-center gap-2 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-sm font-medium text-zinc-700 shadow-xs transition-colors hover:border-stone-300 hover:bg-stone-50 hover:text-zinc-950 focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60";

  const combinedClassName = [variantClasses, className]
    .filter(Boolean)
    .join(" ");

  return (
    <button
      type="button"
      onClick={handleLogout}
      disabled={isSigningOut}
      aria-busy={isSigningOut}
      className={combinedClassName}
    >
      {isSigningOut ? (
        <>
          <Loader2
            className="h-4 w-4 shrink-0 animate-spin"
            aria-hidden="true"
          />
          <span>Signing out...</span>
        </>
      ) : (
        <>
          <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Sign out</span>
        </>
      )}
    </button>
  );
}

export default LogoutButton;
