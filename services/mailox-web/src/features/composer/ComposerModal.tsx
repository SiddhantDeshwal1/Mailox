"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import {
  AlertTriangle,
  Bold,
  CalendarClock,
  Check,
  FileText,
  Italic,
  List,
  Loader2,
  Paperclip,
  Quote,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { formatFileSize } from "@/features/mail/AttachmentPreviewModal";
import {
  ApiError,
  createMailDraft,
  deleteMailAttachment,
  deleteMailDraft,
  generateAiCompose,
  getMailDraft,
  sendMailMessage,
  updateMailDraft,
  updateMailPreferences,
  uploadMailAttachment,
} from "@/lib/apiClient";
import type {
  AiToneOption,
  ComposerMode,
  EmailAddress,
  MailAccount,
  MailAttachment,
  MailDraft,
  SendMailResponse,
} from "@/lib/mail/types";
import { useMailStore } from "@/stores/mailStore";

export const MAX_COMPOSER_ATTACHMENT_BYTES = 25 * 1024 * 1024; // 25 MB

export interface ComposerModalProps {
  isOpen: boolean;
  onClose: () => void;
  accounts: MailAccount[];
  defaultAccountId?: string | null;
  mode?: ComposerMode;
  draftId?: string | null;
  threadId?: string | null;
  inReplyToMessageId?: string | null;
  initialTo?: EmailAddress[];
  initialCc?: EmailAddress[];
  initialBcc?: EmailAddress[];
  initialSubject?: string;
  initialBodyText?: string;
  initialBodyHtml?: string;
  timezone?: string;
  aiEnabled?: boolean;
  aiConsentGranted?: boolean;
  onGrantAiConsent?: () => Promise<void> | void;
  onDraftSaved?: (draft: MailDraft) => void;
  onSent?: (result: SendMailResponse) => void;
  onDiscard?: (draftId?: string | null) => void;
}

interface PendingUploadItem {
  tempId: string;
  filename: string;
  sizeBytes: number;
  progress: number;
  error?: string;
}

const EMAIL_VALIDATION_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

function createIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `mailox-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function parseRecipientToken(raw: string): EmailAddress | null {
  const trimmed = raw.trim().replace(/,+$/, "").trim();
  if (!trimmed) {
    return null;
  }

  const bracketMatch =
    /^(?:"?([^"]*)"?\s*)?<([^<>@\s]+@[^<>@\s]+\.[^<>@\s]+)>$/.exec(trimmed);
  if (bracketMatch) {
    const email = bracketMatch[2].trim().toLowerCase();
    const name = bracketMatch[1]?.trim() || null;
    if (EMAIL_VALIDATION_RE.test(email)) {
      return { email, ...(name ? { name } : {}) };
    }
    return null;
  }

  const email = trimmed.toLowerCase();
  if (EMAIL_VALIDATION_RE.test(email)) {
    return { email };
  }
  return null;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function plainTextToHtml(text: string): string {
  if (!text.trim()) {
    return "";
  }
  return text
    .split(/\n{2,}/)
    .map((para) => `<p>${escapeHtml(para).replace(/\n/g, "<br />")}</p>`)
    .join("");
}

function htmlToPlainText(html: string): string {
  if (!html) {
    return "";
  }
  if (typeof document !== "undefined") {
    const div = document.createElement("div");
    div.innerHTML = html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|blockquote|h[1-6])>/gi, "\n");
    return (div.textContent || div.innerText || "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function computeSchedulePreset(
  preset: "tomorrow_morning" | "tomorrow_afternoon" | "monday_morning"
): string {
  const now = new Date();
  const target = new Date(now);
  if (preset === "tomorrow_morning") {
    target.setDate(target.getDate() + 1);
    target.setHours(8, 0, 0, 0);
  } else if (preset === "tomorrow_afternoon") {
    target.setDate(target.getDate() + 1);
    target.setHours(13, 0, 0, 0);
  } else {
    const daysUntilMonday = (8 - target.getDay()) % 7 || 7;
    target.setDate(target.getDate() + daysUntilMonday);
    target.setHours(8, 0, 0, 0);
  }
  return target.toISOString();
}

function RecipientChipInput({
  id,
  label,
  recipients,
  onChange,
  placeholder,
}: {
  id: string;
  label: string;
  recipients: EmailAddress[];
  onChange: (next: EmailAddress[]) => void;
  placeholder?: string;
}) {
  const [inputValue, setInputValue] = useState("");
  const [invalidInput, setInvalidInput] = useState<string | null>(null);

  function commitInput(rawText: string) {
    const tokens = rawText
      .split(/[,;\n]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (tokens.length === 0) {
      setInputValue("");
      setInvalidInput(null);
      return;
    }

    const nextRecipients = [...recipients];
    const invalidTokens: string[] = [];

    for (const token of tokens) {
      const parsed = parseRecipientToken(token);
      if (!parsed) {
        invalidTokens.push(token);
        continue;
      }
      if (!nextRecipients.some((r) => r.email === parsed.email)) {
        nextRecipients.push(parsed);
      }
    }

    onChange(nextRecipients);
    if (invalidTokens.length > 0) {
      setInputValue(invalidTokens.join(", "));
      setInvalidInput(`Invalid email address: ${invalidTokens[0]}`);
    } else {
      setInputValue("");
      setInvalidInput(null);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" || event.key === "," || event.key === "Tab") {
      if (inputValue.trim()) {
        event.preventDefault();
        commitInput(inputValue);
      }
    } else if (
      event.key === "Backspace" &&
      !inputValue &&
      recipients.length > 0
    ) {
      onChange(recipients.slice(0, -1));
    }
  }

  return (
    <div className="space-y-1">
      <div className="flex items-start gap-2 py-1">
        <label
          htmlFor={id}
          className="text-ink-muted w-10 shrink-0 pt-1.5 text-xs font-medium"
        >
          {label}
        </label>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {recipients.map((recipient) => (
            <span
              key={recipient.email}
              className="border-hairline bg-paper text-ink inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 text-xs"
            >
              <span className="truncate font-mono text-[11px]">
                {recipient.name
                  ? `${recipient.name} <${recipient.email}>`
                  : recipient.email}
              </span>
              <button
                type="button"
                onClick={() =>
                  onChange(
                    recipients.filter((r) => r.email !== recipient.email)
                  )
                }
                aria-label={`Remove ${recipient.email}`}
                className="text-ink-muted hover:text-ink ml-0.5 rounded-xs"
              >
                <X className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
              </button>
            </span>
          ))}
          <input
            id={id}
            type="text"
            value={inputValue}
            onChange={(e) => {
              setInputValue(e.target.value);
              if (invalidInput) {
                setInvalidInput(null);
              }
            }}
            onKeyDown={handleKeyDown}
            onBlur={() => {
              if (inputValue.trim()) {
                commitInput(inputValue);
              }
            }}
            placeholder={recipients.length === 0 ? placeholder : ""}
            className="text-ink placeholder:text-ink-muted min-w-[160px] flex-1 bg-transparent py-1 text-sm focus:outline-none"
          />
        </div>
      </div>
      {invalidInput ? (
        <p className="text-negative pl-12 text-xs">{invalidInput}</p>
      ) : null}
    </div>
  );
}

const EMPTY_RECIPIENTS: EmailAddress[] = [];

export function ComposerModal({
  isOpen,
  onClose,
  accounts,
  defaultAccountId,
  mode = "new",
  draftId: initialDraftId = null,
  threadId = null,
  inReplyToMessageId = null,
  initialTo = EMPTY_RECIPIENTS,
  initialCc = EMPTY_RECIPIENTS,
  initialBcc = EMPTY_RECIPIENTS,
  initialSubject = "",
  initialBodyText = "",
  initialBodyHtml = "",
  timezone,
  aiEnabled = false,
  aiConsentGranted = false,
  onGrantAiConsent,
  onDraftSaved,
  onSent,
  onDiscard,
}: ComposerModalProps) {
  const setPreferences = useMailStore((state) => state.setPreferences);

  const resolvedDefaultAccount = useMemo(() => {
    if (defaultAccountId) {
      const match = accounts.find((a) => a.id === defaultAccountId);
      if (match) {
        return match;
      }
    }
    return accounts.find((a) => a.is_default) ?? accounts[0] ?? null;
  }, [accounts, defaultAccountId]);

  const [accountId, setAccountId] = useState<string>(
    resolvedDefaultAccount?.id ?? ""
  );
  const [to, setTo] = useState<EmailAddress[]>(initialTo);
  const [cc, setCc] = useState<EmailAddress[]>(initialCc);
  const [bcc, setBcc] = useState<EmailAddress[]>(initialBcc);
  const [showCc, setShowCc] = useState(initialCc.length > 0);
  const [showBcc, setShowBcc] = useState(initialBcc.length > 0);
  const [subject, setSubject] = useState(initialSubject);
  const [plainMode, setPlainMode] = useState(false);
  const [bodyText, setBodyText] = useState(initialBodyText);
  const [bodyHtml, setBodyHtml] = useState(
    initialBodyHtml || plainTextToHtml(initialBodyText)
  );
  const [attachments, setAttachments] = useState<MailAttachment[]>([]);
  const [pendingUploads, setPendingUploads] = useState<PendingUploadItem[]>([]);

  const [draftId, setDraftId] = useState<string | null>(initialDraftId);
  const [revision, setRevision] = useState<number>(0);
  const [saveState, setSaveState] = useState<
    "idle" | "dirty" | "saving" | "saved" | "conflict" | "error"
  >("idle");
  const [conflictMessage, setConflictMessage] = useState<string | null>(null);
  const [conflictServerDraft, setConflictServerDraft] =
    useState<MailDraft | null>(null);

  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleInput, setScheduleInput] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() =>
    createIdempotencyKey()
  );

  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiTone, setAiTone] = useState<AiToneOption>("professional");
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiSuggestion, setAiSuggestion] = useState<{
    subject?: string | null;
    body_text: string;
    body_html?: string | null;
  } | null>(null);
  const [consentSaving, setConsentSaving] = useState(false);

  const richEditorRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const initializedRef = useRef(false);

  useEffect(() => {
    if (!isOpen) {
      initializedRef.current = false;
      return;
    }

    const startHtml = initialBodyHtml || plainTextToHtml(initialBodyText);
    const startText =
      initialBodyText ||
      (initialBodyHtml ? htmlToPlainText(initialBodyHtml) : "");

    setAccountId(resolvedDefaultAccount?.id ?? "");
    setTo(initialTo);
    setCc(initialCc);
    setBcc(initialBcc);
    setShowCc(initialCc.length > 0);
    setShowBcc(initialBcc.length > 0);
    setSubject(initialSubject);
    setBodyText(startText);
    setBodyHtml(startHtml);
    setPlainMode(false);
    setAttachments([]);
    setPendingUploads([]);
    setDraftId(initialDraftId);
    setRevision(0);
    setSaveState("idle");
    setConflictMessage(null);
    setConflictServerDraft(null);
    setSendError(null);
    setAttachmentError(null);
    setScheduleOpen(false);
    setScheduleInput("");
    setIdempotencyKey(createIdempotencyKey());
    setAiDrawerOpen(false);
    setAiSuggestion(null);
    setAiError(null);

    if (richEditorRef.current) {
      richEditorRef.current.innerHTML = startHtml;
    }

    if (initialDraftId) {
      void getMailDraft(initialDraftId)
        .then((loaded) => {
          setAccountId(loaded.account_id || resolvedDefaultAccount?.id || "");
          setTo(loaded.to ?? []);
          setCc(loaded.cc ?? []);
          setBcc(loaded.bcc ?? []);
          setShowCc((loaded.cc ?? []).length > 0);
          setShowBcc((loaded.bcc ?? []).length > 0);
          setSubject(loaded.subject ?? "");
          setBodyText(loaded.body_text ?? "");
          const loadedHtml =
            loaded.body_html || plainTextToHtml(loaded.body_text ?? "");
          setBodyHtml(loadedHtml);
          if (richEditorRef.current) {
            richEditorRef.current.innerHTML = loadedHtml;
          }
          setAttachments(loaded.attachments ?? []);
          setRevision(loaded.revision ?? 0);
          setSaveState("saved");
        })
        .catch(() => {
          // Leave initial props if draft fetch fails
        });
    }

    const timer = setTimeout(() => {
      initializedRef.current = true;
    }, 50);
    return () => clearTimeout(timer);
  }, [
    isOpen,
    initialDraftId,
    initialTo,
    initialCc,
    initialBcc,
    initialSubject,
    initialBodyText,
    initialBodyHtml,
    resolvedDefaultAccount,
  ]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleEsc = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleEsc);
    return () => window.removeEventListener("keydown", handleEsc);
  }, [isOpen, onClose]);

  const totalAttachmentBytes = useMemo(() => {
    const uploadedBytes = attachments.reduce(
      (sum, item) => sum + (item.size_bytes || 0),
      0
    );
    const pendingBytes = pendingUploads.reduce(
      (sum, item) => sum + item.sizeBytes,
      0
    );
    return uploadedBytes + pendingBytes;
  }, [attachments, pendingUploads]);

  const buildDraftPayload = useCallback(
    (overrideRevision?: number) => ({
      account_id: accountId,
      thread_id: threadId,
      in_reply_to_message_id: inReplyToMessageId,
      mode,
      to,
      cc,
      bcc,
      subject,
      body_html: plainMode ? plainTextToHtml(bodyText) : bodyHtml,
      body_text: plainMode ? bodyText : htmlToPlainText(bodyHtml) || bodyText,
      attachment_ids: attachments.map((a) => a.id),
      revision: overrideRevision ?? revision,
    }),
    [
      accountId,
      attachments,
      bcc,
      bodyHtml,
      bodyText,
      cc,
      inReplyToMessageId,
      mode,
      plainMode,
      revision,
      subject,
      threadId,
      to,
    ]
  );

  const persistDraft = useCallback(
    async (overrideRevision?: number): Promise<MailDraft | null> => {
      if (!accountId) {
        return null;
      }
      setSaveState("saving");
      try {
        const payload = buildDraftPayload(overrideRevision);
        const saved = draftId
          ? await updateMailDraft(draftId, payload)
          : await createMailDraft(payload);

        setDraftId(saved.id);
        setRevision(saved.revision);
        setSaveState("saved");
        setConflictMessage(null);
        setConflictServerDraft(null);
        onDraftSaved?.(saved);
        return saved;
      } catch (err) {
        if (
          err instanceof ApiError &&
          (err.status === 409 || err.code === "REVISION_CONFLICT")
        ) {
          setSaveState("conflict");
          setConflictMessage(
            "Updated elsewhere — Reload server draft or Keep mine."
          );
          const rawConflictDraft =
            (err.details?.latest_draft as
              Record<string, unknown> | undefined) ??
            (err.details?.draft as Record<string, unknown> | undefined) ??
            (err.details?.server_draft as
              Record<string, unknown> | undefined) ??
            null;
          const maybeDraft: MailDraft | null = rawConflictDraft
            ? {
                id: String(
                  rawConflictDraft.id ??
                    rawConflictDraft.draft_id ??
                    draftId ??
                    ""
                ),
                account_id: String(rawConflictDraft.account_id ?? accountId),
                thread_id:
                  typeof rawConflictDraft.thread_id === "string"
                    ? rawConflictDraft.thread_id
                    : null,
                to: Array.isArray(rawConflictDraft.to)
                  ? rawConflictDraft.to
                      .map((entry) =>
                        typeof entry === "string"
                          ? (parseRecipientToken(entry) ?? { email: entry })
                          : (entry as EmailAddress)
                      )
                      .filter((x): x is EmailAddress => Boolean(x))
                  : [],
                cc: Array.isArray(rawConflictDraft.cc)
                  ? rawConflictDraft.cc
                      .map((entry) =>
                        typeof entry === "string"
                          ? (parseRecipientToken(entry) ?? { email: entry })
                          : (entry as EmailAddress)
                      )
                      .filter((x): x is EmailAddress => Boolean(x))
                  : [],
                bcc: Array.isArray(rawConflictDraft.bcc)
                  ? rawConflictDraft.bcc
                      .map((entry) =>
                        typeof entry === "string"
                          ? (parseRecipientToken(entry) ?? { email: entry })
                          : (entry as EmailAddress)
                      )
                      .filter((x): x is EmailAddress => Boolean(x))
                  : [],
                subject: String(rawConflictDraft.subject ?? ""),
                body_html: String(rawConflictDraft.body_html ?? ""),
                body_text: String(rawConflictDraft.body_text ?? ""),
                attachments: Array.isArray(rawConflictDraft.attachments)
                  ? (rawConflictDraft.attachments as MailAttachment[])
                  : [],
                revision: Number(rawConflictDraft.revision ?? 1),
                updated_at: String(
                  rawConflictDraft.updated_at ?? new Date().toISOString()
                ),
              }
            : null;
          setConflictServerDraft(maybeDraft);
          return null;
        }
        setSaveState("error");
        return null;
      }
    },
    [accountId, buildDraftPayload, draftId, onDraftSaved]
  );

  // Debounced autosave — halts automatically when in conflict state
  useEffect(() => {
    if (
      !isOpen ||
      !initializedRef.current ||
      !accountId ||
      saveState === "conflict"
    ) {
      return;
    }

    const hasContent =
      to.length > 0 ||
      cc.length > 0 ||
      bcc.length > 0 ||
      subject.trim().length > 0 ||
      bodyText.trim().length > 0 ||
      attachments.length > 0;

    if (!hasContent && !draftId) {
      return;
    }

    setSaveState((prev) => (prev === "saving" ? prev : "dirty"));
    const timer = setTimeout(() => {
      void persistDraft();
    }, 1200);

    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isOpen,
    accountId,
    to,
    cc,
    bcc,
    subject,
    bodyText,
    bodyHtml,
    attachments,
  ]);

  async function handleReloadServerDraft() {
    if (!draftId && !conflictServerDraft) {
      return;
    }
    try {
      const serverDraft = draftId
        ? await getMailDraft(draftId)
        : conflictServerDraft!;
      setAccountId(serverDraft.account_id);
      setTo(serverDraft.to ?? []);
      setCc(serverDraft.cc ?? []);
      setBcc(serverDraft.bcc ?? []);
      setShowCc((serverDraft.cc ?? []).length > 0);
      setShowBcc((serverDraft.bcc ?? []).length > 0);
      setSubject(serverDraft.subject ?? "");
      setBodyText(serverDraft.body_text ?? "");
      const serverHtml =
        serverDraft.body_html || plainTextToHtml(serverDraft.body_text ?? "");
      setBodyHtml(serverHtml);
      if (richEditorRef.current) {
        richEditorRef.current.innerHTML = serverHtml;
      }
      setAttachments(serverDraft.attachments ?? []);
      setRevision(serverDraft.revision);
      setConflictMessage(null);
      setConflictServerDraft(null);
      setSaveState("saved");
    } catch (err) {
      setSendError(
        err instanceof Error ? err.message : "Unable to reload server draft."
      );
    }
  }

  async function handleKeepMineOnConflict() {
    if (!draftId) {
      return;
    }
    try {
      const latest = conflictServerDraft ?? (await getMailDraft(draftId));
      setRevision(latest.revision);
      await persistDraft(latest.revision);
    } catch (err) {
      setSendError(
        err instanceof Error ? err.message : "Unable to resolve draft conflict."
      );
    }
  }

  function syncFromRichEditor() {
    if (!richEditorRef.current) {
      return;
    }
    const nextHtml = richEditorRef.current.innerHTML;
    const nextText = richEditorRef.current.innerText || "";
    setBodyHtml(nextHtml);
    setBodyText(nextText);
    setIdempotencyKey(createIdempotencyKey());
  }

  function applyRichCommand(
    command: "bold" | "italic" | "insertUnorderedList" | "formatBlock",
    value?: string
  ) {
    if (plainMode || !richEditorRef.current) {
      return;
    }
    richEditorRef.current.focus();
    if (typeof document.execCommand === "function") {
      document.execCommand(command, false, value);
    }
    syncFromRichEditor();
  }

  function handleTogglePlainMode() {
    if (plainMode) {
      const convertedHtml = plainTextToHtml(bodyText);
      setBodyHtml(convertedHtml);
      setPlainMode(false);
      setTimeout(() => {
        if (richEditorRef.current) {
          richEditorRef.current.innerHTML = convertedHtml;
        }
      }, 0);
    } else {
      const convertedText = htmlToPlainText(bodyHtml) || bodyText;
      setBodyText(convertedText);
      setPlainMode(true);
    }
  }

  async function handleFilesSelected(files: FileList | null) {
    if (!files || files.length === 0) {
      return;
    }
    setAttachmentError(null);

    const fileArray = Array.from(files);
    const incomingTotal = fileArray.reduce((sum, f) => sum + f.size, 0);
    if (totalAttachmentBytes + incomingTotal > MAX_COMPOSER_ATTACHMENT_BYTES) {
      setAttachmentError(
        `Attachments exceed the 25 MB limit (${formatFileSize(
          totalAttachmentBytes + incomingTotal
        )} total).`
      );
      return;
    }

    for (const file of fileArray) {
      const tempId = `${file.name}-${Date.now()}-${Math.random()}`;
      setPendingUploads((prev) => [
        ...prev,
        {
          tempId,
          filename: file.name,
          sizeBytes: file.size,
          progress: 10,
        },
      ]);

      try {
        const uploaded = await uploadMailAttachment(file, {
          draftId,
          accountId,
          onProgress: (percent) => {
            setPendingUploads((prev) =>
              prev.map((item) =>
                item.tempId === tempId ? { ...item, progress: percent } : item
              )
            );
          },
        });

        setAttachments((prev) => [...prev, uploaded]);
        setPendingUploads((prev) =>
          prev.filter((item) => item.tempId !== tempId)
        );
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : `Failed to upload ${file.name}.`;
        setAttachmentError(msg);
        setPendingUploads((prev) =>
          prev.filter((item) => item.tempId !== tempId)
        );
      }
    }
  }

  async function handleRemoveAttachment(attachmentId: string) {
    setAttachments((prev) => prev.filter((a) => a.id !== attachmentId));
    try {
      await deleteMailAttachment(attachmentId);
    } catch {
      // Attachment already removed locally
    }
  }

  async function handleSend(scheduledAtIso?: string | null) {
    setSendError(null);

    if (!accountId) {
      setSendError("Connect a Gmail account before sending email.");
      return;
    }
    if (to.length === 0 && cc.length === 0 && bcc.length === 0) {
      setSendError("Add at least one recipient.");
      return;
    }
    if (pendingUploads.length > 0) {
      setSendError("Wait for attachment uploads to finish before sending.");
      return;
    }
    if (attachments.some((a) => a.scan_status === "infected")) {
      setSendError("Remove flagged attachments before sending.");
      return;
    }
    if (scheduledAtIso) {
      const targetMs = Date.parse(scheduledAtIso);
      if (Number.isNaN(targetMs) || targetMs <= Date.now()) {
        setSendError("Scheduled send time must be in the future.");
        return;
      }
    }

    setSending(true);
    try {
      const finalHtml = plainMode ? plainTextToHtml(bodyText) : bodyHtml;
      const finalText = plainMode
        ? bodyText
        : htmlToPlainText(bodyHtml) || bodyText;

      const result = await sendMailMessage({
        account_id: accountId,
        draft_id: draftId,
        thread_id: threadId,
        in_reply_to_message_id: inReplyToMessageId,
        to,
        cc,
        bcc,
        subject: subject.trim(),
        body_html: finalHtml,
        body_text: finalText,
        attachment_ids: attachments.map((a) => a.id),
        ...(scheduledAtIso ? { scheduled_at: scheduledAtIso } : {}),
        idempotency_key: idempotencyKey,
      });

      onSent?.(result);
      onClose();
    } catch (err) {
      setSendError(
        err instanceof Error ? err.message : "Unable to send message."
      );
    } finally {
      setSending(false);
    }
  }

  async function handleDiscardDraft() {
    if (draftId) {
      try {
        await deleteMailDraft(draftId);
      } catch {
        // Ignore discard error
      }
    }
    onDiscard?.(draftId);
    onClose();
  }

  async function handleRunAiAssist(
    action: "draft" | "rewrite" | "tone",
    toneOverride?: AiToneOption
  ) {
    setAiError(null);
    setAiLoading(true);
    try {
      const result = await generateAiCompose({
        action,
        prompt: aiPrompt.trim() || undefined,
        current_text: plainMode
          ? bodyText
          : htmlToPlainText(bodyHtml) || bodyText,
        subject: subject.trim() || undefined,
        tone: toneOverride ?? aiTone,
        thread_id: threadId,
        account_id: accountId || null,
      });
      setAiSuggestion(result);
    } catch (err) {
      setAiError(
        err instanceof Error
          ? err.message
          : "Unable to generate AI writing suggestion."
      );
    } finally {
      setAiLoading(false);
    }
  }

  async function handleGrantAiConsentClick() {
    setConsentSaving(true);
    setAiError(null);
    try {
      if (onGrantAiConsent) {
        await onGrantAiConsent();
      } else {
        const updated = await updateMailPreferences({
          ai_consent_granted: true,
        });
        setPreferences(updated);
      }
    } catch (err) {
      setAiError(
        err instanceof Error ? err.message : "Unable to save AI consent."
      );
    } finally {
      setConsentSaving(false);
    }
  }

  function applyAiSuggestion(replaceAll: boolean) {
    if (!aiSuggestion) {
      return;
    }
    if (aiSuggestion.subject && !subject.trim()) {
      setSubject(aiSuggestion.subject);
    }

    const nextText = replaceAll
      ? aiSuggestion.body_text
      : `${bodyText ? `${bodyText}\n\n` : ""}${aiSuggestion.body_text}`;
    const nextHtml =
      replaceAll && aiSuggestion.body_html
        ? aiSuggestion.body_html
        : plainTextToHtml(nextText);

    setBodyText(nextText);
    setBodyHtml(nextHtml);
    if (!plainMode && richEditorRef.current) {
      richEditorRef.current.innerHTML = nextHtml;
    }
    setAiSuggestion(null);
    setAiDrawerOpen(false);
  }

  if (!isOpen) {
    return null;
  }

  const titleLabel =
    mode === "reply"
      ? "Reply"
      : mode === "reply_all"
        ? "Reply all"
        : mode === "forward"
          ? "Forward message"
          : draftId
            ? "Edit draft"
            : "New message";

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-end lg:pointer-events-none lg:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="composer-modal-title"
    >
      <div
        className="bg-ink/35 lg:bg-ink/20 fixed inset-0 backdrop-blur-[1px] transition-opacity duration-150 motion-reduce:transition-none"
        onClick={onClose}
        aria-hidden="true"
      />

      <div className="border-hairline bg-card pointer-events-auto relative z-10 flex h-full w-full flex-col overflow-hidden shadow-2xl transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none lg:h-auto lg:max-h-[86vh] lg:w-[680px] lg:rounded-xl lg:border">
        <header className="border-hairline bg-paper flex shrink-0 items-center justify-between gap-3 border-b px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <h2
              id="composer-modal-title"
              className="text-ink truncate text-sm font-semibold"
            >
              {titleLabel}
            </h2>
            <span className="text-ink-muted font-mono text-xs">
              {saveState === "saving"
                ? "Saving..."
                : saveState === "saved"
                  ? "Saved"
                  : saveState === "conflict"
                    ? "Conflict"
                    : saveState === "error"
                      ? "Save failed"
                      : saveState === "dirty"
                        ? "Unsaved"
                        : ""}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {aiEnabled ? (
              <button
                type="button"
                onClick={() => setAiDrawerOpen((prev) => !prev)}
                aria-expanded={aiDrawerOpen}
                className={`focus-visible:ring-accent inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-none motion-reduce:transition-none ${
                  aiDrawerOpen
                    ? "border-accent bg-accent-soft text-accent"
                    : "border-hairline bg-card text-ink-secondary hover:bg-raised hover:text-ink"
                }`}
              >
                <Sparkles
                  className="text-accent h-3.5 w-3.5"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>AI Assist</span>
              </button>
            ) : null}

            <button
              type="button"
              onClick={() => void handleDiscardDraft()}
              aria-label="Discard draft"
              title="Discard draft"
              className="text-ink-muted hover:bg-raised hover:text-negative inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors duration-150 motion-reduce:transition-none"
            >
              <Trash2
                className="h-4 w-4"
                strokeWidth={1.5}
                aria-hidden="true"
              />
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close composer"
              className="text-ink-secondary hover:bg-raised hover:text-ink inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors duration-150 motion-reduce:transition-none"
            >
              <X className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
        </header>

        {saveState === "conflict" && conflictMessage ? (
          <div
            role="alert"
            className="border-b border-amber-700/20 bg-amber-50 px-4 py-2.5 text-xs text-amber-950"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertTriangle
                  className="h-4 w-4 shrink-0 text-amber-700"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span className="font-medium">{conflictMessage}</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleReloadServerDraft()}
                  className="border-hairline-strong bg-card text-ink hover:bg-raised inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium"
                >
                  <RefreshCw
                    className="h-3 w-3"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <span>Reload server draft</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleKeepMineOnConflict()}
                  className="bg-accent hover:bg-accent-hover rounded-md px-2.5 py-1 text-xs font-medium text-white"
                >
                  Keep mine
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {aiEnabled && aiDrawerOpen ? (
          <section
            aria-label="AI writing assistant"
            className="border-hairline bg-accent-soft/35 shrink-0 border-b px-4 py-3"
          >
            {!aiConsentGranted ? (
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <p className="text-ink-secondary max-w-md leading-relaxed">
                  Enable Mailox AI consent to draft, rewrite, or adjust message
                  tone. Your draft text is never used to train public ML models.
                </p>
                <button
                  type="button"
                  onClick={() => void handleGrantAiConsentClick()}
                  disabled={consentSaving}
                  className="bg-accent hover:bg-accent-hover inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-60"
                >
                  {consentSaving ? (
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin"
                      aria-hidden="true"
                    />
                  ) : null}
                  <span>Grant AI Consent</span>
                </button>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={aiPrompt}
                    onChange={(e) => setAiPrompt(e.target.value)}
                    placeholder="Describe what you want to write or change..."
                    className="border-hairline bg-card text-ink placeholder:text-ink-muted min-w-[200px] flex-1 rounded-lg border px-3 py-1.5 text-xs focus:outline-none"
                  />
                  <select
                    aria-label="AI tone"
                    value={aiTone}
                    onChange={(e) => setAiTone(e.target.value as AiToneOption)}
                    className="border-hairline bg-card text-ink rounded-lg border px-2.5 py-1.5 text-xs"
                  >
                    <option value="professional">Professional</option>
                    <option value="concise">Concise</option>
                    <option value="friendly">Friendly</option>
                    <option value="formal">Formal</option>
                    <option value="direct">Direct</option>
                  </select>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={aiLoading}
                    onClick={() => void handleRunAiAssist("draft")}
                    className="bg-accent hover:bg-accent-hover rounded-md px-2.5 py-1 text-xs font-medium text-white disabled:opacity-60"
                  >
                    Draft
                  </button>
                  <button
                    type="button"
                    disabled={aiLoading}
                    onClick={() => void handleRunAiAssist("rewrite")}
                    className="border-hairline bg-card text-ink hover:bg-raised rounded-md border px-2.5 py-1 text-xs font-medium disabled:opacity-60"
                  >
                    Rewrite
                  </button>
                  <button
                    type="button"
                    disabled={aiLoading}
                    onClick={() => void handleRunAiAssist("tone", "concise")}
                    className="border-hairline bg-card text-ink hover:bg-raised rounded-md border px-2.5 py-1 text-xs font-medium disabled:opacity-60"
                  >
                    Make concise
                  </button>
                  {aiLoading ? (
                    <span className="text-ink-muted inline-flex items-center gap-1 text-xs">
                      <Loader2
                        className="h-3.5 w-3.5 animate-spin"
                        aria-hidden="true"
                      />
                      <span>Generating...</span>
                    </span>
                  ) : null}
                </div>

                {aiError ? (
                  <p className="text-negative text-xs">{aiError}</p>
                ) : null}

                {aiSuggestion ? (
                  <div className="border-hairline bg-card space-y-2 rounded-lg border p-3">
                    {aiSuggestion.subject ? (
                      <p className="text-ink text-xs font-medium">
                        Subject: {aiSuggestion.subject}
                      </p>
                    ) : null}
                    <p className="text-ink-secondary max-h-36 overflow-y-auto text-xs leading-relaxed whitespace-pre-wrap">
                      {aiSuggestion.body_text}
                    </p>
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setAiSuggestion(null)}
                        className="text-ink-muted hover:text-ink text-xs font-medium"
                      >
                        Dismiss
                      </button>
                      <button
                        type="button"
                        onClick={() => applyAiSuggestion(false)}
                        className="border-hairline bg-paper text-ink hover:bg-raised rounded-md border px-2.5 py-1 text-xs font-medium"
                      >
                        Insert
                      </button>
                      <button
                        type="button"
                        onClick={() => applyAiSuggestion(true)}
                        className="bg-accent hover:bg-accent-hover inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-white"
                      >
                        <Check
                          className="h-3 w-3"
                          strokeWidth={2}
                          aria-hidden="true"
                        />
                        <span>Replace body</span>
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            )}
          </section>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <div className="divide-hairline divide-y">
            <div className="flex items-center justify-between gap-2 py-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <label
                  htmlFor="composer-from"
                  className="text-ink-muted w-10 shrink-0 text-xs font-medium"
                >
                  From
                </label>
                {accounts.length > 0 ? (
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <select
                      id="composer-from"
                      value={accountId}
                      onChange={(e) => setAccountId(e.target.value)}
                      className="text-ink min-w-0 flex-1 bg-transparent font-mono text-xs focus:outline-none"
                    >
                      {accounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.display_name
                            ? `${acc.display_name} <${acc.email}>`
                            : acc.email}
                          {acc.is_default ? " (Default)" : ""}
                        </option>
                      ))}
                    </select>
                    {accounts.find((a) => a.id === accountId)?.is_default ? (
                      <span className="border-hairline bg-paper text-accent shrink-0 rounded border px-1.5 py-0.5 text-[11px] font-medium">
                        Default
                      </span>
                    ) : null}
                  </div>
                ) : (
                  <span className="text-negative text-xs">
                    No connected Gmail account found
                  </span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-2 text-xs">
                {!showCc ? (
                  <button
                    type="button"
                    onClick={() => setShowCc(true)}
                    className="text-ink-muted hover:text-ink font-medium"
                  >
                    Cc
                  </button>
                ) : null}
                {!showBcc ? (
                  <button
                    type="button"
                    onClick={() => setShowBcc(true)}
                    className="text-ink-muted hover:text-ink font-medium"
                  >
                    Bcc
                  </button>
                ) : null}
              </div>
            </div>

            <RecipientChipInput
              id="composer-to"
              label="To"
              recipients={to}
              onChange={(next) => {
                setTo(next);
                setIdempotencyKey(createIdempotencyKey());
              }}
              placeholder="recipient@example.com"
            />

            {showCc ? (
              <RecipientChipInput
                id="composer-cc"
                label="Cc"
                recipients={cc}
                onChange={(next) => {
                  setCc(next);
                  setIdempotencyKey(createIdempotencyKey());
                }}
                placeholder="cc@example.com"
              />
            ) : null}

            {showBcc ? (
              <RecipientChipInput
                id="composer-bcc"
                label="Bcc"
                recipients={bcc}
                onChange={(next) => {
                  setBcc(next);
                  setIdempotencyKey(createIdempotencyKey());
                }}
                placeholder="bcc@example.com"
              />
            ) : null}

            <div className="flex items-center gap-2 py-2">
              <label
                htmlFor="composer-subject"
                className="text-ink-muted w-10 shrink-0 text-xs font-medium"
              >
                Subject
              </label>
              <input
                id="composer-subject"
                type="text"
                value={subject}
                onChange={(e) => {
                  setSubject(e.target.value);
                  setIdempotencyKey(createIdempotencyKey());
                }}
                placeholder="Subject"
                className="text-ink placeholder:text-ink-muted min-w-0 flex-1 bg-transparent text-sm font-medium focus:outline-none"
              />
            </div>
          </div>

          <div className="border-hairline bg-paper mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2 py-1.5">
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={plainMode}
                onClick={() => applyRichCommand("bold")}
                aria-label="Bold"
                title="Bold"
                className="text-ink-secondary hover:bg-raised hover:text-ink inline-flex h-7 w-7 items-center justify-center rounded disabled:opacity-40"
              >
                <Bold
                  className="h-3.5 w-3.5"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </button>
              <button
                type="button"
                disabled={plainMode}
                onClick={() => applyRichCommand("italic")}
                aria-label="Italic"
                title="Italic"
                className="text-ink-secondary hover:bg-raised hover:text-ink inline-flex h-7 w-7 items-center justify-center rounded disabled:opacity-40"
              >
                <Italic
                  className="h-3.5 w-3.5"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </button>
              <button
                type="button"
                disabled={plainMode}
                onClick={() => applyRichCommand("insertUnorderedList")}
                aria-label="Bulleted list"
                title="Bulleted list"
                className="text-ink-secondary hover:bg-raised hover:text-ink inline-flex h-7 w-7 items-center justify-center rounded disabled:opacity-40"
              >
                <List
                  className="h-3.5 w-3.5"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </button>
              <button
                type="button"
                disabled={plainMode}
                onClick={() => applyRichCommand("formatBlock", "blockquote")}
                aria-label="Quote"
                title="Quote"
                className="text-ink-secondary hover:bg-raised hover:text-ink inline-flex h-7 w-7 items-center justify-center rounded disabled:opacity-40"
              >
                <Quote
                  className="h-3.5 w-3.5"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </button>
            </div>

            <button
              type="button"
              onClick={handleTogglePlainMode}
              className="text-ink-muted hover:text-ink inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium"
            >
              <FileText
                className="h-3 w-3"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span>{plainMode ? "Rich editor" : "Plain text"}</span>
            </button>
          </div>

          <div className="mt-2">
            {plainMode ? (
              <textarea
                aria-label="Message body (plain text)"
                value={bodyText}
                onChange={(e) => {
                  setBodyText(e.target.value);
                  setIdempotencyKey(createIdempotencyKey());
                }}
                rows={10}
                placeholder="Write your message..."
                className="border-hairline bg-card text-ink placeholder:text-ink-muted min-h-[220px] w-full resize-y rounded-lg border p-3 text-sm leading-relaxed focus:outline-none"
              />
            ) : (
              <div
                ref={richEditorRef}
                role="textbox"
                aria-multiline="true"
                aria-label="Message body"
                contentEditable
                suppressContentEditableWarning
                onInput={syncFromRichEditor}
                className="border-hairline bg-card text-ink [&_blockquote]:border-hairline-strong [&_blockquote]:text-ink-secondary min-h-[220px] w-full rounded-lg border p-3 text-sm leading-relaxed focus:outline-none [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_ul]:list-disc [&_ul]:pl-5"
              />
            )}
          </div>

          {attachmentError ? (
            <p role="alert" className="text-negative mt-2 text-xs">
              {attachmentError}
            </p>
          ) : null}

          {attachments.length > 0 || pendingUploads.length > 0 ? (
            <div className="border-hairline mt-3 space-y-2 border-t pt-3">
              <div className="text-ink-muted flex items-center justify-between text-xs">
                <span>Attachments</span>
                <span className="font-mono tabular-nums">
                  {formatFileSize(totalAttachmentBytes)} / 25 MB
                </span>
              </div>

              <div className="flex flex-wrap gap-2">
                {pendingUploads.map((item) => (
                  <div
                    key={item.tempId}
                    className="border-hairline bg-paper inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs"
                  >
                    <Loader2
                      className="text-accent h-3.5 w-3.5 animate-spin"
                      aria-hidden="true"
                    />
                    <span className="max-w-[160px] truncate font-medium">
                      {item.filename}
                    </span>
                    <span className="text-ink-muted font-mono tabular-nums">
                      {item.progress}%
                    </span>
                  </div>
                ))}

                {attachments.map((att) => {
                  const infected = att.scan_status === "infected";
                  return (
                    <div
                      key={att.id}
                      className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                        infected
                          ? "border-negative/30 bg-negative/5 text-negative"
                          : "border-hairline bg-paper text-ink"
                      }`}
                    >
                      {infected ? (
                        <ShieldAlert
                          className="h-3.5 w-3.5 shrink-0"
                          aria-hidden="true"
                        />
                      ) : (
                        <Paperclip
                          className="text-ink-muted h-3.5 w-3.5 shrink-0"
                          aria-hidden="true"
                        />
                      )}
                      <span className="max-w-[160px] truncate font-medium">
                        {att.filename}
                      </span>
                      <span className="text-ink-muted font-mono tabular-nums">
                        {formatFileSize(att.size_bytes)}
                      </span>
                      {att.scan_status ? (
                        <span className="text-ink-muted font-mono text-[10px] uppercase">
                          {att.scan_status}
                        </span>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => void handleRemoveAttachment(att.id)}
                        aria-label={`Remove ${att.filename}`}
                        className="text-ink-muted hover:text-negative ml-0.5"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {sendError ? (
            <div
              role="alert"
              className="border-negative/25 bg-negative/5 text-negative mt-3 rounded-lg border px-3 py-2 text-xs"
            >
              {sendError}
            </div>
          ) : null}
        </div>

        <footer className="border-hairline bg-paper flex shrink-0 flex-wrap items-center justify-between gap-2 border-t px-4 py-3">
          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                void handleFilesSelected(e.target.files);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="border-hairline bg-card text-ink-secondary hover:bg-raised hover:text-ink focus-visible:ring-accent inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-none motion-reduce:transition-none"
            >
              <Paperclip
                className="h-3.5 w-3.5"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span>Attach</span>
            </button>
          </div>

          <div className="relative flex items-center gap-2">
            <button
              type="button"
              onClick={() => setScheduleOpen((prev) => !prev)}
              disabled={sending || !accountId}
              aria-expanded={scheduleOpen}
              className="border-hairline bg-card text-ink-secondary hover:bg-raised hover:text-ink focus-visible:ring-accent inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50 motion-reduce:transition-none"
            >
              <CalendarClock
                className="h-3.5 w-3.5"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span>Schedule</span>
            </button>

            {scheduleOpen ? (
              <div
                role="dialog"
                aria-label="Schedule send"
                className="border-hairline bg-card absolute right-0 bottom-11 z-20 w-72 rounded-xl border p-3.5 shadow-xl"
              >
                <p className="text-ink text-xs font-semibold">
                  Schedule send ({timezone || "local"})
                </p>
                <div className="mt-2 space-y-1">
                  <button
                    type="button"
                    onClick={() => {
                      setScheduleOpen(false);
                      void handleSend(
                        computeSchedulePreset("tomorrow_morning")
                      );
                    }}
                    className="text-ink-secondary hover:bg-raised hover:text-ink block w-full rounded-md px-2.5 py-1.5 text-left text-xs"
                  >
                    Tomorrow morning (8:00 AM)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setScheduleOpen(false);
                      void handleSend(
                        computeSchedulePreset("tomorrow_afternoon")
                      );
                    }}
                    className="text-ink-secondary hover:bg-raised hover:text-ink block w-full rounded-md px-2.5 py-1.5 text-left text-xs"
                  >
                    Tomorrow afternoon (1:00 PM)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setScheduleOpen(false);
                      void handleSend(computeSchedulePreset("monday_morning"));
                    }}
                    className="text-ink-secondary hover:bg-raised hover:text-ink block w-full rounded-md px-2.5 py-1.5 text-left text-xs"
                  >
                    Monday morning (8:00 AM)
                  </button>
                </div>
                <div className="border-hairline mt-2.5 space-y-2 border-t pt-2.5">
                  <label className="text-ink-muted block text-[11px] font-medium">
                    Custom date &amp; time
                  </label>
                  <input
                    type="datetime-local"
                    value={scheduleInput}
                    onChange={(e) => setScheduleInput(e.target.value)}
                    className="border-hairline bg-paper text-ink w-full rounded-md border px-2 py-1 text-xs"
                  />
                  <button
                    type="button"
                    disabled={!scheduleInput || sending}
                    onClick={() => {
                      const parsed = new Date(scheduleInput);
                      if (!Number.isNaN(parsed.getTime())) {
                        setScheduleOpen(false);
                        void handleSend(parsed.toISOString());
                      }
                    }}
                    className="bg-accent hover:bg-accent-hover w-full rounded-md px-2.5 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                  >
                    Schedule send
                  </button>
                </div>
              </div>
            ) : null}

            <button
              type="button"
              onClick={() => void handleSend(null)}
              disabled={sending || !accountId}
              className="bg-accent hover:bg-accent-hover focus-visible:ring-accent inline-flex h-9 items-center gap-1.5 rounded-lg px-4 text-xs font-medium text-white transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50 motion-reduce:transition-none"
            >
              {sending ? (
                <Loader2
                  className="h-3.5 w-3.5 animate-spin"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              ) : (
                <Send
                  className="h-3.5 w-3.5"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              )}
              <span>Send</span>
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
