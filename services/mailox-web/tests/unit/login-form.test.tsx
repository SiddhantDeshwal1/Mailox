import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
});
