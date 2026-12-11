export const MAIL_CATEGORIES = [
  "All",
  "Work",
  "Finance",
  "Purchases",
  "Travel",
  "Education",
  "Security",
  "Social",
  "Promotions",
  "Spam",
  "Personal",
] as const;

export type MailCategory = (typeof MAIL_CATEGORIES)[number];
export type EmailCategory = Exclude<MailCategory, "All">;

export type MailFolder =
  | "inbox"
  | "starred"
  | "sent"
  | "drafts"
  | "scheduled"
  | "snoozed"
  | "archive"
  | "spam"
  | "trash"
  | "all";

export type MailSyncStatus =
  "idle" | "syncing" | "connected" | "needs_reauth" | "error" | "disconnected";

export interface EmailAddress {
  name?: string | null;
  email: string;
}

export interface MailAccount {
  id: string;
  provider: "gmail" | string;
  email: string;
  display_name?: string | null;
  is_default: boolean;
  is_primary?: boolean;
  sync_enabled?: boolean;
  needs_reauth?: boolean;
  status: MailSyncStatus | string;
  sync_status?: MailSyncStatus | string;
  last_synced_at?: string | null;
  history_id?: string | null;
  unread_count?: number;
  signature?: string | null;
  scopes?: string[];
  error_message?: string | null;
  created_at?: string;
}

export interface MailLabel {
  id: string;
  account_id?: string;
  name: string;
  type?: string;
  unread_count?: number;
  total_count?: number;
}

export type AttachmentScanStatus =
  "pending" | "clean" | "infected" | "failed" | "skipped" | string;

export interface MailAttachment {
  id: string;
  message_id?: string;
  draft_id?: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  content_id?: string | null;
  is_inline?: boolean;
  scan_status?: AttachmentScanStatus;
  download_url?: string | null;
}

export interface MailClassification {
  category: string;
  subcategory?: string | null;
  confidence?: number | null;
  source?: "ai" | "rule" | "user" | string;
  is_spam?: boolean;
  updated_at?: string | null;
}

export interface MailMessage {
  id: string;
  thread_id: string;
  account_id: string;
  provider_message_id?: string | null;
  from: EmailAddress;
  to: EmailAddress[];
  cc?: EmailAddress[];
  bcc?: EmailAddress[];
  reply_to?: EmailAddress[];
  subject: string;
  snippet?: string | null;
  body_html?: string | null;
  body_text?: string | null;
  has_remote_images?: boolean;
  sent_at?: string | null;
  received_at: string;
  is_read: boolean;
  is_starred?: boolean;
  is_draft?: boolean;
  folder?: MailFolder | string;
  labels?: string[];
  attachments: MailAttachment[];
  classification?: MailClassification | null;
}

export interface MailThreadSummary {
  id: string;
  account_id: string;
  subject: string;
  snippet: string;
  participants: EmailAddress[];
  last_message_at: string;
  message_count: number;
  unread_count: number;
  is_read: boolean;
  is_starred: boolean;
  has_attachments: boolean;
  folder: MailFolder | string;
  labels?: string[];
  snoozed_until?: string | null;
  classification?: MailClassification | null;
  ai_summary?: string | null;
}

export interface MailThreadDetail extends MailThreadSummary {
  messages: MailMessage[];
}

export interface MailThreadListParams {
  folder?: MailFolder | string;
  category?: string;
  label?: string;
  account_id?: string;
  q?: string;
  unread_only?: boolean;
  starred?: boolean;
  has_attachment?: boolean;
  from_email?: string;
  cursor?: string | number | null;
  limit?: number;
}

export interface MailThreadListResponse {
  items: MailThreadSummary[];
  next_cursor?: string | number | null;
  total?: number;
  unread_total?: number;
}

export interface CategoryOrFolderCount {
  total: number;
  unread: number;
}

export interface MailFolderCounts {
  folders: Record<string, CategoryOrFolderCount>;
  categories: Record<string, CategoryOrFolderCount>;
}

