import { NextResponse } from "next/server";

import {
  SESSION_COOKIE_NAME,
  createSessionToken,
  getAuthAdapter,
  getSessionCookieOptions,
} from "@/lib/auth";
import { AuthConfigError, getServerAuthConfig } from "@/lib/env/server";

const EMAIL_FORMAT_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Authenticates a user with email and password and sets the signed session cookie.
 */
export async function POST(request: Request): Promise<NextResponse> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return NextResponse.json(
      { error: "Request body must be a JSON object." },
      { status: 400 }
    );
  }

  const { email, password } = body as Record<string, unknown>;
  if (typeof email !== "string" || typeof password !== "string") {
    return NextResponse.json(
      { error: "Email and password are required." },
      { status: 400 }
    );
  }

  const trimmedEmail = email.trim();
  if (!trimmedEmail || !EMAIL_FORMAT_REGEX.test(trimmedEmail)) {
    return NextResponse.json(
      { error: "Please enter a valid email address." },
      { status: 400 }
    );
  }

  if (password.length === 0) {
    return NextResponse.json(
      { error: "Password is required." },
      { status: 400 }
    );
  }

  const result = await getAuthAdapter().login({
    email: trimmedEmail,
    password,
  });

  if (!result.ok) {
    const status =
      result.code === "CONFIG_ERROR"
        ? 503
        : result.code === "INVALID_INPUT"
          ? 400
          : 401;
    return NextResponse.json({ error: result.error }, { status });
  }

  let config;
  try {
    config = getServerAuthConfig();
  } catch (error) {
    if (error instanceof AuthConfigError) {
      return NextResponse.json(
        { error: "Authentication service is not configured." },
        { status: 503 }
      );
    }
    throw error;
  }

  const token = await createSessionToken(
    result.user,
    config.sessionSecret,
    config.sessionTtlSeconds
  );

  const response = NextResponse.json(
    { user: result.user },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
  response.cookies.set(
    SESSION_COOKIE_NAME,
    token,
    getSessionCookieOptions(config.cookieSecure, config.sessionTtlSeconds)
  );
  return response;
}
