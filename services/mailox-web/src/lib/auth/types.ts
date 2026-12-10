export type AuthStatus = "unknown" | "authenticated" | "unauthenticated";

export type OAuthProvider = "google" | "github";

export interface AuthUser {
  id: string;
  email: string;
  name?: string | null;
  full_name?: string | null;
  display_name?: string | null;
  role?: string;
  org_id?: string | null;
  organization_id?: string | null;
  email_verified?: boolean;
  avatar_url?: string | null;
}

export interface AuthWorkspace {
  id: string;
  name: string;
  slug?: string | null;
  org_id?: string | null;
  organization_id?: string | null;
  role?: string | null;
}

export interface AuthSession {
  accessToken: string;
  user: AuthUser;
  workspace: AuthWorkspace | null;
}

export interface AuthCapabilities {
  email_signup_enabled: boolean;
  google_oauth_enabled: boolean;
  github_oauth_enabled: boolean;
  login_otp_required?: boolean;
  gmail_connect_enabled?: boolean;
  ai_enabled?: boolean;
}

export interface LoginOtpChallenge {
  status: "otp_required";
  challengeToken: string;
  email: string;
  authMethod?: "password" | "google" | "github" | string;
  provider?: string | null;
  intent?: string | null;
  resendCooldownSeconds: number;
  expiresInSeconds: number;
}

export type LoginResult =
  { status: "authenticated"; session: AuthSession } | LoginOtpChallenge;

export interface AuthIdentity {
  provider: OAuthProvider | string;
  provider_user_id?: string;
  email?: string | null;
  connected: boolean;
  linked_at?: string | null;
}

export interface AuthIdentitiesResponse {
  has_password: boolean;
  identities: AuthIdentity[];
  sign_in_methods_count?: number;
}

export interface StartSignupInput {
  email: string;
  password: string;
  name?: string;
}
