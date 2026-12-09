import { create } from "zustand";
import type {
  AuthSession,
  AuthStatus,
  AuthUser,
  AuthWorkspace,
} from "@/lib/auth/types";

export interface AuthStoreState {
  accessToken: string | null;
  user: AuthUser | null;
  workspace: AuthWorkspace | null;
  status: AuthStatus;
  setSession: (session: AuthSession) => void;
  clearAuth: () => void;
  setUnauthenticated: () => void;
}

/**
 * Strictly in-memory authentication store.
 * Never persists tokens, user data, or workspace metadata to Web Storage or JS cookies.
 */
export const useAuthStore = create<AuthStoreState>((set) => ({
  accessToken: null,
  user: null,
  workspace: null,
  status: "unknown",
  setSession: ({ accessToken, user, workspace }) =>
    set({
      accessToken,
      user,
      workspace: workspace ?? null,
      status: "authenticated",
    }),
  clearAuth: () =>
    set({
      accessToken: null,
      user: null,
      workspace: null,
      status: "unauthenticated",
    }),
  setUnauthenticated: () =>
    set({
      accessToken: null,
      user: null,
      workspace: null,
      status: "unauthenticated",
    }),
}));
