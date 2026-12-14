import type { Metadata } from "next";
import { ChatWorkspace } from "@/components/blocks/chat-template";
import { WorkspaceShell } from "@/features/inbox/WorkspaceSidebar";
import { AuthGuard } from "@/providers/AuthGuard";

export const metadata: Metadata = {
  title: "Messages | Mailox",
  description:
    "Real-time team messaging and workspace conversations inside Mailox.",
};

export default function ChatPage() {
  return (
    <AuthGuard mode="protected">
      <WorkspaceShell activeSection="messages">
        <ChatWorkspace />
      </WorkspaceShell>
    </AuthGuard>
  );
}
