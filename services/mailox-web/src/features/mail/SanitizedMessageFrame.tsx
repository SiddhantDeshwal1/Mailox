"use client";

import { useEffect, useMemo, useState } from "react";
import { ImageOff, ShieldCheck } from "lucide-react";
import {
  apiFetch,
  fetchAttachmentBlob,
  fetchInlineCidBlob,
} from "@/lib/apiClient";
import type { MailAttachment } from "@/lib/mail/types";

export interface SanitizedMessageFrameProps {
  messageId: string;
  subject?: string;
  bodyHtml?: string | null;
  bodyText?: string | null;
  hasRemoteImages?: boolean;
  allowRemoteImages?: boolean;
  attachments?: MailAttachment[];
  onLoadRemoteImages?: () => void;
  className?: string;
}

const CID_PATTERN = /\bsrc\s*=\s*(?:"cid:([^"]+)"|'cid:([^']+)')/gi;
const API_ATTACHMENT_SRC_PATTERN =
  /\bsrc\s*=\s*(?:"(\/api\/v1\/mail\/attachments\/[^"]+)"|'(\/api\/v1\/mail\/attachments\/[^']+)')/gi;
const REMOTE_IMG_SRC_PATTERN =
  /(<img\b[^>]*?)\bsrc\s*=\s*(?:"(https?:\/\/[^"]+)"|'(https?:\/\/[^']+)')/gi;
const BLOCKED_SRC_ATTR_PATTERN =
  /\bdata-(?:remote|blocked|mailox)-src\s*=\s*(?:"(https?:\/\/[^"]+)"|'(https?:\/\/[^']+)')/gi;

function extractCidRefs(html: string): string[] {
  const cids = new Set<string>();
  let match: RegExpExecArray | null;
  const regex = new RegExp(CID_PATTERN.source, "gi");
  while ((match = regex.exec(html)) !== null) {
    const raw = (match[1] ?? match[2] ?? "").trim();
    if (raw) {
      cids.add(raw);
    }
  }
  return Array.from(cids);
}

function extractApiAttachmentRefs(html: string): string[] {
  const paths = new Set<string>();
  let match: RegExpExecArray | null;
  const regex = new RegExp(API_ATTACHMENT_SRC_PATTERN.source, "gi");
  while ((match = regex.exec(html)) !== null) {
    const raw = (match[1] ?? match[2] ?? "").trim();
    if (raw) {
      paths.add(raw);
    }
  }
  return Array.from(paths);
}

