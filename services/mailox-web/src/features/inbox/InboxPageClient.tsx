"use client";

import { InboxShell } from "@/features/inbox/InboxShell";
import type { MockEmail } from "@/lib/mock-data/emails";
import { AuthGuard } from "@/providers/AuthGuard";
import { useAuthStore } from "@/stores/authStore";

export interface InboxPageClientProps {
  emails: MockEmail[];
}

function AuthenticatedInbox({ emails }: InboxPageClientProps) {
  const user = useAuthStore((state) => state.user);
  const workspace = useAuthStore((state) => state.workspace);

  if (!user) {
    return null;
  }

  return <InboxShell user={user} workspace={workspace} emails={emails} />;
}

export function InboxPageClient({ emails }: InboxPageClientProps) {
  return (
    <AuthGuard mode="protected">
      <AuthenticatedInbox emails={emails} />
    </AuthGuard>
  );
}
