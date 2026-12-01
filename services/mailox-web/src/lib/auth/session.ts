import type { AuthSession, AuthUser } from "./types";

/**
 * Name of the HTTP-only cookie storing the signed Mailox session token.
 */
export const SESSION_COOKIE_NAME = "mailox_session";

const DEFAULT_SESSION_TTL_SECONDS = 60 * 60 * 24;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * Copies a Uint8Array into a standalone ArrayBuffer for strict Web Crypto BufferSource typing.
 */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Encodes raw bytes to an unpadded base64url string without Node-only Buffer APIs.
 */
export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

/**
 * Decodes an unpadded base64url string into bytes, returning `null` if malformed.
 */
export function base64UrlDecode(input: string): Uint8Array | null {
  if (!input || !/^[A-Za-z0-9_-]+$/.test(input)) {
    return null;
  }

  const base64 = input.replace(/-/g, "+").replace(/_/g, "/");
  const paddingLength = (4 - (base64.length % 4)) % 4;
  if (paddingLength === 3) {
    return null;
  }

  const padded = `${base64}${"=".repeat(paddingLength)}`;
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function importHmacKey(
  secret: string,
  usages: KeyUsage[]
): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    toArrayBuffer(textEncoder.encode(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    usages
  );
}

function isValidAuthUser(value: unknown): value is AuthUser {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    candidate.id.length > 0 &&
    typeof candidate.email === "string" &&
    candidate.email.length > 0 &&
    typeof candidate.name === "string" &&
    candidate.name.length > 0 &&
    (candidate.role === "demo" || candidate.role === "user")
  );
}

function isValidAuthSession(value: unknown): value is AuthSession {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    isValidAuthUser(candidate.user) &&
    typeof candidate.issuedAt === "number" &&
    Number.isFinite(candidate.issuedAt) &&
    typeof candidate.expiresAt === "number" &&
    Number.isFinite(candidate.expiresAt)
  );
}

/**
 * Creates an HMAC-SHA256 signed session token containing user and expiration metadata.
 */
export async function createSessionToken(
  user: AuthUser,
  secret: string,
  ttlSeconds: number = DEFAULT_SESSION_TTL_SECONDS
): Promise<string> {
  if (!secret) {
    throw new Error("Session secret must be non-empty.");
  }

  const issuedAt = Math.floor(Date.now() / 1000);
  const expiresAt = issuedAt + Math.floor(ttlSeconds);
  const payload: AuthSession = { user, issuedAt, expiresAt };

  const payloadEncoded = base64UrlEncode(
    textEncoder.encode(JSON.stringify(payload))
  );
  const key = await importHmacKey(secret, ["sign"]);
  const signatureBuffer = await crypto.subtle.sign(
    "HMAC",
    key,
    toArrayBuffer(textEncoder.encode(payloadEncoded))
  );
  const signatureEncoded = base64UrlEncode(new Uint8Array(signatureBuffer));

  return `${payloadEncoded}.${signatureEncoded}`;
}

/**
 * Verifies a signed session token's HMAC-SHA256 signature, structure, and expiration.
 * Returns `null` for any missing, malformed, tampered, or expired token.
 */
export async function verifySessionToken(
  token: string | undefined,
  secret: string
): Promise<AuthSession | null> {
  if (!token || !secret) {
    return null;
  }

  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return null;
  }

  const [payloadPart, signaturePart] = parts;
  const signatureBytes = base64UrlDecode(signaturePart);
  if (!signatureBytes) {
    return null;
  }

  try {
    const key = await importHmacKey(secret, ["verify"]);
    const isValidSignature = await crypto.subtle.verify(
      "HMAC",
      key,
      toArrayBuffer(signatureBytes),
      toArrayBuffer(textEncoder.encode(payloadPart))
    );
    if (!isValidSignature) {
      return null;
    }

    const payloadBytes = base64UrlDecode(payloadPart);
    if (!payloadBytes) {
      return null;
    }

    const parsed: unknown = JSON.parse(textDecoder.decode(payloadBytes));
    if (!isValidAuthSession(parsed)) {
      return null;
    }

    const nowSeconds = Math.floor(Date.now() / 1000);
    if (parsed.expiresAt <= nowSeconds) {
      return null;
    }

    return {
      user: {
        id: parsed.user.id,
        email: parsed.user.email,
        name: parsed.user.name,
        role: parsed.user.role,
      },
      issuedAt: parsed.issuedAt,
      expiresAt: parsed.expiresAt,
    };
  } catch {
    return null;
  }
}

/**
 * Returns standard cookie attributes for setting or clearing the session cookie.
 */
export function getSessionCookieOptions(
  cookieSecure: boolean,
  maxAgeSeconds: number
) {
  return {
    httpOnly: true,
    secure: cookieSecure,
    sameSite: "lax" as const,
    path: "/",
    maxAge: maxAgeSeconds,
  };
}
