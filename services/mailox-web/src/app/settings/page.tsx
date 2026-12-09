import type { Metadata } from "next";
import { SettingsClient } from "@/features/settings/SettingsClient";

export const metadata: Metadata = {
  title: "Settings | Mailox",
  description:
    "Workspace account status, connected providers, and preview preferences for Mailox.",
};

interface SettingsPageProps {
  searchParams: Promise<{ connected?: string }>;
}

export default async function SettingsPage({
  searchParams,
}: SettingsPageProps) {
  const resolvedSearchParams = await searchParams;
  const connectedProvider =
    typeof resolvedSearchParams?.connected === "string"
      ? resolvedSearchParams.connected
      : undefined;

  return <SettingsClient connectedProvider={connectedProvider} />;
}
