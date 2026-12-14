"use client";

import * as React from "react";
import { format, formatDistanceToNow, isToday, isYesterday } from "date-fns";
import {
  Archive,
  ArrowDownUp,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  FileEdit,
  Forward,
  Inbox,
  Mail,
  MailOpen,
  Menu,
  Paperclip,
  PenSquare,
  Reply,
  Search,
  Send,
  Sparkles,
  Star,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type EmailSortOrder = "default" | "newest" | "oldest";

export interface EmailApplicationMessage {
  id: string;
  senderName: string;
  senderEmail: string;
  avatarUrl?: string;
  recipientLabel?: string;
  sentAt: string;
  body: string;
}

export interface EmailApplicationItem {
  id: string;
  senderName: string;
  senderEmail: string;
  avatarUrl?: string;
  subject: string;
  snippet: string;
  receivedAt: string;
  folder: "inbox" | "sent" | "drafts" | "archive" | "trash";
  category?: string;
  labels?: string[];
  unread: boolean;
  starred: boolean;
  hasAttachment?: boolean;
  messages?: EmailApplicationMessage[];
}

export function formatEmailTimestamp(isoOrLabel: string): string {
  const parsed = new Date(isoOrLabel);
  if (Number.isNaN(parsed.getTime())) {
    return isoOrLabel;
  }
  if (isToday(parsed)) {
    return format(parsed, "h:mm a");
  }
  if (isYesterday(parsed)) {
    return "Yesterday";
  }
  return format(parsed, "MMM d");
}

export function formatEmailRelative(isoOrLabel: string): string {
  const parsed = new Date(isoOrLabel);
  if (Number.isNaN(parsed.getTime())) {
    return isoOrLabel;
  }
  return formatDistanceToNow(parsed, { addSuffix: true });
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export interface EmailApplicationShellProps {
  sidebar: React.ReactNode;
  mobileSidebar?: React.ReactNode;
  listPane: React.ReactNode;
  detailPane: React.ReactNode;
  mobileNavOpen: boolean;
  onMobileNavOpenChange: (open: boolean) => void;
  mobileNavLabel?: string;
  mobileShowDetail?: boolean;
  className?: string;
}

/**
 * Reusable 3-pane resizable email application layout matching shadcn-studio EmailApplication01.
 * Maintains a single accessible Email list region and Email reading pane across desktop & mobile.
 */
export function EmailApplicationShell({
  sidebar,
  mobileSidebar,
  listPane,
  detailPane,
  mobileNavOpen,
  onMobileNavOpenChange,
  mobileNavLabel = "Category navigation drawer",
  mobileShowDetail = false,
  className,
}: EmailApplicationShellProps) {
  return (
    <TooltipProvider delay={150}>
      <div
        className={cn(
          "bg-paper text-foreground flex h-full min-h-0 flex-1 flex-col overflow-hidden",
          className
        )}
      >
        {mobileNavOpen ? (
          <Sheet open={mobileNavOpen} onOpenChange={onMobileNavOpenChange}>
            <SheetContent
              side="left"
              showCloseButton={false}
              aria-label={mobileNavLabel}
              className="bg-sidebar border-border w-72 max-w-[85vw] gap-0 p-0"
            >
              <SheetHeader className="sr-only">
                <SheetTitle>{mobileNavLabel}</SheetTitle>
              </SheetHeader>
              {mobileSidebar ?? sidebar}
            </SheetContent>
          </Sheet>
        ) : null}

        <ResizablePanelGroup
          orientation="horizontal"
          className="min-h-0 flex-1 overflow-hidden"
        >
          <ResizablePanel
            id="email-nav-panel"
            defaultSize="20%"
            minSize="16%"
            maxSize="30%"
            className="bg-sidebar border-border hidden min-h-0 border-r lg:flex lg:flex-col"
          >
            <aside className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {sidebar}
            </aside>
          </ResizablePanel>

          <ResizableHandle
            withHandle
            className="hidden lg:flex"
            aria-label="Resize navigation panel"
          />

          <ResizablePanel
            id="email-list-panel"
            defaultSize="34%"
            minSize="24%"
            maxSize="48%"
            className={cn(
              "bg-card border-border min-h-0 flex-col border-r max-lg:!flex-1 max-lg:!basis-full",
              mobileShowDetail ? "hidden lg:flex" : "flex"
            )}
          >
            <section
              aria-label="Email list"
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              {listPane}
            </section>
          </ResizablePanel>

          <ResizableHandle
            withHandle
            className="hidden lg:flex"
            aria-label="Resize message reading panel"
          />

          <ResizablePanel
            id="email-detail-panel"
            defaultSize="46%"
            minSize="30%"
            className={cn(
              "bg-card min-h-0 flex-col max-lg:!flex-1 max-lg:!basis-full",
              mobileShowDetail ? "flex" : "hidden lg:flex"
            )}
          >
            <main
              aria-label="Email reading pane"
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              {detailPane}
            </main>
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
    </TooltipProvider>
  );
}

export interface EmailSortDropdownProps {
  value: EmailSortOrder;
  onChange: (value: EmailSortOrder) => void;
  className?: string;
}

const SORT_LABELS: Record<EmailSortOrder, string> = {
  default: "Default order",
  newest: "Newest first",
  oldest: "Oldest first",
};

export function EmailSortDropdown({
  value,
  onChange,
  className,
}: EmailSortDropdownProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={`Sort threads: ${SORT_LABELS[value]}`}
            className={cn("h-8 gap-1.5 px-2.5 text-xs", className)}
          />
        }
      >
        <ArrowDownUp className="size-3.5" strokeWidth={2} aria-hidden="true" />
        <span className="hidden sm:inline">{SORT_LABELS[value]}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuLabel>Sort order</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => onChange(next as EmailSortOrder)}
        >
          <DropdownMenuRadioItem value="default">
            Default order
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="newest">
            Newest first
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="oldest">
            Oldest first
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const DEFAULT_SAMPLE_EMAILS: EmailApplicationItem[] = [
  {
    id: "sample-1",
    senderName: "Elena Vance",
    senderEmail: "elena.vance@northstar-labs.io",
    subject: "Q1 Architecture Review & Roadmap Sync",
    snippet:
      "Sharing the final agenda and latency targets ahead of Thursday's session.",
    receivedAt: new Date(Date.now() - 45 * 60 * 1000).toISOString(),
    folder: "inbox",
    category: "Work",
    labels: ["Platform", "RFC"],
    unread: true,
    starred: true,
    hasAttachment: true,
    messages: [
      {
        id: "sm-1",
        senderName: "Elena Vance",
        senderEmail: "elena.vance@northstar-labs.io",
        recipientLabel: "me, platform-eng@northstar-labs.io",
        sentAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
        body: "Please add any open RFC items before Wednesday afternoon so we can review SLO targets together.",
      },
      {
        id: "sm-2",
        senderName: "Elena Vance",
        senderEmail: "elena.vance@northstar-labs.io",
        recipientLabel: "me",
        sentAt: new Date(Date.now() - 45 * 60 * 1000).toISOString(),
        body: "Updated the agenda deck with our Neon Postgres pooling benchmarks and in-memory TTL cache metrics. Ready for tomorrow's sync.",
      },
    ],
  },
  {
    id: "sample-2",
    senderName: "Clearwater Private Bank",
    senderEmail: "statements@clearwaterbank.com",
    subject: "Monthly Statement Ready — Account •••• 4829",
    snippet:
      "Your statement is available to review. Ending balance: $14,820.45.",
    receivedAt: new Date(Date.now() - 26 * 60 * 60 * 1000).toISOString(),
    folder: "inbox",
    category: "Finance",
    labels: ["Statements"],
    unread: true,
    starred: false,
    messages: [
      {
        id: "sm-3",
        senderName: "Clearwater Private Bank",
        senderEmail: "statements@clearwaterbank.com",
        recipientLabel: "me",
        sentAt: new Date(Date.now() - 26 * 60 * 60 * 1000).toISOString(),
        body: "Your monthly statement is ready in your verified banking portal. Closing balance: $14,820.45.",
      },
    ],
  },
  {
    id: "sample-3",
    senderName: "Hannah Okafor",
    senderEmail: "hannah.okafor@gmail.com",
    subject: "Saturday dinner & board games at 7?",
    snippet:
      "A few of us from the studio are getting together this Saturday evening.",
    receivedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(),
    folder: "inbox",
    category: "Personal",
    unread: false,
    starred: false,
    messages: [
      {
        id: "sm-4",
        senderName: "Hannah Okafor",
        senderEmail: "hannah.okafor@gmail.com",
        recipientLabel: "me",
        sentAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(),
        body: "Hey! Let me know if you can make it Saturday at 7:00 PM at Lukas's place.",
      },
    ],
  },
];

export interface EmailApplication01Props {
  mailData?: EmailApplicationItem[];
  className?: string;
}

/**
 * Standalone 3-pane shadcn-studio EmailApplication01 showcase & preview component.
 */
export function EmailApplication01({
  mailData = DEFAULT_SAMPLE_EMAILS,
  className,
}: EmailApplication01Props) {
  const [items, setItems] = React.useState<EmailApplicationItem[]>(mailData);
  const [activeFolder, setActiveFolder] = React.useState<
    "all" | EmailApplicationItem["folder"]
  >("inbox");
  const [activeTab, setActiveTab] = React.useState<"all" | "unread">("all");
  const [searchQuery, setSearchQuery] = React.useState("");
  const [sortOrder, setSortOrder] = React.useState<EmailSortOrder>("default");
  const [selectedId, setSelectedId] = React.useState<string | null>(
    mailData[0]?.id ?? null
  );
  const [expandedMsgIds, setExpandedMsgIds] = React.useState<Set<string>>(
    new Set()
  );
  const [mobileNavOpen, setMobileNavOpen] = React.useState(false);
  const [mobileShowDetail, setMobileShowDetail] = React.useState(false);
  const [quickReply, setQuickReply] = React.useState("");
  const [autoSummarize, setAutoSummarize] = React.useState(true);
  const [composeTo, setComposeTo] = React.useState("");
  const [composeSubject, setComposeSubject] = React.useState("");
  const [composeOpen, setComposeOpen] = React.useState(false);

  const filteredItems = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = items.filter((item) => {
      if (activeFolder !== "all" && item.folder !== activeFolder) {
        return false;
      }
      if (activeTab === "unread" && !item.unread) {
        return false;
      }
      if (q) {
        return (
          item.subject.toLowerCase().includes(q) ||
          item.senderName.toLowerCase().includes(q) ||
          item.snippet.toLowerCase().includes(q)
        );
      }
      return true;
    });

    if (sortOrder === "default") {
      return list;
    }
    return [...list].sort((a, b) => {
      const ta = new Date(a.receivedAt).getTime() || 0;
      const tb = new Date(b.receivedAt).getTime() || 0;
      return sortOrder === "newest" ? tb - ta : ta - tb;
    });
  }, [activeFolder, activeTab, items, searchQuery, sortOrder]);

  const selectedItem = React.useMemo(() => {
    return (
      filteredItems.find((item) => item.id === selectedId) ??
      filteredItems[0] ??
      null
    );
  }, [filteredItems, selectedId]);

  const folderNav = [
    { id: "all" as const, label: "All mail", icon: Mail },
    { id: "inbox" as const, label: "Inbox", icon: Inbox },
    { id: "sent" as const, label: "Sent", icon: Send },
    { id: "drafts" as const, label: "Drafts", icon: FileEdit },
    { id: "archive" as const, label: "Archive", icon: Archive },
    { id: "trash" as const, label: "Trash", icon: Trash2 },
  ];

  const renderSidebar = (isMobile: boolean) => (
    <div className="flex h-full flex-col">
      <div className="border-border flex h-13 shrink-0 items-center justify-between border-b px-3.5">
        <div className="flex items-center gap-2">
          <div className="bg-primary text-primary-foreground flex size-7 items-center justify-center rounded-lg">
            <Mail className="size-4" strokeWidth={2} aria-hidden="true" />
          </div>
          <span className="font-serif text-base font-medium">Mailox</span>
        </div>
        {isMobile ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Close navigation"
            onClick={() => setMobileNavOpen(false)}
          >
            <X className="size-4" strokeWidth={2} />
          </Button>
        ) : null}
      </div>

      <div className="p-3">
        <Popover open={composeOpen} onOpenChange={setComposeOpen}>
          <PopoverTrigger
            render={
              <Button type="button" className="w-full justify-center gap-2" />
            }
          >
            <PenSquare className="size-4" strokeWidth={2} aria-hidden="true" />
            <span>Compose</span>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-80">
            <PopoverHeader>
              <PopoverTitle>Quick Compose</PopoverTitle>
            </PopoverHeader>
            <div className="space-y-2.5">
              <Input
                value={composeTo}
                onChange={(e) => setComposeTo(e.target.value)}
                placeholder="Recipient email"
                aria-label="Recipient email"
              />
              <Input
                value={composeSubject}
                onChange={(e) => setComposeSubject(e.target.value)}
                placeholder="Subject"
                aria-label="Subject"
              />
              <Button
                type="button"
                size="sm"
                className="w-full"
                onClick={() => {
                  setComposeTo("");
                  setComposeSubject("");
                  setComposeOpen(false);
                }}
              >
                Save to Drafts
              </Button>
            </div>
          </PopoverContent>
        </Popover>
      </div>

      <ScrollArea className="flex-1 px-2.5 pb-3">
        <nav
          aria-label={
            isMobile ? "Mobile category navigation" : "Inbox categories"
          }
          className="space-y-1"
        >
          {folderNav.map(({ id, label, icon: Icon }) => {
            const count =
              id === "all"
                ? items.filter((i) => i.unread).length
                : items.filter((i) => i.folder === id && i.unread).length;
            const active = activeFolder === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setActiveFolder(id);
                  setMobileNavOpen(false);
                }}
                className={cn(
                  "transition-liquid flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-sm",
                  active
                    ? "bg-card text-foreground border-border border font-medium shadow-2xs"
                    : "text-muted-foreground hover:bg-raised hover:text-foreground"
                )}
              >
                <span className="flex items-center gap-2.5">
                  <Icon
                    className={cn(
                      "size-4",
                      active ? "text-accent" : "text-muted-foreground"
                    )}
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                  <span>{label}</span>
                </span>
                {count > 0 ? (
                  <Badge variant="soft" className="font-mono text-[11px]">
                    {count}
                  </Badge>
                ) : null}
              </button>
            );
          })}
        </nav>

        <Separator className="my-3" />

        <div className="space-y-2 px-2">
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium">
              <Sparkles className="text-accent size-3.5" strokeWidth={2} />
              <span>AI Summary</span>
            </span>
            <Switch
              size="sm"
              checked={autoSummarize}
              onCheckedChange={setAutoSummarize}
              aria-label="Toggle AI summary"
            />
          </div>
        </div>
      </ScrollArea>
    </div>
  );

  const listPane = (
    <>
      <div className="border-border flex h-13 shrink-0 items-center justify-between gap-2 border-b px-3">
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            onClick={() => setMobileNavOpen(true)}
            aria-label="Open navigation"
            aria-expanded={mobileNavOpen}
            className="lg:hidden"
          >
            <Menu className="size-4" strokeWidth={2} />
          </Button>
          <Tabs
            value={activeTab}
            onValueChange={(v) => setActiveTab(v as "all" | "unread")}
          >
            <TabsList className="h-8">
              <TabsTrigger value="all" className="text-xs">
                All mail
              </TabsTrigger>
              <TabsTrigger value="unread" className="text-xs">
                Unread
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        <EmailSortDropdown value={sortOrder} onChange={setSortOrder} />
      </div>

      <div className="border-border border-b p-2.5">
        <InputGroup className="h-8">
          <InputGroupAddon>
            <Search className="size-3.5" strokeWidth={2} aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search messages..."
            aria-label="Search messages"
          />
          {searchQuery ? (
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                aria-label="Clear search"
                onClick={() => setSearchQuery("")}
              >
                <X className="size-3.5" strokeWidth={2} />
              </InputGroupButton>
            </InputGroupAddon>
          ) : null}
        </InputGroup>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="divide-border divide-y">
          {filteredItems.map((item) => {
            const isSelected = selectedItem?.id === item.id;
            return (
              <div
                key={item.id}
                className={cn(
                  "transition-liquid border-l-2 px-3.5 py-3",
                  isSelected
                    ? "border-l-accent bg-raised/60"
                    : "hover:bg-paper border-l-transparent"
                )}
              >
                <button
                  type="button"
                  onClick={() => {
                    setSelectedId(item.id);
                    setMobileShowDetail(true);
                    if (item.unread) {
                      setItems((prev) =>
                        prev.map((m) =>
                          m.id === item.id ? { ...m, unread: false } : m
                        )
                      );
                    }
                  }}
                  className="block w-full text-left focus:outline-none"
                >
                  <div className="flex items-start gap-2.5">
                    <Avatar size="sm" className="mt-0.5 size-7">
                      {item.avatarUrl ? (
                        <AvatarImage
                          src={item.avatarUrl}
                          alt={item.senderName}
                        />
                      ) : null}
                      <AvatarFallback>
                        {getInitials(item.senderName)}
                      </AvatarFallback>
                    </Avatar>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={cn(
                            "truncate text-sm",
                            item.unread
                              ? "text-foreground font-semibold"
                              : "text-ink-secondary font-medium"
                          )}
                        >
                          {item.senderName}
                        </span>
                        <time className="text-muted-foreground shrink-0 font-mono text-[11px]">
                          {formatEmailTimestamp(item.receivedAt)}
                        </time>
                      </div>
                      <p
                        className={cn(
                          "mt-0.5 truncate text-xs",
                          item.unread
                            ? "text-foreground font-semibold"
                            : "text-ink-secondary"
                        )}
                      >
                        {item.subject}
                      </p>
                      <p className="text-muted-foreground mt-0.5 line-clamp-1 text-xs">
                        {item.snippet}
                      </p>
                      <div className="mt-2 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          {item.category ? (
                            <Badge variant="soft" className="text-[11px]">
                              {item.category}
                            </Badge>
                          ) : null}
                          {item.hasAttachment ? (
                            <Paperclip
                              className="text-muted-foreground size-3"
                              strokeWidth={2}
                            />
                          ) : null}
                        </div>
                        <Star
                          className={cn(
                            "size-3.5",
                            item.starred
                              ? "fill-amber-500 text-amber-600"
                              : "text-muted-foreground"
                          )}
                          strokeWidth={2}
                        />
                      </div>
                    </div>
                  </div>
                </button>
              </div>
            );
          })}
        </div>
      </ScrollArea>
    </>
  );

  const threadMessages = selectedItem?.messages ?? [];

  const detailPane = selectedItem ? (
    <div className="animate-liquid-page flex h-full min-h-0 flex-col">
      <div className="border-border flex h-13 shrink-0 items-center justify-between gap-2 border-b px-4">
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => setMobileShowDetail(false)}
            aria-label="Back to thread list"
            className="lg:hidden"
          >
            <ArrowLeft className="size-4" strokeWidth={2} />
          </Button>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Archive"
                  onClick={() =>
                    setItems((prev) =>
                      prev.map((m) =>
                        m.id === selectedItem.id
                          ? { ...m, folder: "archive" }
                          : m
                      )
                    )
                  }
                />
              }
            >
              <Archive className="size-4" strokeWidth={2} />
            </TooltipTrigger>
            <TooltipContent>Archive</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Move to trash"
                  onClick={() =>
                    setItems((prev) =>
                      prev.map((m) =>
                        m.id === selectedItem.id ? { ...m, folder: "trash" } : m
                      )
                    )
                  }
                />
              }
            >
              <Trash2 className="size-4" strokeWidth={2} />
            </TooltipTrigger>
            <TooltipContent>Trash</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Mark unread"
                  onClick={() =>
                    setItems((prev) =>
                      prev.map((m) =>
                        m.id === selectedItem.id
                          ? { ...m, unread: !m.unread }
                          : m
                      )
                    )
                  }
                />
              }
            >
              {selectedItem.unread ? (
                <MailOpen className="size-4" strokeWidth={2} />
              ) : (
                <Mail className="size-4" strokeWidth={2} />
              )}
            </TooltipTrigger>
            <TooltipContent>
              {selectedItem.unread ? "Mark read" : "Mark unread"}
            </TooltipContent>
          </Tooltip>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Toggle star"
            onClick={() =>
              setItems((prev) =>
                prev.map((m) =>
                  m.id === selectedItem.id ? { ...m, starred: !m.starred } : m
                )
              )
            }
          >
            <Star
              className={cn(
                "size-4",
                selectedItem.starred && "fill-amber-500 text-amber-600"
              )}
              strokeWidth={2}
            />
          </Button>
          <Popover>
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 gap-1.5 text-xs"
                />
              }
            >
              <Clock className="size-3.5" strokeWidth={2} />
              <span>Snooze</span>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-56 p-3">
              <p className="text-xs font-medium">Snooze until</p>
              <div className="mt-2 space-y-1">
                {["Later today", "Tomorrow 9:00 AM", "Next week"].map(
                  (preset) => (
                    <button
                      key={preset}
                      type="button"
                      className="hover:bg-raised flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs"
                    >
                      <span>{preset}</span>
                      <Check className="text-accent size-3.5" strokeWidth={2} />
                    </button>
                  )
                )}
              </div>
            </PopoverContent>
          </Popover>
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-4 p-5">
          <div>
            <h1 className="font-serif text-xl font-normal tracking-tight">
              {selectedItem.subject}
            </h1>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {selectedItem.category ? (
                <Badge variant="soft">{selectedItem.category}</Badge>
              ) : null}
              {selectedItem.labels?.map((lbl) => (
                <Badge key={lbl} variant="outline" className="gap-1">
                  <Tag className="size-3" strokeWidth={2} />
                  <span>{lbl}</span>
                </Badge>
              ))}
            </div>
          </div>

          {autoSummarize ? (
            <div className="border-accent/25 bg-accent-soft/40 rounded-xl border p-3.5 text-xs leading-relaxed">
              <p className="text-accent mb-1 flex items-center gap-1.5 font-semibold">
                <Sparkles className="size-3.5" strokeWidth={2} />
                <span>Thread overview</span>
              </p>
              <p className="text-foreground">{selectedItem.snippet}</p>
            </div>
          ) : null}

          <div className="space-y-3">
            {threadMessages.map((msg, idx) => {
              const isLast = idx === threadMessages.length - 1;
              const isOpen = expandedMsgIds.has(msg.id) || isLast;
              return (
                <div
                  key={msg.id}
                  className="border-border bg-card rounded-xl border"
                >
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedMsgIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(msg.id)) next.delete(msg.id);
                        else next.add(msg.id);
                        return next;
                      })
                    }
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Avatar size="sm">
                        {msg.avatarUrl ? (
                          <AvatarImage
                            src={msg.avatarUrl}
                            alt={msg.senderName}
                          />
                        ) : null}
                        <AvatarFallback>
                          {getInitials(msg.senderName)}
                        </AvatarFallback>
                      </Avatar>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">
                          {msg.senderName}
                        </p>
                        <p className="text-muted-foreground truncate text-xs">
                          To: {msg.recipientLabel ?? "me"}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-muted-foreground font-mono text-xs">
                        {formatEmailRelative(msg.sentAt)}
                      </span>
                      {isOpen ? (
                        <ChevronUp className="size-4" strokeWidth={2} />
                      ) : (
                        <ChevronDown className="size-4" strokeWidth={2} />
                      )}
                    </div>
                  </button>
                  {isOpen ? (
                    <div className="border-border border-t px-4 py-3 text-sm leading-relaxed">
                      <p className="whitespace-pre-line">{msg.body}</p>
                      <div className="mt-3 flex gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          className="gap-1"
                        >
                          <Reply className="size-3" strokeWidth={2} />
                          <span>Reply</span>
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          className="gap-1"
                        >
                          <Forward className="size-3" strokeWidth={2} />
                          <span>Forward</span>
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      </ScrollArea>

      <div className="border-border bg-paper/70 shrink-0 border-t p-3">
        <div className="border-border bg-card rounded-xl border p-2.5">
          <Textarea
            rows={2}
            value={quickReply}
            onChange={(e) => setQuickReply(e.target.value)}
            placeholder={`Reply to ${selectedItem.senderName}...`}
            className="min-h-12 resize-none border-0 bg-transparent p-1 shadow-none focus-visible:ring-0"
          />
          <div className="mt-2 flex justify-end">
            <Button
              type="button"
              size="sm"
              disabled={!quickReply.trim()}
              onClick={() => setQuickReply("")}
              className="gap-1.5"
            >
              <Send className="size-3.5" strokeWidth={2} />
              <span>Send</span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  ) : (
    <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
      <Inbox className="text-muted-foreground size-8" strokeWidth={2} />
      <p className="mt-3 text-sm font-medium">No message selected</p>
    </div>
  );

  return (
    <EmailApplicationShell
      sidebar={renderSidebar(false)}
      mobileSidebar={renderSidebar(true)}
      listPane={listPane}
      detailPane={detailPane}
      mobileNavOpen={mobileNavOpen}
      onMobileNavOpenChange={setMobileNavOpen}
      mobileShowDetail={mobileShowDetail}
      className={className}
    />
  );
}

export default EmailApplication01;
