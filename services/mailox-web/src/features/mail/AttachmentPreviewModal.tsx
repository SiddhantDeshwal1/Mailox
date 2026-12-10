"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Download,
  FileText,
  Loader2,
  Paperclip,
  ShieldAlert,
  X,
} from "lucide-react";
import { fetchAttachmentBlob } from "@/lib/apiClient";
import type { MailAttachment } from "@/lib/mail/types";

export interface AttachmentPreviewModalProps {
  attachment: MailAttachment | null;
  isOpen: boolean;
  onClose: () => void;
}

const PREVIEWABLE_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
]);

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return "0 B";
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${kb.toFixed(kb >= 10 ? 0 : 1)} KB`;
  }
  const mb = kb / 1024;
  return `${mb.toFixed(mb >= 10 ? 1 : 2)} MB`;
}

export function getAttachmentPreviewKind(
  contentType: string,
  filename: string
): "image" | "pdf" | "text" | "none" {
  const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  const lowerName = filename.trim().toLowerCase();

  if (PREVIEWABLE_IMAGE_TYPES.has(mime)) {
    return "image";
  }
  if (mime === "application/pdf" || lowerName.endsWith(".pdf")) {
    return "pdf";
  }
  if (
    mime === "text/plain" ||
    mime === "text/csv" ||
    lowerName.endsWith(".txt") ||
    lowerName.endsWith(".csv") ||
    lowerName.endsWith(".log")
  ) {
    return "text";
  }
  return "none";
}

export function isPreviewableAttachment(
  contentType: string,
  filename: string
): boolean {
  return getAttachmentPreviewKind(contentType, filename) !== "none";
}

export async function downloadMailAttachment(
  attachment: MailAttachment
): Promise<void> {
  const { blob, filename } = await fetchAttachmentBlob(attachment.id, {
    inline: false,
  });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = attachment.filename || filename || "attachment";
    link.rel = "noopener noreferrer";
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function AttachmentPreviewModal({
  attachment,
  isOpen,
  onClose,
}: AttachmentPreviewModalProps) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const previewKind = attachment
    ? getAttachmentPreviewKind(attachment.content_type, attachment.filename)
    : "none";
  const isInfected = attachment?.scan_status === "infected";

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen || !attachment) {
      setObjectUrl(null);
      setTextContent(null);
      setError(null);
      setLoading(false);
      return;
    }

    if (attachment.scan_status === "infected") {
      setObjectUrl(null);
      setTextContent(null);
      setLoading(false);
      setError(
        "This attachment failed security scanning and cannot be previewed."
      );
      return;
    }

    if (previewKind === "none") {
      setObjectUrl(null);
      setTextContent(null);
      setError(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    let createdUrl: string | null = null;

    const loadPreview = async () => {
      setLoading(true);
      setError(null);
      setTextContent(null);

      try {
        const { blob } = await fetchAttachmentBlob(attachment.id, {
          inline: true,
          signal: controller.signal,
        });

        if (controller.signal.aborted) {
          return;
        }

        if (previewKind === "text") {
          const text = await blob.text();
          if (!controller.signal.aborted) {
            setTextContent(text);
          }
        } else {
          createdUrl = URL.createObjectURL(blob);
          setObjectUrl(createdUrl);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          const msg =
            err instanceof Error
              ? err.message
              : "Unable to load attachment preview.";
          setError(msg);
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    };

    void loadPreview();

    return () => {
      controller.abort();
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [attachment, isOpen, previewKind]);

  if (!isOpen || !attachment) {
    return null;
  }

  async function handleDownload() {
    if (!attachment) {
      return;
    }
    setDownloading(true);
    setError(null);
    try {
      await downloadMailAttachment(attachment);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to download attachment."
      );
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="attachment-preview-title"
    >
      <div
        className="bg-ink/40 fixed inset-0 backdrop-blur-[1px] transition-opacity duration-150 motion-reduce:transition-none"
        onClick={onClose}
        aria-hidden="true"
      />

      <div className="border-hairline bg-card relative z-10 flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border shadow-xl transition-transform duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none">
        <header className="border-hairline bg-paper flex items-center justify-between gap-3 border-b px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="border-hairline bg-card text-ink-secondary flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border">
              {previewKind === "pdf" || previewKind === "text" ? (
                <FileText
                  className="h-4 w-4"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              ) : (
                <Paperclip
                  className="h-4 w-4"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              )}
            </div>
            <div className="min-w-0">
              <h2
                id="attachment-preview-title"
                className="text-ink truncate text-sm font-medium"
              >
                {attachment.filename}
              </h2>
              <p className="text-ink-muted truncate font-mono text-xs tabular-nums">
                {attachment.content_type} ·{" "}
                {formatFileSize(attachment.size_bytes)}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {!isInfected ? (
              <button
                type="button"
                onClick={handleDownload}
                disabled={downloading}
                className="bg-accent hover:bg-accent-hover focus-visible:ring-accent inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium text-white transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none disabled:opacity-60 motion-reduce:transition-none"
              >
                {downloading ? (
                  <Loader2
                    className="h-3.5 w-3.5 animate-spin"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                ) : (
                  <Download
                    className="h-3.5 w-3.5"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                )}
                <span>Download</span>
              </button>
            ) : null}

            <button
              type="button"
              onClick={onClose}
              aria-label="Close attachment preview"
              className="border-hairline bg-card text-ink-secondary hover:bg-raised hover:text-ink focus-visible:ring-accent inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-none motion-reduce:transition-none"
            >
              <X className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className="bg-paper/40 flex min-h-[320px] flex-1 items-center justify-center overflow-auto p-4 sm:p-6">
          {isInfected ? (
            <div className="border-negative/25 bg-negative/5 text-negative max-w-md rounded-xl border p-5 text-center">
              <ShieldAlert
                className="mx-auto h-8 w-8"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <p className="mt-3 text-sm font-medium">
                Attachment blocked by security scan
              </p>
              <p className="text-negative/85 mt-1 text-xs leading-relaxed">
                Mailox detected unsafe content in this file. Preview and
                download are disabled to protect your device.
              </p>
            </div>
          ) : loading ? (
            <div className="text-ink-secondary flex flex-col items-center gap-2.5">
              <Loader2
                className="text-accent h-6 w-6 animate-spin"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span className="text-xs font-medium">
                Loading secure attachment preview...
              </span>
            </div>
          ) : error ? (
            <div className="border-negative/25 bg-negative/5 text-negative max-w-md rounded-xl border p-5 text-center">
              <AlertTriangle
                className="mx-auto h-7 w-7"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <p className="mt-2.5 text-sm font-medium">{error}</p>
              <button
                type="button"
                onClick={handleDownload}
                className="border-hairline-strong bg-card text-ink hover:bg-raised mt-4 inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
              >
                <Download
                  className="h-3.5 w-3.5"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span>Download file instead</span>
              </button>
            </div>
          ) : previewKind === "image" && objectUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={objectUrl}
              alt={attachment.filename}
              className="border-hairline max-h-[72vh] max-w-full rounded-lg border object-contain shadow-xs"
            />
          ) : previewKind === "pdf" && objectUrl ? (
            <iframe
              src={objectUrl}
              title={attachment.filename}
              className="border-hairline bg-card h-[70vh] w-full rounded-lg border"
            />
          ) : previewKind === "text" && textContent !== null ? (
            <pre className="border-hairline bg-card text-ink max-h-[70vh] w-full overflow-auto rounded-lg border p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap">
              {textContent}
            </pre>
          ) : (
            <div className="border-hairline bg-card max-w-md rounded-xl border p-6 text-center">
              <Paperclip
                className="text-ink-muted mx-auto h-8 w-8"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <p className="text-ink mt-3 text-sm font-medium">
                No inline preview available
              </p>
              <p className="text-ink-muted mt-1 text-xs">
                Save {attachment.filename} to open it on your device.
              </p>
              <button
                type="button"
                onClick={handleDownload}
                disabled={downloading}
                className="bg-accent hover:bg-accent-hover mt-4 inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium text-white"
              >
                <Download
                  className="h-3.5 w-3.5"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span>Download file</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
