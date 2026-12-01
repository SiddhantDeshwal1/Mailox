import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/auth/session";
import { getSessionSecretForMiddleware } from "@/lib/env/server";

/**
 * Edge middleware protecting authenticated app routes and redirecting signed-in users away from `/login`.
 */
export async function middleware(request: NextRequest): Promise<NextResponse> {
  const { pathname } = request.nextUrl;
  const isProtectedRoute =
    pathname === "/inbox" ||
    pathname.startsWith("/inbox/") ||
    pathname === "/settings" ||
    pathname.startsWith("/settings/");
  const isLoginRoute = pathname === "/login";

  const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;

  let secret: string | null = null;
  try {
    secret = getSessionSecretForMiddleware();
  } catch {
    // Fail closed when AUTH_SESSION_SECRET is missing or invalid.
    secret = null;
  }

  const session =
    secret && token ? await verifySessionToken(token, secret) : null;

  if (isProtectedRoute && !session) {
    const loginUrl = new URL(
      `/login?next=${encodeURIComponent(pathname)}`,
      request.url
    );
    return NextResponse.redirect(loginUrl);
  }

  if (isLoginRoute && session) {
    return NextResponse.redirect(new URL("/inbox", request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/inbox/:path*", "/settings/:path*", "/login"],
};
