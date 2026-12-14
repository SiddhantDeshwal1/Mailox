"use client";

import * as React from "react";
import {
  ArrowLeft,
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  CheckCheck,
  Delete,
  FileText,
  Image as ImageIcon,
  ListFilter,
  Mic,
  MicOff,
  MoreVertical,
  Paperclip,
  Phone,
  PhoneCall,
  PhoneMissed,
  PhoneOff,
  Plus,
  Radio,
  Search,
  SendHorizontal,
  Smile,
  Sparkles,
  UserPlus,
  Users,
  Video,
  Volume2,
} from "lucide-react";
import { Avatar, AvatarBadge, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

interface ChatMessage {
  id: string;
  sender: "me" | "them";
  author?: string;
  text: string;
  time: string;
  attachment?: {
    kind: "image" | "document" | "audio";
    name: string;
  };
  read?: boolean;
}

interface ChatConversation {
  id: string;
  name: string;
  initials: string;
  role: string;
  online: boolean;
  isGroup?: boolean;
  unread: number;
  lastTime: string;
  messages: ChatMessage[];
}

const INITIAL_CONVERSATIONS: ChatConversation[] = [
  {
    id: "conv-elena",
    name: "Elena Rostova",
    initials: "ER",
    role: "Product Design Lead",
    online: true,
    unread: 2,
    lastTime: "10:42 AM",
    messages: [
      {
        id: "m-1",
        sender: "them",
        text: "Morning! Did you get a chance to review the Q4 editorial inbox specs?",
        time: "10:35 AM",
      },
      {
        id: "m-2",
        sender: "me",
        text: "Just wrapped up my pass. The warm-paper contrast and category badges look super clean.",
        time: "10:38 AM",
        read: true,
      },
      {
        id: "m-3",
        sender: "them",
        text: "Awesome. I uploaded the updated thread layout notes for the afternoon sync.",
        time: "10:42 AM",
        attachment: {
          kind: "document",
          name: "mailox-editorial-spec-v3.pdf",
        },
      },
    ],
  },
  {
    id: "conv-infra",
    name: "Alpha Infra Ops",
    initials: "AI",
    role: "4 members · Engineering",
    online: true,
    isGroup: true,
    unread: 1,
    lastTime: "09:51 AM",
    messages: [
      {
        id: "m-4",
        sender: "them",
        author: "Marcus Chen",
        text: "Caddy TLS renewal and Quadlet health checks passed cleanly on alpha-home-01.",
        time: "09:44 AM",
      },
      {
        id: "m-5",
        sender: "me",
        text: "Nice! Latency looks steady under 18ms p95.",
        time: "09:48 AM",
        read: true,
      },
      {
        id: "m-6",
        sender: "them",
        author: "Priya Nair",
        text: "Confirmed — deployment pipeline is green for today's release.",
        time: "09:51 AM",
      },
    ],
  },
  {
    id: "conv-david",
    name: "David Kim",
    initials: "DK",
    role: "Security Engineering",
    online: false,
    unread: 0,
    lastTime: "Yesterday",
    messages: [
      {
        id: "m-7",
        sender: "them",
        text: "OAuth wrapping key rotation audit completed with zero findings.",
        time: "Yesterday",
      },
      {
        id: "m-8",
        sender: "me",
        text: "Great work, thanks for sending over the attestation summary.",
        time: "Yesterday",
        read: true,
      },
    ],
  },
  {
    id: "conv-sophia",
    name: "Sophia Alverez",
    initials: "SA",
    role: "Customer Success",
    online: true,
    unread: 0,
    lastTime: "Mon",
    messages: [
      {
        id: "m-9",
        sender: "them",
        text: "Customers love the automatic AI classification rules in Mailox.",
        time: "Mon",
      },
    ],
  },
];

const QUICK_EMOJIS = ["👍", "✨", "🙌", "🔥", "✅", "📅", "🚀", "💬"];

type ChatFilter = "all" | "unread" | "groups" | "online";

export function ChatWorkspace() {
  const [conversations, setConversations] = React.useState<ChatConversation[]>(
    INITIAL_CONVERSATIONS
  );
  const [activeId, setActiveId] = React.useState<string>(
    INITIAL_CONVERSATIONS[0].id
  );
  const [mobileShowThread, setMobileShowThread] = React.useState(false);
  const [searchQuery, setSearchQuery] = React.useState("");
  const [filter, setFilter] = React.useState<ChatFilter>("all");
  const [draft, setDraft] = React.useState("");
  const [isRecording, setIsRecording] = React.useState(false);
  const [pendingAttachment, setPendingAttachment] = React.useState<{
    kind: "image" | "document" | "audio";
    name: string;
  } | null>(null);

  const [newChatMode, setNewChatMode] = React.useState<
    "contact" | "group" | null
  >(null);
  const [newChatName, setNewChatName] = React.useState("");
  const [newChatRole, setNewChatRole] = React.useState("");

  const messagesEndRef = React.useRef<HTMLDivElement | null>(null);

  const filteredConversations = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return conversations.filter((conv) => {
      if (filter === "unread" && conv.unread === 0) return false;
      if (filter === "groups" && !conv.isGroup) return false;
      if (filter === "online" && !conv.online) return false;
      if (!q) return true;
      const lastMsg = conv.messages[conv.messages.length - 1]?.text ?? "";
      return (
        conv.name.toLowerCase().includes(q) ||
        conv.role.toLowerCase().includes(q) ||
        lastMsg.toLowerCase().includes(q)
      );
    });
  }, [conversations, filter, searchQuery]);

  const activeConversation = React.useMemo(
    () =>
      conversations.find((c) => c.id === activeId) ?? conversations[0] ?? null,
    [conversations, activeId]
  );

  React.useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeConversation?.id, activeConversation?.messages.length]);

  const selectConversation = React.useCallback((id: string) => {
    setActiveId(id);
    setMobileShowThread(true);
    setConversations((prev) =>
      prev.map((c) => (c.id === id ? { ...c, unread: 0 } : c))
    );
  }, []);

  const handleSendMessage = React.useCallback(
    (event?: React.FormEvent) => {
      event?.preventDefault();
      if (!activeConversation) return;
      const trimmed = draft.trim();
      if (!trimmed && !pendingAttachment) return;

      const now = new Date();
      const time = now.toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      });

      const nextMessage: ChatMessage = {
        id: `m-${Date.now()}`,
        sender: "me",
        text: trimmed || `Shared ${pendingAttachment?.name ?? "attachment"}`,
        time,
        read: true,
        ...(pendingAttachment ? { attachment: pendingAttachment } : {}),
      };

      setConversations((prev) =>
        prev.map((conv) =>
          conv.id === activeConversation.id
            ? {
                ...conv,
                lastTime: time,
                unread: 0,
                messages: [...conv.messages, nextMessage],
              }
            : conv
        )
      );
      setDraft("");
      setPendingAttachment(null);
      setIsRecording(false);
    },
    [activeConversation, draft, pendingAttachment]
  );

  const handleCreateConversation = React.useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      const name = newChatName.trim();
      if (!name || !newChatMode) return;
      const initials = name
        .split(/\s+/)
        .slice(0, 2)
        .map((p) => p[0]?.toUpperCase() ?? "")
        .join("");

      const created: ChatConversation = {
        id: `conv-${Date.now()}`,
        name,
        initials: initials || "MC",
        role:
          newChatRole.trim() ||
          (newChatMode === "group" ? "Team channel" : "Direct message"),
        online: true,
        isGroup: newChatMode === "group",
        unread: 0,
        lastTime: "Just now",
        messages: [
          {
            id: `m-${Date.now()}`,
            sender: "them",
            text:
              newChatMode === "group"
                ? `Welcome to ${name}. Start collaborating with your team.`
                : `Started a new conversation with ${name}.`,
            time: "Just now",
          },
        ],
      };

      setConversations((prev) => [created, ...prev]);
      setActiveId(created.id);
      setMobileShowThread(true);
      setNewChatMode(null);
      setNewChatName("");
      setNewChatRole("");
    },
    [newChatMode, newChatName, newChatRole]
  );

  const listPane = (
    <div className="bg-card flex h-full flex-col">
      <div className="border-border flex items-center justify-between gap-2 border-b px-4 py-3.5">
        <div className="flex items-center gap-2">
          <h1 className="text-foreground text-base font-semibold tracking-tight">
            Chats
          </h1>
          <Badge variant="soft">{conversations.length}</Badge>
        </div>

        <div className="flex items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Filter chats"
                />
              }
            >
              <ListFilter className="size-4" strokeWidth={2} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Filter conversations</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={filter}
                  onValueChange={(value) => setFilter(value as ChatFilter)}
                >
                  <DropdownMenuRadioItem value="all">
                    All chats
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="unread">
                    Unread only
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="groups">
                    Groups
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="online">
                    Online now
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>

          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="New conversation"
                />
              }
            >
              <Plus className="size-4" strokeWidth={2} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem onClick={() => setNewChatMode("contact")}>
                <UserPlus className="size-4" strokeWidth={2} />
                <span>New Contact</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setNewChatMode("group")}>
                <Users className="size-4" strokeWidth={2} />
                <span>New Group</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="border-border border-b px-3 py-2.5">
        <InputGroup>
          <InputGroupAddon align="inline-start">
            <Search className="size-4" strokeWidth={2} />
          </InputGroupAddon>
          <InputGroupInput
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search people or messages..."
            aria-label="Search conversations"
          />
        </InputGroup>

        {newChatMode ? (
          <form
            onSubmit={handleCreateConversation}
            className="animate-liquid-slide bg-paper border-border mt-2.5 flex flex-col gap-2 rounded-xl border p-3"
          >
            <div className="flex items-center justify-between">
              <span className="text-foreground text-xs font-semibold">
                {newChatMode === "group" ? "Create group chat" : "Add contact"}
              </span>
              <button
                type="button"
                onClick={() => setNewChatMode(null)}
                className="text-muted-foreground hover:text-foreground text-xs"
              >
                Cancel
              </button>
            </div>
            <Input
              value={newChatName}
              onChange={(e) => setNewChatName(e.target.value)}
              placeholder={
                newChatMode === "group" ? "Channel name" : "Contact name"
              }
              autoFocus
            />
            <Input
              value={newChatRole}
              onChange={(e) => setNewChatRole(e.target.value)}
              placeholder={
                newChatMode === "group" ? "Topic or team" : "Role or email"
              }
            />
            <Button type="submit" size="sm" className="w-full">
              Start chat
            </Button>
          </form>
        ) : null}
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-0.5 p-2">
          {filteredConversations.length === 0 ? (
            <div className="text-muted-foreground px-3 py-8 text-center text-sm">
              No conversations match your filter.
            </div>
          ) : (
            filteredConversations.map((conv) => {
              const isSelected = activeConversation?.id === conv.id;
              const lastMessage = conv.messages[conv.messages.length - 1];
              return (
                <button
                  key={conv.id}
                  type="button"
                  onClick={() => selectConversation(conv.id)}
                  className={cn(
                    "transition-liquid focus-visible:ring-ring/50 flex w-full cursor-pointer items-start gap-3 rounded-xl px-3 py-2.5 text-left focus-visible:ring-2 focus-visible:outline-none",
                    isSelected
                      ? "bg-accent-surface text-foreground"
                      : "hover:bg-raised/80 text-foreground"
                  )}
                >
                  <Avatar size="lg" className="shrink-0">
                    <AvatarFallback
                      className={cn(
                        isSelected
                          ? "bg-primary text-primary-foreground"
                          : "bg-raised text-ink-secondary"
                      )}
                    >
                      {conv.initials}
                    </AvatarFallback>
                    {conv.online ? (
                      <AvatarBadge className="bg-positive" />
                    ) : null}
                  </Avatar>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-semibold">
                        {conv.name}
                      </span>
                      <span className="text-muted-foreground shrink-0 text-[11px]">
                        {conv.lastTime}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2">
                      <p className="text-ink-secondary truncate text-xs">
                        {lastMessage?.sender === "me" ? "You: " : ""}
                        {lastMessage?.text ?? "No messages yet"}
                      </p>
                      {conv.unread > 0 ? (
                        <Badge className="h-4 min-w-4 px-1 text-[10px]">
                          {conv.unread}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </ScrollArea>
    </div>
  );

  const threadPane = activeConversation ? (
    <div className="bg-paper flex h-full flex-col">
      {/* Conversation header */}
      <div className="bg-card/90 border-border flex items-center justify-between gap-3 border-b px-4 py-3 backdrop-blur-sm">
        <div className="flex min-w-0 items-center gap-3">
          <Button
            variant="ghost"
            size="icon-sm"
            className="md:hidden"
            onClick={() => setMobileShowThread(false)}
            aria-label="Back to chats"
          >
            <ArrowLeft className="size-4" strokeWidth={2} />
          </Button>

          <Avatar size="default">
            <AvatarFallback>{activeConversation.initials}</AvatarFallback>
            {activeConversation.online ? (
              <AvatarBadge className="bg-positive" />
            ) : null}
          </Avatar>

          <div className="min-w-0">
            <h2 className="text-foreground truncate text-sm font-semibold">
              {activeConversation.name}
            </h2>
            <p className="text-muted-foreground truncate text-xs">
              {activeConversation.online ? "Online · " : ""}
              {activeConversation.role}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon-sm" aria-label="Voice call">
            <Phone className="size-4" strokeWidth={2} />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="Video call">
            <Video className="size-4" strokeWidth={2} />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Conversation options"
                />
              }
            >
              <MoreVertical className="size-4" strokeWidth={2} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                onClick={() =>
                  setConversations((prev) =>
                    prev.map((c) =>
                      c.id === activeConversation.id ? { ...c, unread: 1 } : c
                    )
                  )
                }
              >
                Mark as unread
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() =>
                  setConversations((prev) =>
                    prev.map((c) =>
                      c.id === activeConversation.id
                        ? { ...c, messages: [] }
                        : c
                    )
                  )
                }
              >
                Clear history
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Messages area */}
      <ScrollArea className="min-h-0 flex-1">
        <div className="animate-liquid-slide flex flex-col gap-3 p-4 md:p-6">
          {activeConversation.messages.map((message) => {
            const isMe = message.sender === "me";
            return (
              <div
                key={message.id}
                className={cn(
                  "flex flex-col gap-1",
                  isMe ? "items-end" : "items-start"
                )}
              >
                {message.author && !isMe ? (
                  <span className="text-muted-foreground px-1 text-[11px] font-medium">
                    {message.author}
                  </span>
                ) : null}
                <div
                  className={cn(
                    "max-w-[82%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed shadow-xs sm:max-w-[70%]",
                    isMe
                      ? "bg-primary text-primary-foreground rounded-br-sm"
                      : "bg-card text-foreground border-border rounded-bl-sm border"
                  )}
                >
                  <p>{message.text}</p>
                  {message.attachment ? (
                    <div
                      className={cn(
                        "mt-2 flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs",
                        isMe
                          ? "bg-primary-foreground/15 text-primary-foreground"
                          : "bg-raised text-foreground"
                      )}
                    >
                      {message.attachment.kind === "image" ? (
                        <ImageIcon className="size-3.5" strokeWidth={2} />
                      ) : message.attachment.kind === "audio" ? (
                        <Mic className="size-3.5" strokeWidth={2} />
                      ) : (
                        <FileText className="size-3.5" strokeWidth={2} />
                      )}
                      <span className="truncate font-medium">
                        {message.attachment.name}
                      </span>
                    </div>
                  ) : null}
                </div>
                <div className="text-muted-foreground flex items-center gap-1 px-1 text-[11px]">
                  <span>{message.time}</span>
                  {isMe ? (
                    message.read ? (
                      <CheckCheck
                        className="text-accent size-3"
                        strokeWidth={2}
                      />
                    ) : (
                      <Check className="size-3" strokeWidth={2} />
                    )
                  ) : null}
                </div>
              </div>
            );
          })}
          <div ref={messagesEndRef} />
        </div>
      </ScrollArea>

      {/* Composer */}
      <form
        onSubmit={handleSendMessage}
        className="bg-card border-border border-t p-3 md:px-5 md:py-3.5"
      >
        {pendingAttachment ? (
          <div className="bg-accent-surface text-accent mb-2 flex items-center justify-between rounded-lg px-3 py-1.5 text-xs font-medium">
            <span className="truncate">Attached: {pendingAttachment.name}</span>
            <button
              type="button"
              onClick={() => setPendingAttachment(null)}
              className="hover:underline"
            >
              Remove
            </button>
          </div>
        ) : null}

        <InputGroup className="bg-paper h-11 rounded-xl">
          <InputGroupAddon align="inline-start">
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <InputGroupButton
                    size="icon-sm"
                    aria-label="Add attachment"
                  />
                }
              >
                <Paperclip className="size-4" strokeWidth={2} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" side="top">
                <DropdownMenuItem
                  onClick={() =>
                    setPendingAttachment({
                      kind: "image",
                      name: "workspace-preview.png",
                    })
                  }
                >
                  <ImageIcon className="size-4" strokeWidth={2} />
                  <span>Attach image</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() =>
                    setPendingAttachment({
                      kind: "document",
                      name: "weekly-summary.pdf",
                    })
                  }
                >
                  <FileText className="size-4" strokeWidth={2} />
                  <span>Attach document</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <Popover>
              <PopoverTrigger
                render={
                  <InputGroupButton size="icon-sm" aria-label="Insert emoji" />
                }
              >
                <Smile className="size-4" strokeWidth={2} />
              </PopoverTrigger>
              <PopoverContent side="top" align="start" className="w-56 p-3">
                <PopoverHeader>
                  <PopoverTitle className="text-xs">Quick emoji</PopoverTitle>
                </PopoverHeader>
                <div className="grid grid-cols-4 gap-1.5">
                  {QUICK_EMOJIS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => setDraft((prev) => `${prev}${emoji}`)}
                      className="hover:bg-raised transition-liquid flex h-9 cursor-pointer items-center justify-center rounded-lg text-lg"
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </PopoverContent>
            </Popover>
          </InputGroupAddon>

          <InputGroupInput
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={`Message ${activeConversation.name}...`}
            aria-label="Message input"
          />

          <InputGroupAddon align="inline-end" className="gap-1">
            <InputGroupButton
              size="icon-sm"
              aria-label={isRecording ? "Stop voice note" : "Record voice note"}
              onClick={() => setIsRecording((prev) => !prev)}
              className={cn(
                isRecording && "bg-destructive/15 text-destructive"
              )}
            >
              {isRecording ? (
                <MicOff className="size-4" strokeWidth={2} />
              ) : (
                <Mic className="size-4" strokeWidth={2} />
              )}
            </InputGroupButton>

            <Button
              type="submit"
              size="icon-sm"
              aria-label="Send message"
              disabled={!draft.trim() && !pendingAttachment}
              className="rounded-lg"
            >
              <SendHorizontal className="size-4" strokeWidth={2} />
            </Button>
          </InputGroupAddon>
        </InputGroup>
      </form>
    </div>
  ) : null;

  return (
    <div className="h-full w-full overflow-hidden">
      {/* Desktop resizable 2-pane workspace */}
      <div className="hidden h-full md:block">
        <ResizablePanelGroup orientation="horizontal" className="h-full">
          <ResizablePanel defaultSize="32%" minSize="24%" maxSize="45%">
            {listPane}
          </ResizablePanel>
          <ResizableHandle withHandle />
          <ResizablePanel defaultSize="68%" minSize="45%">
            {threadPane}
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>

      {/* Mobile stacked view */}
      <div className="h-full md:hidden">
        {mobileShowThread ? threadPane : listPane}
      </div>
    </div>
  );
}

