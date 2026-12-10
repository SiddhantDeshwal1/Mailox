"use client";

import { useEffect, useState } from "react";
import { InboxShell } from "@/features/inbox/InboxShell";
import {
  DEFAULT_AUTH_CAPABILITIES,
  fetchAuthCapabilities,
} from "@/lib/apiClient";
import type { AuthCapabilities } from "@/lib/auth/types";
import type { MockEmail } from "@/lib/mock-data/emails";
import { AuthGuard } from "@/providers/AuthGuard";
import { useAuthStore } from "@/stores/authStore";

export interface InboxPageClientProps {
  emails: MockEmail[];
  initialCapabilities?: AuthCapabilities;
  initialMailboxConnectStatus?: string | null;
}

function AuthenticatedInbox({
  emails,
  initialCapabilities,
  initialMailboxConnectStatus = null,
}: InboxPageClientProps) {
  const user = useAuthStore((state) => state.user);
  const workspace = useAuthStore((state) => state.workspace);
  const [capabilities, setCapabilities] = useState<AuthCapabilities>(
    initialCapabilities ?? DEFAULT_AUTH_CAPABILITIES
  );
  const [mailboxConnectStatus, setMailboxConnectStatus] = useState<
    string | null
  >(initialMailboxConnectStatus);

  useEffect(() => {
    if (typeof window !== "undefined" && !initialMailboxConnectStatus) {
      const params = new URLSearchParams(window.location.search);
      const connectParam = params.get("mailbox_connect");
      if (connectParam) {
        setMailboxConnectStatus(connectParam);
      }
    }
  }, [initialMailboxConnectStatus]);

  useEffect(() => {
    if (initialCapabilities) {
      return;
    }
    let cancelled = false;
    void fetchAuthCapabilities().then((caps) => {
      if (!cancelled) {
        setCapabilities(caps);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [initialCapabilities]);

  if (!user) {
    return null;
  }

  return (
    <InboxShell
      user={user}
      workspace={workspace}
      emails={emails}
      gmailConnectEnabled={Boolean(capabilities.gmail_connect_enabled)}
      aiEnabled={Boolean(capabilities.ai_enabled)}
      mailboxConnectStatus={mailboxConnectStatus}
    />
  );
}

export function InboxPageClient({
  emails,
  initialCapabilities,
  initialMailboxConnectStatus,
}: InboxPageClientProps) {
  return (
    <AuthGuard mode="protected">
      <AuthenticatedInbox
        emails={emails}
        initialCapabilities={initialCapabilities}
        initialMailboxConnectStatus={initialMailboxConnectStatus}
      />
    </AuthGuard>
  );
}
