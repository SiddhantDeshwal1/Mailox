import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LoginForm } from "@/features/auth/LoginForm";
import { useAuthStore } from "@/stores/authStore";

const mockReplace = vi.fn();
const mockRefresh = vi.fn();
const mockPush = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: mockReplace,
    refresh: mockRefresh,
    push: mockPush,
  }),
}));

describe("LoginForm", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    useAuthStore.setState({
      accessToken: null,
      user: null,
      workspace: null,
      status: "unknown",
    });
    mockReplace.mockReset();
    mockRefresh.mockReset();
    mockPush.mockReset();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shows client-side validation errors for empty inputs without calling login fetch", () => {
    render(
      <LoginForm
        initialCapabilities={{
          email_signup_enabled: false,
          google_oauth_enabled: false,
          github_oauth_enabled: false,
        }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    expect(
      screen.getByText(/please enter a valid email address/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/please enter your password/i)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails closed when capabilities are disabled and hides signup/OAuth controls", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("unavailable", { status: 500 })
    );

    render(<LoginForm />);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/auth/capabilities",
        expect.objectContaining({ method: "GET" })
      );
    });

    expect(
      screen.queryByRole("link", { name: /create an account/i })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /continue with google/i })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /continue with github/i })
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/new email registration is currently disabled/i)
    ).toBeInTheDocument();
  });

  it("renders signup link and OAuth buttons when enabled by capabilities", () => {
    const onOAuthNavigate = vi.fn();

    render(
      <LoginForm
        initialCapabilities={{
          email_signup_enabled: true,
          google_oauth_enabled: true,
          github_oauth_enabled: true,
        }}
        onOAuthNavigate={onOAuthNavigate}
      />
    );

    const signupLink = screen.getByRole("link", { name: /create an account/i });
    expect(signupLink).toHaveAttribute("href", "/signup");

    const googleBtn = screen.getByRole("button", {
      name: /continue with google/i,
    });
    const githubBtn = screen.getByRole("button", {
      name: /continue with github/i,
    });

    fireEvent.click(googleBtn);
    expect(onOAuthNavigate).toHaveBeenCalledWith(
      "/api/v1/auth/oauth/google/start"
    );

    fireEvent.click(githubBtn);
    expect(onOAuthNavigate).toHaveBeenCalledWith(
      "/api/v1/auth/oauth/github/start"
    );
  });

  it("shows server error alert when login returns 401 or 429 lockout", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: "Invalid email or password." }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      })
    );

    render(
      <LoginForm
        initialCapabilities={{
          email_signup_enabled: false,
          google_oauth_enabled: false,
          github_oauth_enabled: false,
        }}
      />
    );

    fireEvent.change(screen.getByLabelText(/email/i), {
      target: { value: "demo@mailox.me" },
    });
    fireEvent.change(screen.getByLabelText(/password/i), {
      target: { value: "wrong-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Invalid email or password.");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/login",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
      })
    );
    expect(mockReplace).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: "Too many failed attempts." }), {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          "Retry-After": "90",
        },
      })
    );

    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Too many failed attempts. Retry in 90s."
      );
    });
  });

  it("stores session in authStore and redirects to /inbox on 200 login", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          access_token: "jwt-abc",
          user: { id: "u-1", email: "demo@mailox.me", role: "owner" },
          workspace: { id: "w-1", name: "Primary", org_id: "o-1" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    render(
      <LoginForm
        initialCapabilities={{
          email_signup_enabled: false,
          google_oauth_enabled: false,
          github_oauth_enabled: false,
        }}
      />
    );

    fireEvent.change(screen.getByLabelText(/email/i), {
      target: { value: "demo@mailox.me" },
    });
    fireEvent.change(screen.getByLabelText(/password/i), {
      target: { value: "correct-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith("/inbox");
    });

    expect(useAuthStore.getState()).toMatchObject({
      accessToken: "jwt-abc",
      status: "authenticated",
      user: { id: "u-1", email: "demo@mailox.me" },
      workspace: { id: "w-1", name: "Primary" },
    });
  });

  it("switches between Sign in and Sign up tabs inline on /login", () => {
    render(
      <LoginForm
        initialCapabilities={{
          email_signup_enabled: true,
          google_oauth_enabled: true,
          github_oauth_enabled: false,
        }}
      />
    );

    const tablist = screen.getByRole("tablist");
    expect(tablist).toBeInTheDocument();

    const signInTab = screen.getByRole("tab", { name: /sign in/i });
    const signUpTab = screen.getByRole("tab", { name: /sign up/i });

    expect(signInTab).toHaveAttribute("aria-selected", "true");
    expect(signUpTab).toHaveAttribute("aria-selected", "false");
    expect(
      screen.queryByLabelText(/confirm password/i)
    ).not.toBeInTheDocument();

    fireEvent.click(signUpTab);

    expect(signUpTab).toHaveAttribute("aria-selected", "true");
    expect(signInTab).toHaveAttribute("aria-selected", "false");
    expect(screen.getByLabelText(/full name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/confirm password/i)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /create account/i })
    ).toBeInTheDocument();

    fireEvent.click(signInTab);

    expect(signInTab).toHaveAttribute("aria-selected", "true");
    expect(signUpTab).toHaveAttribute("aria-selected", "false");
    expect(
      screen.queryByLabelText(/confirm password/i)
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^sign in$/i })
    ).toBeInTheDocument();
  });

  it("renders OAuth alert guidance for email_collision and oauth_state_invalid", () => {
    const { rerender } = render(
      <LoginForm
        initialCapabilities={{
          email_signup_enabled: true,
          google_oauth_enabled: true,
          github_oauth_enabled: false,
        }}
        oauthError="email_collision"
      />
    );

    const collisionAlert = screen.getByRole("alert");
    expect(collisionAlert).toHaveTextContent(
      /already exists|existing.*account|different sign-in method/i
    );

    rerender(
      <LoginForm
        initialCapabilities={{
          email_signup_enabled: true,
          google_oauth_enabled: true,
          github_oauth_enabled: false,
        }}
        oauthError="oauth_state_invalid"
      />
    );

    const stateAlert = screen.getByRole("alert");
    expect(stateAlert).toHaveTextContent(/expired|invalid|try again/i);
  });

  it("triggers Google OAuth start endpoint when google_oauth_enabled is true", () => {
    const onOAuthNavigate = vi.fn();

    render(
      <LoginForm
        initialCapabilities={{
          email_signup_enabled: false,
          google_oauth_enabled: true,
          github_oauth_enabled: false,
        }}
        onOAuthNavigate={onOAuthNavigate}
      />
    );

    const googleButton = screen.getByRole("button", {
      name: /continue with google/i,
    });
    expect(googleButton).toBeEnabled();

    fireEvent.click(googleButton);
    expect(onOAuthNavigate).toHaveBeenCalledTimes(1);
    expect(onOAuthNavigate).toHaveBeenCalledWith(
      "/api/v1/auth/oauth/google/start"
    );
  });

  it("switches to OTP verification when login returns otp_required, verifies via /api/v1/auth/login/verify, and navigates to nextPath", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: "otp_required",
            challenge_token: "chal-login-1",
            email: "demo@mailox.me",
            auth_method: "password",
            provider: null,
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
            access_token: "otp-login-jwt",
            user: { id: "u-1", email: "demo@mailox.me", role: "owner" },
            workspace: { id: "w-1", name: "Primary", org_id: "o-1" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );

    render(
      <LoginForm
        nextPath="/settings"
        initialCapabilities={{
          email_signup_enabled: false,
          google_oauth_enabled: false,
          github_oauth_enabled: false,
        }}
      />
    );

    fireEvent.change(screen.getByLabelText(/email/i), {
      target: { value: "demo@mailox.me" },
    });
    fireEvent.change(screen.getByLabelText(/password/i), {
      target: { value: "correct-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    const otpInput = await screen.findByLabelText(/verification code/i);
    expect(otpInput).toHaveAttribute("id", "login-otp");
    expect(otpInput).toHaveAttribute("name", "code");
    expect(
      screen.getByRole("button", { name: /resend code in 60s/i })
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: /back to sign in/i })
    ).toBeInTheDocument();
    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(mockReplace).not.toHaveBeenCalled();

    fireEvent.change(otpInput, { target: { value: "123456" } });
    fireEvent.click(
      screen.getByRole("button", { name: /verify & open inbox/i })
    );

    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith("/settings");
    });

    const verifyCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/api/v1/auth/login/verify")
    );
    expect(verifyCall).toBeDefined();
    expect(JSON.parse(String(verifyCall?.[1]?.body))).toEqual({
      challenge_token: "chal-login-1",
      code: "123456",
    });
    expect(useAuthStore.getState()).toMatchObject({
      accessToken: "otp-login-jwt",
      status: "authenticated",
      user: { id: "u-1", email: "demo@mailox.me" },
    });
  });

  it("handles login OTP resend cooldown, invalid code alert, and Back to sign in", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fetchMock
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              status: "otp_required",
              challenge_token: "chal-login-2",
              email: "demo@mailox.me",
              auth_method: "password",
              provider: null,
              intent: "authenticate",
              resend_cooldown_seconds: 2,
              expires_in_seconds: 600,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ resend_cooldown_seconds: 45 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              detail: "Invalid or expired verification code.",
            }),
            { status: 400, headers: { "Content-Type": "application/json" } }
          )
        );

      render(
        <LoginForm
          initialCapabilities={{
            email_signup_enabled: false,
            google_oauth_enabled: false,
            github_oauth_enabled: false,
          }}
        />
      );

      fireEvent.change(screen.getByLabelText(/email/i), {
        target: { value: "demo@mailox.me" },
      });
      fireEvent.change(screen.getByLabelText(/password/i), {
        target: { value: "correct-password" },
      });
      fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

      await screen.findByLabelText(/verification code/i);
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
          screen.getByRole("button", { name: /resend code in 45s/i })
        ).toBeDisabled();
      });

      const resendCall = fetchMock.mock.calls.find(([url]) =>
        String(url).includes("/api/v1/auth/login/resend")
      );
      expect(resendCall).toBeDefined();
      expect(JSON.parse(String(resendCall?.[1]?.body))).toEqual({
        challenge_token: "chal-login-2",
      });

      fireEvent.change(screen.getByLabelText(/verification code/i), {
        target: { value: "000000" },
      });
      fireEvent.click(
        screen.getByRole("button", { name: /verify & open inbox/i })
      );

      await waitFor(() => {
        expect(screen.getByRole("alert")).toHaveTextContent(
          "Invalid or expired verification code."
        );
      });

      fireEvent.click(screen.getByRole("button", { name: /back to sign in/i }));

      expect(
        screen.queryByLabelText(/verification code/i)
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /^sign in$/i })
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
