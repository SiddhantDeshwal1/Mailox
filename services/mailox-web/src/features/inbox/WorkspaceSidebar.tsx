"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ChevronsUpDown,
  LogOut,
  Mail,
  MessageCircle,
  PanelLeft,
  Phone,
  Radio,
  Settings,
} from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/components/blocks/sidebar";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import { logoutSession } from "@/lib/apiClient";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/authStore";

export type WorkspaceSection = "mail" | "messages" | "phone" | "status";

const NAV_ITEMS: ReadonlyArray<{
  id: WorkspaceSection;
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
}> = [
  { id: "mail", label: "Mail", href: "/inbox", icon: Mail },
  { id: "messages", label: "Messages", href: "/chat", icon: MessageCircle },
  { id: "phone", label: "Phone", href: "/phone", icon: Phone },
  { id: "status", label: "Status", href: "/status", icon: Radio },
];

function getUserInitials(name?: string | null, email?: string | null): string {
  const source = (name || email || "M").trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export interface WorkspaceSidebarProps {
  activeSection: WorkspaceSection | "settings";
}

export function WorkspaceSidebar({ activeSection }: WorkspaceSidebarProps) {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const { state, isMobile, setOpenMobile, toggleSidebar } = useSidebar();
  const [signingOut, setSigningOut] = React.useState(false);

  const displayName =
    user?.display_name ||
    user?.full_name ||
    user?.name ||
    user?.email?.split("@")[0] ||
    "Mailox Member";
  const email = user?.email ?? "member@mailox.me";
  const initials = getUserInitials(displayName, email);

  const handleSignOut = React.useCallback(async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await logoutSession();
      router.replace("/login");
    } finally {
      setSigningOut(false);
    }
  }, [router, signingOut]);

  return (
    <Sidebar collapsible="icon" variant="sidebar">
      <SidebarHeader className="border-border/70 border-b px-2.5 py-2.5">
        <div
          className={cn(
            "flex items-center justify-between gap-2",
            state === "collapsed" &&
              !isMobile &&
              "flex-col justify-center gap-2"
          )}
        >
          <Link
            href="/inbox"
            prefetch={true}
            onClick={() => isMobile && setOpenMobile(false)}
            className="transition-liquid hover:bg-raised/70 focus-visible:ring-ring/50 flex min-w-0 items-center gap-2 rounded-lg p-1 focus-visible:ring-2 focus-visible:outline-none"
          >
            {state === "collapsed" && !isMobile ? (
              <svg
                width={26}
                height={26}
                viewBox="0 0 32 32"
                fill="none"
                aria-label="Mailox"
                className="shrink-0"
              >
                <rect
                  x="2"
                  y="2"
                  width="28"
                  height="28"
                  rx="7"
                  fill="#0f766e"
                />
                <rect
                  x="7"
                  y="9.5"
                  width="18"
                  height="13"
                  rx="2"
                  stroke="#fdfbf7"
                  strokeWidth="2"
                />
                <path
                  d="M8.5 11L16 16.75L23.5 11"
                  stroke="#fdfbf7"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            ) : (
              <BrandLogo size="sm" />
            )}
          </Link>

          <button
            type="button"
            onClick={toggleSidebar}
            aria-label={
              state === "collapsed" ? "Expand sidebar" : "Collapse sidebar"
            }
            className="text-muted-foreground hover:bg-raised hover:text-foreground transition-liquid focus-visible:ring-ring/50 inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg focus-visible:ring-2 focus-visible:outline-none"
          >
            <PanelLeft className="size-4" strokeWidth={2} />
          </button>
        </div>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Workspace</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = activeSection === item.id;
                return (
                  <SidebarMenuItem key={item.id}>
                    <SidebarMenuButton
                      isActive={isActive}
                      tooltip={item.label}
                      render={
                        <Link
                          href={item.href}
                          prefetch={true}
                          onClick={() => isMobile && setOpenMobile(false)}
                        />
                      }
                    >
                      <Icon className="size-4" strokeWidth={2} />
                      <span>{item.label}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarGroup className="mt-auto">
          <SidebarGroupLabel>Preferences</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={activeSection === "settings"}
                  tooltip="Settings"
                  render={
                    <Link
                      href="/settings"
                      prefetch={true}
                      onClick={() => isMobile && setOpenMobile(false)}
                    />
                  }
                >
                  <Settings className="size-4" strokeWidth={2} />
                  <span>Settings</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <Separator className="bg-border/70" />

      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <SidebarMenuButton
                    size="lg"
                    tooltip={displayName}
                    className="data-[popup-open]:bg-raised data-[popup-open]:text-foreground"
                  />
                }
              >
                <Avatar size="sm" className="size-7 shrink-0">
                  {user?.avatar_url ? (
                    <AvatarImage src={user.avatar_url} alt={displayName} />
                  ) : null}
                  <AvatarFallback>{initials}</AvatarFallback>
                </Avatar>
                <div className="grid min-w-0 flex-1 text-left leading-tight group-data-[collapsible=icon]:hidden">
                  <span className="text-foreground truncate text-xs font-semibold">
                    {displayName}
                  </span>
                  <span className="text-muted-foreground truncate text-[11px]">
                    {email}
                  </span>
                </div>
                <ChevronsUpDown
                  className="text-muted-foreground ml-auto size-4 shrink-0 group-data-[collapsible=icon]:hidden"
                  strokeWidth={2}
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                side={isMobile ? "top" : "right"}
                align="end"
                sideOffset={8}
                className="min-w-56"
              >
                <DropdownMenuGroup>
                  <DropdownMenuLabel className="flex items-center gap-2.5 py-2">
                    <Avatar size="sm">
                      {user?.avatar_url ? (
                        <AvatarImage src={user.avatar_url} alt={displayName} />
                      ) : null}
                      <AvatarFallback>{initials}</AvatarFallback>
                    </Avatar>
                    <div className="grid min-w-0 flex-1">
                      <span className="text-foreground truncate text-sm font-medium">
                        {displayName}
                      </span>
                      <span className="text-muted-foreground truncate text-xs font-normal">
                        {email}
                      </span>
                    </div>
                  </DropdownMenuLabel>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => {
                    if (isMobile) setOpenMobile(false);
                    router.push("/settings");
                  }}
                >
                  <Settings className="size-4" strokeWidth={2} />
                  <span>Settings</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  disabled={signingOut}
                  onClick={() => void handleSignOut()}
                >
                  <LogOut className="size-4" strokeWidth={2} />
                  <span>{signingOut ? "Signing out..." : "Sign out"}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}

