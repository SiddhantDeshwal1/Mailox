import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConnectedAccountsModal } from "@/features/auth/ConnectedAccountsModal";
import { OAuthCallbackClient } from "@/features/auth/OAuthCallbackClient";
import { SignupFlow } from "@/features/auth/SignupFlow";
import { useAuthStore } from "@/stores/authStore";

const mockReplace = vi.fn();
const mockPush = vi.fn();
let mockSearchParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: mockReplace,
    push: mockPush,
  }),
  useSearchParams: () => mockSearchParams,
}));

describe("SignupFlow and ConnectedAccountsModal", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    useAuthStore.setState({
      accessToken: "valid-jwt",
      user: { id: "u-1", email: "user@mailox.me", role: "user" },
      workspace: { id: "w-1", name: "Workspace", org_id: "o-1" },
      status: "authenticated",
    });
    mockReplace.mockReset();
    mockPush.mockReset();
    mockSearchParams = new URLSearchParams();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("renders unavailable notice on SignupFlow when email_signup_enabled is false", () => {
    render(
      <SignupFlow
        initialCapabilities={{
          email_signup_enabled: false,
          google_oauth_enabled: false,
          github_oauth_enabled: false,
        }}
      />
    );

    expect(
      screen.getByText(/email registration is currently unavailable/i)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /back to sign in/i })
    ).toHaveAttribute("href", "/login");
  });

  it("completes OTP signup flow with 60s resend cooldown and stores session", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ resend_cooldown_seconds: 60 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: "signup-jwt-999",
            user: { id: "u-2", email: "new@mailox.me", role: "user" },
            workspace: { id: "w-2", name: "New Workspace" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );

    render(
      <SignupFlow
        initialCapabilities={{
          email_signup_enabled: true,
          google_oauth_enabled: false,
          github_oauth_enabled: false,
        }}
      />
    );

    fireEvent.change(screen.getByLabelText(/full name/i), {
      target: { value: "Jane Doe" },
    });
    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: "new@mailox.me" },
    });
    fireEvent.change(screen.getByLabelText(/^password$/i), {
      target: { value: "StrongPass123!" },
    });
    fireEvent.change(screen.getByLabelText(/confirm password/i), {
      target: { value: "StrongPass123!" },
    });
    fireEvent.click(screen.getByRole("button", { name: /create account/i }));

    await waitFor(() => {
      expect(screen.getByLabelText(/verification code/i)).toBeInTheDocument();
    });

    const startCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/api/v1/auth/signup/start")
    );
    expect(startCall).toBeDefined();
    expect(JSON.parse(String(startCall?.[1]?.body))).toEqual({
      email: "new@mailox.me",
      password: "StrongPass123!",
      name: "Jane Doe",
    });

    const resendBtn = screen.getByRole("button", {
      name: /resend code in 60s/i,
    });
    expect(resendBtn).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/verification code/i), {
      target: { value: "123456" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /verify & open inbox/i })
    );

    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith("/inbox");
    });
    expect(useAuthStore.getState().accessToken).toBe("signup-jwt-999");
  });

  it("omits name when optional Full name is blank and sends trimmed name when provided", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ resend_cooldown_seconds: 60 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ resend_cooldown_seconds: 60 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );

    const { unmount } = render(
      <SignupFlow
        initialCapabilities={{
          email_signup_enabled: true,
          google_oauth_enabled: false,
          github_oauth_enabled: false,
        }}
      />
    );

    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: "noname@mailox.me" },
    });
    fireEvent.change(screen.getByLabelText(/^password$/i), {
      target: { value: "StrongPass123!" },
    });
    fireEvent.change(screen.getByLabelText(/confirm password/i), {
      target: { value: "StrongPass123!" },
    });
    fireEvent.click(screen.getByRole("button", { name: /create account/i }));

    await waitFor(() => {
      expect(screen.getByLabelText(/verification code/i)).toBeInTheDocument();
    });

    const firstStartCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/api/v1/auth/signup/start")
    );
    expect(firstStartCall).toBeDefined();
    expect(JSON.parse(String(firstStartCall?.[1]?.body))).toEqual({
      email: "noname@mailox.me",
      password: "StrongPass123!",
    });

    unmount();
    fetchMock.mockClear();

    render(
      <SignupFlow
        initialCapabilities={{
          email_signup_enabled: true,
          google_oauth_enabled: false,
          github_oauth_enabled: false,
        }}
      />
    );

    fireEvent.change(screen.getByLabelText(/full name/i), {
      target: { value: "  Alex Rivera  " },
    });
    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: "alex@mailox.me" },
    });
    fireEvent.change(screen.getByLabelText(/^password$/i), {
      target: { value: "StrongPass123!" },
    });
    fireEvent.change(screen.getByLabelText(/confirm password/i), {
      target: { value: "StrongPass123!" },
    });
    fireEvent.click(screen.getByRole("button", { name: /create account/i }));

    await waitFor(() => {
      expect(screen.getByLabelText(/verification code/i)).toBeInTheDocument();
    });

    const secondStartCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/api/v1/auth/signup/start")
    );
    expect(secondStartCall).toBeDefined();
    expect(JSON.parse(String(secondStartCall?.[1]?.body))).toEqual({
      email: "alex@mailox.me",
      password: "StrongPass123!",
      name: "Alex Rivera",
    });
  });

  it("enforces LAST_SIGN_IN_METHOD guard and allows connecting/disconnecting when multiple methods exist", async () => {
    const onRedirect = vi.fn();

    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            has_password: false,
            identities: [
              {
                provider: "google",
                email: "user@gmail.com",
                connected: true,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            email_signup_enabled: true,
            google_oauth_enabled: true,
            github_oauth_enabled: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );

    render(
      <ConnectedAccountsModal
        isOpen={true}
        onClose={vi.fn()}
        onRedirect={onRedirect}
      />
    );

    await waitFor(() => {
      expect(screen.getByText("user@gmail.com")).toBeInTheDocument();
    });

    const disconnectGoogle = screen.getByRole("button", {
      name: /disconnect google/i,
    });
    expect(disconnectGoogle).toBeDisabled();
    expect(screen.getByText(/last sign-in method/i)).toBeInTheDocument();

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          authorization_url:
            "https://github.com/login/oauth/authorize?state=xyz",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /connect github/i }));
    });

    await waitFor(() => {
      expect(onRedirect).toHaveBeenCalledWith(
        "https://github.com/login/oauth/authorize?state=xyz"
      );
    });
  });

  it("OAuthCallbackClient renders Google OTP confirmation when exchange returns otp_required and redirects to next", async () => {
    useAuthStore.setState({
      accessToken: null,
      user: null,
      workspace: null,
      status: "unknown",
    });
    mockSearchParams = new URLSearchParams(
      "code=google-code-1&provider=google&next=%2Finbox%2Fthread-1"
    );

    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: "otp_required",
            challenge_token: "chal-oauth-1",
            email: "user@gmail.com",
            auth_method: "google",
            provider: "google",
            intent: "authenticate",
            resend_cooldown_seconds: 60,
            expires_in_seconds: 600,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: "oauth-otp-jwt",
            user: { id: "u-g", email: "user@gmail.com", role: "user" },
            workspace: { id: "w-g", name: "Google WS", org_id: "o-g" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );

    render(<OAuthCallbackClient />);

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: /confirm google sign-in/i })
      ).toBeInTheDocument();
    });

    const otpInput = screen.getByLabelText(/verification code/i);
    expect(otpInput).toHaveAttribute("id", "login-otp");
    expect(
      screen.getByRole("button", { name: /resend code in 60s/i })
    ).toBeDisabled();
    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(mockReplace).not.toHaveBeenCalled();

    fireEvent.change(otpInput, { target: { value: "654321" } });
    fireEvent.click(
      screen.getByRole("button", { name: /verify & open inbox/i })
    );

    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith("/inbox/thread-1");
    });

    const verifyCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/api/v1/auth/login/verify")
    );
    expect(verifyCall).toBeDefined();
    expect(JSON.parse(String(verifyCall?.[1]?.body))).toEqual({
      challenge_token: "chal-oauth-1",
      code: "654321",
    });
    expect(useAuthStore.getState()).toMatchObject({
      accessToken: "oauth-otp-jwt",
      status: "authenticated",
      user: { id: "u-g", email: "user@gmail.com" },
    });
  });

  it("OAuthCallbackClient supports resend cooldown and Back to sign in during Google OAuth OTP challenge", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      useAuthStore.setState({
        accessToken: null,
        user: null,
        workspace: null,
        status: "unknown",
      });
      mockSearchParams = new URLSearchParams(
        "code=google-code-2&provider=google"
      );

      fetchMock
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              status: "otp_required",
              challenge_token: "chal-oauth-2",
              email: "user@gmail.com",
              auth_method: "google",
              provider: "google",
              intent: "authenticate",
              resend_cooldown_seconds: 2,
              expires_in_seconds: 600,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ resend_cooldown_seconds: 50 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
        );

      render(<OAuthCallbackClient />);

      await waitFor(() => {
        expect(
          screen.getByRole("heading", { name: /confirm google sign-in/i })
        ).toBeInTheDocument();
      });

      expect(
        screen.getByRole("button", { name: /resend code in 2s/i })
      ).toBeDisabled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1100);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1100);
      });

      const resendBtn = screen.getByRole("button", { name: /^resend code$/i });
      expect(resendBtn).toBeEnabled();

      fireEvent.click(resendBtn);
      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /resend code in 50s/i })
        ).toBeDisabled();
      });

      const resendCall = fetchMock.mock.calls.find(([url]) =>
        String(url).includes("/api/v1/auth/login/resend")
      );
      expect(resendCall).toBeDefined();
      expect(JSON.parse(String(resendCall?.[1]?.body))).toEqual({
        challenge_token: "chal-oauth-2",
      });

      fireEvent.click(screen.getByRole("button", { name: /back to sign in/i }));
      expect(
        [...mockReplace.mock.calls, ...mockPush.mock.calls].flat()
      ).toContain("/login");
    } finally {
      vi.useRealTimers();
    }
  });
});
