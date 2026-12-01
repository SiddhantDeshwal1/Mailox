import { cookies } from "next/headers";

import { DemoAuthAdapter } from "./demo-adapter";
import { SESSION_COOKIE_NAME } from "./session";
import type { AuthAdapter, AuthSession } from "./types";

export * from "./types";
export * from "./session";

/**
 * Returns the active {@link AuthAdapter} instance.
 * Centralized factory point for swapping in a `mailox-backend` adapter later.
 */
export function getAuthAdapter(): AuthAdapter {
  return new DemoAuthAdapter();
}

/**
 * Reads and verifies the current request's session cookie in Server Components and Route Handlers.
 */
export async function getCurrentSession(): Promise<AuthSession | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  return getAuthAdapter().getSession(token);
}
