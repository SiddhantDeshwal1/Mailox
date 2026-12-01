import {
  AuthConfigError,
  getServerAuthConfig,
  getSessionSecretForMiddleware,
} from "@/lib/env/server";

import { verifySessionToken } from "./session";
import type {
  AuthAdapter,
  AuthResult,
  AuthSession,
  LoginCredentials,
} from "./types";

const textEncoder = new TextEncoder();

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Compares two UTF-8 strings in constant time by hashing both with SHA-256
 * and accumulating byte differences across all 32 bytes so string length is not leaked.
 */
export async function timingSafeEqualStrings(
  a: string,
  b: string
): Promise<boolean> {
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", toArrayBuffer(textEncoder.encode(a))),
    crypto.subtle.digest("SHA-256", toArrayBuffer(textEncoder.encode(b))),
  ]);

  const bytesA = new Uint8Array(hashA);
  const bytesB = new Uint8Array(hashB);

  let diff = bytesA.length ^ bytesB.length;
  for (let i = 0; i < bytesA.length; i += 1) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

/**
 * Environment-backed demo authentication adapter used until the Mailox backend auth service is wired.
 */
export class DemoAuthAdapter implements AuthAdapter {
  async login(credentials: LoginCredentials): Promise<AuthResult> {
    const trimmedEmail = credentials.email.trim();
    if (!trimmedEmail || !credentials.password) {
      return {
        ok: false,
        error: "Email and password are required.",
        code: "INVALID_INPUT",
      };
    }

    let config;
    try {
      config = getServerAuthConfig();
    } catch (error) {
      if (error instanceof AuthConfigError) {
        return {
          ok: false,
          error: "Authentication service is not configured.",
          code: "CONFIG_ERROR",
        };
      }
      throw error;
    }

    const [emailMatches, passwordMatches] = await Promise.all([
      timingSafeEqualStrings(
        trimmedEmail.toLowerCase(),
        config.demoEmail.trim().toLowerCase()
      ),
      timingSafeEqualStrings(credentials.password, config.demoPassword),
    ]);

    if (!emailMatches || !passwordMatches) {
      return {
        ok: false,
        error: "Invalid email or password.",
        code: "INVALID_CREDENTIALS",
      };
    }

    return {
      ok: true,
      user: {
        id: "demo-user",
        email: config.demoEmail,
        name: "Mailox Demo",
        role: "demo",
      },
    };
  }

  async getSession(token: string | undefined): Promise<AuthSession | null> {
    if (!token) {
      return null;
    }

    try {
      const secret = getSessionSecretForMiddleware();
      return await verifySessionToken(token, secret);
    } catch {
      return null;
    }
  }

  async logout(): Promise<void> {
    // Stateless signed cookie sessions require no server-side revocation in demo mode.
  }
}