export type ThreadActionType =
  | "archive"
  | "unarchive"
  | "trash"
  | "untrash"
  | "restore"
  | "delete_forever"
  | "mark_read"
  | "mark_unread"
  | "star"
  | "unstar"
  | "mark_spam"
  | "not_spam"
  | "snooze"
  | "unsnooze"
  | "add_label"
  | "remove_label"
  | "move";

export interface ThreadMutationInput {
  action: ThreadActionType;
  folder?: string;
  label_id?: string;
  snoozed_until?: string | null;
  category?: string;
  subcategory?: string;
}

export interface BatchThreadMutationInput {
  thread_ids: string[];
  action: ThreadActionType;
  folder?: string;
  label_id?: string;
  snoozed_until?: string | null;
}

export type ComposerMode = "new" | "reply" | "reply_all" | "forward" | "draft";

export interface MailDraft {
  id: string;
  account_id: string;
  thread_id?: string | null;
  in_reply_to_message_id?: string | null;
  mode?: ComposerMode;
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
  subject: string;
  body_html: string;
  body_text: string;
  attachments: MailAttachment[];
  revision: number;
  scheduled_at?: string | null;
  updated_at: string;
  created_at?: string;
}

export interface SaveDraftInput {
  account_id: string;
  thread_id?: string | null;
  in_reply_to_message_id?: string | null;
  mode?: ComposerMode;
  to: EmailAddress[];
  cc?: EmailAddress[];
  bcc?: EmailAddress[];
  subject: string;
  body_html: string;
  body_text: string;
  attachment_ids?: string[];
  revision?: number;
}

export interface SendMailInput {
  account_id: string;
  draft_id?: string | null;
  thread_id?: string | null;
  in_reply_to_message_id?: string | null;
  to: EmailAddress[];
  cc?: EmailAddress[];
  bcc?: EmailAddress[];
  subject: string;
  body_html: string;
  body_text: string;
  attachment_ids?: string[];
  scheduled_at?: string | null;
  idempotency_key: string;
}

export interface SendMailResponse {
  id: string;
  status:
    | "queued"
    | "sent"
    | "scheduled"
    | "reconciling"
    | "delivery_unknown"
    | string;
  thread_id?: string | null;
  message_id?: string | null;
  scheduled_at?: string | null;
}

export interface ScheduledMessage {
  id: string;
  account_id: string;
  to: EmailAddress[];
  subject: string;
  scheduled_at: string;
  status:
    | "scheduled"
    | "cancelled"
    | "sent"
    | "failed"
    | "reconciling"
    | "delivery_unknown"
    | string;
}

export interface MailPreferences {
  timezone: string;
  block_remote_images: boolean;
  ai_consent_granted: boolean;
  ai_auto_classify: boolean;
  ai_auto_summarize: boolean;
  ai_confidence_threshold?: number;
  undo_send_seconds?: number;
  default_account_id?: string | null;
  signature?: string | null;
  density?: "comfortable" | "compact";
}

export type AiToneOption =
  "professional" | "concise" | "friendly" | "formal" | "direct";

export interface AiThreadSummary {
  thread_id: string;
  summary: string;
  key_points?: string[];
  action_items?: string[];
  generated_at: string;
  cached?: boolean;
}

export interface AiComposeInput {
  action: "draft" | "rewrite" | "tone" | "reply";
  prompt?: string;
  current_text?: string;
  subject?: string;
  tone?: AiToneOption;
  thread_id?: string | null;
  account_id?: string | null;
}

export interface AiComposeResponse {
  subject?: string | null;
  body_text: string;
  body_html?: string | null;
}

export type MailEventType =
  | "connected"
  | "heartbeat"
  | "sync.started"
  | "sync.completed"
  | "sync.error"
  | "thread.updated"
  | "thread.created"
  | "message.created"
  | "classification.updated"
  | "draft.updated"
  | "send.completed"
  | "account.updated";

export interface MailSseEvent {
  type: MailEventType | string;
  account_id?: string;
  thread_id?: string;
  message_id?: string;
  draft_id?: string;
  data?: Record<string, unknown>;
  timestamp?: string;
}
