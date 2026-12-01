import { NextResponse } from "next/server";

import {
  SESSION_COOKIE_NAME,
  getAuthAdapter,
  getSessionCookieOptions,
} from "@/lib/auth";
import { resolveCookieSecure } from "@/lib/env/server";

/**
 * Logs out the current user and clears the signed session cookie.
 */
export async function POST(): Promise<NextResponse> {
  await getAuthAdapter().logout();

  const response = NextResponse.json(
    { ok: true },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
  response.cookies.set(
    SESSION_COOKIE_NAME,
    "",
    getSessionCookieOptions(resolveCookieSecure(), 0)
  );
  return response;
}