interface CallRecord {
  id: string;
  name: string;
  initials: string;
  number: string;
  direction: "incoming" | "outgoing" | "missed";
  duration: string;
  time: string;
}

const RECENT_CALLS: CallRecord[] = [
  {
    id: "call-1",
    name: "Elena Rostova",
    initials: "ER",
    number: "+1 (415) 555-0142",
    direction: "incoming",
    duration: "12m 18s",
    time: "Today, 10:15 AM",
  },
  {
    id: "call-2",
    name: "Marcus Chen",
    initials: "MC",
    number: "+1 (415) 555-0198",
    direction: "missed",
    duration: "Missed",
    time: "Today, 09:04 AM",
  },
  {
    id: "call-3",
    name: "David Kim",
    initials: "DK",
    number: "+1 (650) 555-0174",
    direction: "outgoing",
    duration: "5m 42s",
    time: "Yesterday, 4:30 PM",
  },
  {
    id: "call-4",
    name: "Sophia Alverez",
    initials: "SA",
    number: "+1 (212) 555-0129",
    direction: "incoming",
    duration: "8m 05s",
    time: "Mon, 2:10 PM",
  },
];

const DIALPAD_KEYS = [
  { digit: "1", sub: "" },
  { digit: "2", sub: "ABC" },
  { digit: "3", sub: "DEF" },
  { digit: "4", sub: "GHI" },
  { digit: "5", sub: "JKL" },
  { digit: "6", sub: "MNO" },
  { digit: "7", sub: "PQRS" },
  { digit: "8", sub: "TUV" },
  { digit: "9", sub: "WXYZ" },
  { digit: "*", sub: "" },
  { digit: "0", sub: "+" },
  { digit: "#", sub: "" },
];

