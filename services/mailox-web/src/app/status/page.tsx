import type { Metadata } from "next";
import { StatusWorkspace } from "@/components/blocks/chat-template";
import { WorkspaceShell } from "@/features/inbox/WorkspaceSidebar";
import { AuthGuard } from "@/providers/AuthGuard";

export const metadata: Metadata = {
  title: "Status | Mailox",
  description:
    "Live availability modes and team status updates across your Mailox workspace.",
};

export default function StatusPage() {
  return (
    <AuthGuard mode="protected">
      <WorkspaceShell activeSection="status">
        <StatusWorkspace />
      </WorkspaceShell>
    </AuthGuard>
  );
}