export interface WorkspaceShellProps {
  children: React.ReactNode;
  activeSection: WorkspaceSection;
}

export function WorkspaceShell({
  children,
  activeSection,
}: WorkspaceShellProps) {
  return (
    <SidebarProvider defaultOpen={true}>
      <WorkspaceSidebar activeSection={activeSection} />
      <SidebarInset className="flex h-svh min-h-0 flex-col overflow-hidden">
        {/* Mobile top header */}
        <header className="bg-sidebar/95 border-border flex h-12 shrink-0 items-center justify-between border-b px-3 backdrop-blur-sm md:hidden">
          <div className="flex items-center gap-2">
            <SidebarTrigger aria-label="Workspace switcher" />
            <Link href="/inbox" prefetch={true}>
              <BrandLogo size="sm" />
            </Link>
          </div>
          <Link
            href="/settings"
            prefetch={true}
            aria-label="Settings"
            className="text-ink-secondary hover:bg-raised hover:text-foreground transition-liquid inline-flex size-8 items-center justify-center rounded-lg"
          >
            <Settings className="size-4" strokeWidth={2} />
          </Link>
        </header>

        <div className="animate-liquid-page min-h-0 flex-1 overflow-hidden pb-14 md:pb-0">
          {children}
        </div>

        {/* Mobile bottom navigation bar */}
        <nav
          aria-label="Workspace sections"
          className="bg-card/95 border-border fixed inset-x-0 bottom-0 z-30 flex h-14 items-center justify-around border-t px-2 backdrop-blur-sm md:hidden"
        >
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeSection === item.id;
            return (
              <Link
                key={item.id}
                href={item.href}
                prefetch={true}
                className={cn(
                  "transition-liquid flex min-w-16 flex-col items-center justify-center gap-0.5 rounded-lg px-2 py-1 text-[11px] font-medium",
                  isActive
                    ? "bg-accent-surface text-accent"
                    : "text-muted-foreground hover:bg-raised hover:text-foreground"
                )}
              >
                <Icon className="size-4" strokeWidth={2} />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>
      </SidebarInset>
    </SidebarProvider>
  );
}
