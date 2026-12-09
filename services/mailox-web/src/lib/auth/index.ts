export * from "./types";

import type { AuthUser } from "./types";

/**
 * Resolves a human-readable display name for an authenticated user.
 */
export function getAuthUserDisplayName(user: AuthUser): string {
  const candidate =
    user.display_name || user.full_name || user.name || user.email;
  return candidate.trim();
}
