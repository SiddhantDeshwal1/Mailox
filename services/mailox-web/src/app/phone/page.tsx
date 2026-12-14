import type { Metadata } from "next";
import { PhoneWorkspace } from "@/components/blocks/chat-template";
import { WorkspaceShell } from "@/features/inbox/WorkspaceSidebar";
import { AuthGuard } from "@/providers/AuthGuard";

export const metadata: Metadata = {
  title: "Phone | Mailox",
  description:
    "Workspace dialer, encrypted voice calls, and recent call history in Mailox.",
};

export default function PhonePage() {
  return (
    <AuthGuard mode="protected">
      <WorkspaceShell activeSection="phone">
        <PhoneWorkspace />
      </WorkspaceShell>
    </AuthGuard>
  );
}