function normalizeCid(cid: string): string {
  return cid.replace(/^cid:/i, "").replace(/^<|>$/g, "").trim();
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function prepareEmailHtml(
  rawHtml: string,
  cidObjectUrls: Record<string, string>,
  allowRemoteImages: boolean
): string {
  let processed = rawHtml.replace(
    CID_PATTERN,
    (
      _full,
      doubleQuoted: string | undefined,
      singleQuoted: string | undefined
    ) => {
      const cid = normalizeCid(doubleQuoted ?? singleQuoted ?? "");
      const objectUrl = cidObjectUrls[cid];
      if (objectUrl) {
        return `src="${escapeHtmlAttr(objectUrl)}"`;
      }
      return 'src="" data-cid-pending="true"';
    }
  );

  processed = processed.replace(
    API_ATTACHMENT_SRC_PATTERN,
    (
      _full,
      doubleQuoted: string | undefined,
      singleQuoted: string | undefined
    ) => {
      const apiPath = (doubleQuoted ?? singleQuoted ?? "").trim();
      const objectUrl = cidObjectUrls[apiPath];
      if (objectUrl) {
        return `src="${escapeHtmlAttr(objectUrl)}"`;
      }
      return 'src="" data-inline-pending="true"';
    }
  );

  if (allowRemoteImages) {
    processed = processed.replace(
      BLOCKED_SRC_ATTR_PATTERN,
      (_full, dq: string | undefined, sq: string | undefined) => {
        const url = dq ?? sq ?? "";
        return url ? `src="${escapeHtmlAttr(url)}"` : "";
      }
    );
  } else {
    processed = processed.replace(
      REMOTE_IMG_SRC_PATTERN,
      (
        _full,
        prefix: string,
        dq: string | undefined,
        sq: string | undefined
      ) => {
        const url = dq ?? sq ?? "";
        return `${prefix}data-blocked-src="${escapeHtmlAttr(url)}"`;
      }
    );
  }

  const imgSrcPolicy = allowRemoteImages
    ? "blob: data: https: http:"
    : "blob: data:";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${imgSrcPolicy}; style-src 'unsafe-inline'; font-src data:;" />
<style>
  :root { color-scheme: light; }
  html, body {
    margin: 0;
    padding: 0;
    background-color: #fdfbf7;
    color: #1f1b16;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    font-size: 15px;
    line-height: 1.65;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  body {
    padding: 4px 2px 12px;
  }
  a {
    color: #0f766e;
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  img {
    max-width: 100%;
    height: auto;
  }
  blockquote {
    margin: 12px 0;
    padding-left: 12px;
    border-left: 2px solid rgba(31, 27, 22, 0.16);
    color: #5e554a;
  }
  pre, code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 13px;
  }
  pre {
    white-space: pre-wrap;
    background: #f7f4ee;
    padding: 10px 12px;
    border-radius: 8px;
  }
  table {
    max-width: 100%;
    border-collapse: collapse;
  }
</style>
</head>
<body>${processed}</body>
</html>`;
}

function estimateFrameHeight(html: string): number {
  const plain = html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const lines = Math.max(6, Math.ceil(plain.length / 72));
  const blockCount = (
    html.match(/<(p|div|tr|li|br|blockquote|h[1-6])\b/gi) ?? []
  ).length;
  const estimated = Math.round((lines + blockCount * 0.8) * 22) + 48;
  return Math.max(220, Math.min(680, estimated));
}

const EMPTY_ATTACHMENTS: MailAttachment[] = [];

export function SanitizedMessageFrame({
  messageId,
  subject,
  bodyHtml,
  bodyText,
  hasRemoteImages = false,
  allowRemoteImages: controlledAllowRemote,
  attachments = EMPTY_ATTACHMENTS,
  onLoadRemoteImages,
  className = "",
}: SanitizedMessageFrameProps) {
  const [localAllowRemote, setLocalAllowRemote] = useState(false);
  const [cidObjectUrls, setCidObjectUrls] = useState<Record<string, string>>(
    {}
  );

  const allowRemoteImages =
    controlledAllowRemote !== undefined
      ? controlledAllowRemote
      : localAllowRemote;

  const referencedCids = useMemo(
    () => (bodyHtml ? extractCidRefs(bodyHtml).map(normalizeCid) : []),
    [bodyHtml]
  );

  const referencedApiPaths = useMemo(
    () => (bodyHtml ? extractApiAttachmentRefs(bodyHtml) : []),
    [bodyHtml]
  );

  useEffect(() => {
    setLocalAllowRemote(false);
  }, [messageId]);

  useEffect(() => {
    if (
      !bodyHtml ||
      (referencedCids.length === 0 && referencedApiPaths.length === 0)
    ) {
      setCidObjectUrls({});
      return;
    }

    const controller = new AbortController();
    const createdUrls: string[] = [];

    const loadCids = async () => {
      const resolved: Record<string, string> = {};

      await Promise.all([
        ...referencedCids.map(async (cid) => {
          try {
            const matchingAttachment = attachments.find(
              (att) => att.content_id && normalizeCid(att.content_id) === cid
            );
            const blob = matchingAttachment
              ? (
                  await fetchAttachmentBlob(matchingAttachment.id, {
                    inline: true,
                    signal: controller.signal,
                  })
                ).blob
              : await fetchInlineCidBlob(messageId, cid, controller.signal);

            if (!controller.signal.aborted) {
              const url = URL.createObjectURL(blob);
              createdUrls.push(url);
              resolved[cid] = url;
            }
          } catch {
            // Gracefully leave broken/unauthorized inline image as empty placeholder
          }
        }),
        ...referencedApiPaths.map(async (apiPath) => {
          try {
            const response = await apiFetch(apiPath, {
              method: "GET",
              signal: controller.signal,
            });
            if (!response.ok) {
              return;
            }
            const blob = await response.blob();
            if (!controller.signal.aborted) {
              const url = URL.createObjectURL(blob);
              createdUrls.push(url);
              resolved[apiPath] = url;
            }
          } catch {
            // Gracefully leave broken/unauthorized inline image as empty placeholder
          }
        }),
      ]);

      if (!controller.signal.aborted) {
        setCidObjectUrls(resolved);
      } else {
        createdUrls.forEach((url) => URL.revokeObjectURL(url));
      }
    };

    void loadCids();

    return () => {
      controller.abort();
      createdUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [attachments, bodyHtml, messageId, referencedApiPaths, referencedCids]);

  const showBlockedBanner = Boolean(hasRemoteImages && !allowRemoteImages);

  const srcDoc = useMemo(() => {
    if (!bodyHtml) {
      return null;
    }
    return prepareEmailHtml(bodyHtml, cidObjectUrls, allowRemoteImages);
  }, [allowRemoteImages, bodyHtml, cidObjectUrls]);

  const frameHeight = useMemo(() => {
    if (!bodyHtml) {
      return 240;
    }
    return estimateFrameHeight(bodyHtml);
  }, [bodyHtml]);

  function handleLoadRemoteClick() {
    if (onLoadRemoteImages) {
      onLoadRemoteImages();
    } else {
      setLocalAllowRemote(true);
    }
  }

  return (
    <div className={`space-y-3 ${className}`}>
      {showBlockedBanner ? (
        <div
          role="region"
          aria-label="Privacy notice for remote images"
          className="border-hairline bg-paper flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-xs"
        >
          <div className="text-ink-secondary flex items-center gap-2">
            <ImageOff
              className="text-ink-muted h-4 w-4 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span>Remote images are blocked for your privacy</span>
          </div>
          <button
            type="button"
            onClick={handleLoadRemoteClick}
            className="border-hairline-strong bg-card text-ink hover:bg-raised focus-visible:ring-accent inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:outline-none motion-reduce:transition-none"
          >
            <ShieldCheck
              className="text-accent h-3.5 w-3.5"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span>Load remote images</span>
          </button>
        </div>
      ) : null}

      {srcDoc ? (
        <iframe
          sandbox=""
          title={subject ? `Email content: ${subject}` : "Sanitized email body"}
          srcDoc={srcDoc}
          style={{ height: `${frameHeight}px` }}
          className="bg-card w-full rounded-lg border-0"
        />
      ) : (
        <div className="text-ink max-w-2xl text-[15px] leading-[1.65] whitespace-pre-wrap">
          {bodyText?.trim() || "(No message body)"}
        </div>
      )}
    </div>
  );
}