export function PhoneWorkspace() {
  const [dialNumber, setDialNumber] = React.useState("");
  const [activeCall, setActiveCall] = React.useState<string | null>(null);
  const [isMuted, setIsMuted] = React.useState(false);
  const [recentCalls, setRecentCalls] =
    React.useState<CallRecord[]>(RECENT_CALLS);

  const startCall = React.useCallback((label: string, number: string) => {
    setActiveCall(`${label} (${number})`);
    setIsMuted(false);
    setRecentCalls((prev) => [
      {
        id: `call-${Date.now()}`,
        name: label,
        initials:
          label
            .split(/\s+/)
            .slice(0, 2)
            .map((p) => p[0]?.toUpperCase() ?? "")
            .join("") || "#",
        number,
        direction: "outgoing",
        duration: "Just placed",
        time: "Just now",
      },
      ...prev,
    ]);
  }, []);

  return (
    <ScrollArea className="h-full">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 md:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-foreground font-serif text-2xl font-medium tracking-tight">
              Phone & Voice
            </h1>
            <p className="text-muted-foreground text-sm">
              Place encrypted workspace calls or review recent call history.
            </p>
          </div>
          {activeCall ? (
            <div className="animate-liquid-slide bg-accent-surface border-accent/25 flex items-center gap-3 rounded-full border px-4 py-1.5">
              <span className="bg-positive size-2 animate-pulse rounded-full" />
              <span className="text-accent text-xs font-semibold">
                In call: {activeCall}
              </span>
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={() => setIsMuted((m) => !m)}
                aria-label={isMuted ? "Unmute" : "Mute"}
              >
                {isMuted ? (
                  <MicOff className="size-3.5" strokeWidth={2} />
                ) : (
                  <Mic className="size-3.5" strokeWidth={2} />
                )}
              </Button>
              <Button
                variant="destructive"
                size="icon-xs"
                className="rounded-full"
                onClick={() => setActiveCall(null)}
                aria-label="End call"
              >
                <PhoneOff className="size-3.5" strokeWidth={2} />
              </Button>
            </div>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Dialer */}
          <Card className="lg:col-span-5">
            <CardHeader>
              <CardTitle className="text-base">Dialer</CardTitle>
              <CardDescription>
                Enter an extension or phone number
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="bg-paper border-border flex items-center justify-between rounded-xl border px-3 py-2.5">
                <input
                  type="tel"
                  value={dialNumber}
                  onChange={(e) => setDialNumber(e.target.value)}
                  placeholder="+1 (415) 555-0100"
                  aria-label="Phone number"
                  className="text-foreground placeholder:text-muted-foreground w-full bg-transparent font-mono text-lg font-medium outline-none"
                />
                {dialNumber ? (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => setDialNumber((prev) => prev.slice(0, -1))}
                    aria-label="Backspace"
                  >
                    <Delete className="size-4" strokeWidth={2} />
                  </Button>
                ) : null}
              </div>

              <div className="grid grid-cols-3 gap-2">
                {DIALPAD_KEYS.map((item) => (
                  <button
                    key={item.digit}
                    type="button"
                    onClick={() =>
                      setDialNumber((prev) => `${prev}${item.digit}`)
                    }
                    className="bg-paper hover:bg-raised border-border transition-liquid flex h-13 cursor-pointer flex-col items-center justify-center rounded-xl border active:scale-[0.97]"
                  >
                    <span className="text-foreground text-base leading-none font-semibold">
                      {item.digit}
                    </span>
                    {item.sub ? (
                      <span className="text-muted-foreground mt-1 text-[10px] tracking-widest">
                        {item.sub}
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 pt-1">
                <Button
                  className="h-10 flex-1 rounded-xl"
                  disabled={!dialNumber.trim()}
                  onClick={() => startCall("Direct Dial", dialNumber.trim())}
                >
                  <PhoneCall className="size-4" strokeWidth={2} />
                  <span>Call</span>
                </Button>
                <Button
                  variant="outline"
                  size="icon-lg"
                  aria-label="Audio output"
                >
                  <Volume2 className="size-4" strokeWidth={2} />
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Recent Calls */}
          <Card className="lg:col-span-7">
            <CardHeader>
              <CardTitle className="text-base">Recent Calls</CardTitle>
              <CardDescription>
                Inbound, outbound, and missed workspace calls
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Tabs defaultValue="all">
                <TabsList className="mb-3">
                  <TabsTrigger value="all">All</TabsTrigger>
                  <TabsTrigger value="missed">Missed</TabsTrigger>
                </TabsList>

                {(["all", "missed"] as const).map((tab) => {
                  const list =
                    tab === "missed"
                      ? recentCalls.filter((c) => c.direction === "missed")
                      : recentCalls;
                  return (
                    <TabsContent key={tab} value={tab}>
                      <div className="divide-border flex flex-col divide-y">
                        {list.map((record) => (
                          <div
                            key={record.id}
                            className="flex items-center justify-between gap-3 py-3 first:pt-1 last:pb-1"
                          >
                            <div className="flex min-w-0 items-center gap-3">
                              <Avatar size="default">
                                <AvatarFallback>
                                  {record.initials}
                                </AvatarFallback>
                              </Avatar>
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span
                                    className={cn(
                                      "truncate text-sm font-medium",
                                      record.direction === "missed"
                                        ? "text-destructive"
                                        : "text-foreground"
                                    )}
                                  >
                                    {record.name}
                                  </span>
                                </div>
                                <div className="text-muted-foreground flex items-center gap-1.5 text-xs">
                                  {record.direction === "missed" ? (
                                    <PhoneMissed
                                      className="text-destructive size-3"
                                      strokeWidth={2}
                                    />
                                  ) : record.direction === "incoming" ? (
                                    <ArrowDownLeft
                                      className="text-positive size-3"
                                      strokeWidth={2}
                                    />
                                  ) : (
                                    <ArrowUpRight
                                      className="text-accent size-3"
                                      strokeWidth={2}
                                    />
                                  )}
                                  <span>{record.number}</span>
                                  <span>·</span>
                                  <span>{record.duration}</span>
                                </div>
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-2">
                              <span className="text-muted-foreground hidden text-xs sm:inline">
                                {record.time}
                              </span>
                              <Button
                                variant="soft"
                                size="icon-sm"
                                aria-label={`Call ${record.name}`}
                                onClick={() =>
                                  startCall(record.name, record.number)
                                }
                              >
                                <Phone className="size-3.5" strokeWidth={2} />
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </TabsContent>
                  );
                })}
              </Tabs>
            </CardContent>
          </Card>
        </div>
      </div>
    </ScrollArea>
  );
}

type AvailabilityMode = "available" | "focus" | "meeting" | "away";

interface StatusUpdateItem {
  id: string;
  name: string;
  initials: string;
  role: string;
  availability: AvailabilityMode;
  message: string;
  updatedAt: string;
  likes: number;
  liked?: boolean;
}

const AVAILABILITY_META: Record<
  AvailabilityMode,
  { label: string; dotClass: string }
> = {
  available: { label: "Available", dotClass: "bg-positive" },
  focus: { label: "Deep Focus", dotClass: "bg-primary" },
  meeting: { label: "In a Meeting", dotClass: "bg-amber-500" },
  away: { label: "Away", dotClass: "bg-muted-foreground" },
};

const INITIAL_TEAM_STATUSES: StatusUpdateItem[] = [
  {
    id: "st-1",
    name: "Elena Rostova",
    initials: "ER",
    role: "Product Design",
    availability: "focus",
    message: "Reviewing Q4 editorial inbox hierarchy & warm-paper tokens.",
    updatedAt: "14m ago",
    likes: 4,
  },
  {
    id: "st-2",
    name: "Marcus Chen",
    initials: "MC",
    role: "Infrastructure",
    availability: "available",
    message: "Monitoring alpha-home-01 Quadlet rollouts — everything nominal.",
    updatedAt: "42m ago",
    likes: 3,
  },
  {
    id: "st-3",
    name: "David Kim",
    initials: "DK",
    role: "Security",
    availability: "meeting",
    message: "In OAuth & Vault attestation review until 2:00 PM.",
    updatedAt: "1h ago",
    likes: 2,
  },
  {
    id: "st-4",
    name: "Sophia Alverez",
    initials: "SA",
    role: "Customer Success",
    availability: "available",
    message: "Onboarding three new workspace teams onto Mailox AI triage.",
    updatedAt: "2h ago",
    likes: 5,
  },
];

export function StatusWorkspace() {
  const [myAvailability, setMyAvailability] =
    React.useState<AvailabilityMode>("available");
  const [myMessage, setMyMessage] = React.useState(
    "Clearing priority inbox threads and shipping updates."
  );
  const [teamStatuses, setTeamStatuses] = React.useState<StatusUpdateItem[]>(
    INITIAL_TEAM_STATUSES
  );

  const handlePublishStatus = React.useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      const trimmed = myMessage.trim();
      if (!trimmed) return;
      setTeamStatuses((prev) => [
        {
          id: `st-${Date.now()}`,
          name: "You",
          initials: "ME",
          role: "Workspace Member",
          availability: myAvailability,
          message: trimmed,
          updatedAt: "Just now",
          likes: 0,
        },
        ...prev.filter((item) => item.name !== "You"),
      ]);
    },
    [myAvailability, myMessage]
  );

  const toggleLike = React.useCallback((id: string) => {
    setTeamStatuses((prev) =>
      prev.map((item) =>
        item.id === id
          ? {
              ...item,
              liked: !item.liked,
              likes: item.liked ? item.likes - 1 : item.likes + 1,
            }
          : item
      )
    );
  }, []);

  return (
    <ScrollArea className="h-full">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 p-4 md:p-8">
        <div>
          <h1 className="text-foreground font-serif text-2xl font-medium tracking-tight">
            Team Status
          </h1>
          <p className="text-muted-foreground text-sm">
            Share your availability and see what everyone across Mailox is
            focused on.
          </p>
        </div>

        {/* Publish own status */}
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Radio className="text-accent size-4" strokeWidth={2} />
                <CardTitle className="text-base">Your Status</CardTitle>
              </div>
              <Badge variant="soft" className="gap-1.5">
                <span
                  className={cn(
                    "size-2 rounded-full",
                    AVAILABILITY_META[myAvailability].dotClass
                  )}
                />
                {AVAILABILITY_META[myAvailability].label}
              </Badge>
            </div>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={handlePublishStatus}
              className="flex flex-col gap-3"
            >
              <div className="flex flex-wrap gap-1.5">
                {(Object.keys(AVAILABILITY_META) as AvailabilityMode[]).map(
                  (mode) => {
                    const active = myAvailability === mode;
                    return (
                      <Button
                        key={mode}
                        type="button"
                        size="sm"
                        variant={active ? "soft" : "outline"}
                        onClick={() => setMyAvailability(mode)}
                        className="gap-1.5"
                      >
                        <span
                          className={cn(
                            "size-2 rounded-full",
                            AVAILABILITY_META[mode].dotClass
                          )}
                        />
                        {AVAILABILITY_META[mode].label}
                      </Button>
                    );
                  }
                )}
              </div>

              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  value={myMessage}
                  onChange={(e) => setMyMessage(e.target.value)}
                  placeholder="What are you working on?"
                  aria-label="Status update message"
                  className="flex-1"
                />
                <Button type="submit" className="shrink-0">
                  <Sparkles className="size-4" strokeWidth={2} />
                  <span>Post update</span>
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>

        <Separator />

        {/* Team updates feed */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {teamStatuses.map((item) => {
            const meta = AVAILABILITY_META[item.availability];
            return (
              <Card key={item.id} className="animate-liquid-slide gap-3 py-4">
                <CardContent className="flex flex-col gap-3 px-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <Avatar size="default">
                        <AvatarFallback>{item.initials}</AvatarFallback>
                        <AvatarBadge className={meta.dotClass} />
                      </Avatar>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-foreground truncate text-sm font-semibold">
                            {item.name}
                          </span>
                          <Badge variant="outline" className="text-[11px]">
                            {meta.label}
                          </Badge>
                        </div>
                        <p className="text-muted-foreground text-xs">
                          {item.role} · {item.updatedAt}
                        </p>
                      </div>
                    </div>
                  </div>

                  <p className="text-foreground text-sm leading-relaxed">
                    {item.message}
                  </p>

                  <div className="flex items-center justify-end">
                    <Button
                      variant={item.liked ? "soft" : "ghost"}
                      size="xs"
                      onClick={() => toggleLike(item.id)}
                    >
                      <span>👍</span>
                      <span>{item.likes}</span>
                    </Button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      </div>
    </ScrollArea>
  );
}
