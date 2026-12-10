import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import LegalIndexPage from "@/app/legal/page";
import PrivacyPolicyPage from "@/app/privacy/page";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import TermsOfServicePage from "@/app/terms/page";
import { PublicFooter } from "@/components/PublicFooter";
import {
  LEGAL_CONTACT_EMAIL,
  PRIVACY_SECTIONS,
  SITE_URL,
  TERMS_SECTIONS,
} from "@/lib/legal/documents";

describe("Mailox legal pages and indexes", () => {
  it("renders Privacy Policy with Google OAuth scope disclosure, cookies, and section index", () => {
    render(<PrivacyPolicyPage />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Privacy Policy" })
    ).toBeInTheDocument();

    const indexNav = screen.getByRole("navigation", {
      name: "Privacy Policy section index",
    });
    for (const section of PRIVACY_SECTIONS) {
      const link = within(indexNav).getByRole("link", {
        name: new RegExp(section.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      });
      expect(link).toHaveAttribute("href", `#${section.id}`);
    }

    expect(screen.getAllByText(LEGAL_CONTACT_EMAIL).length).toBeGreaterThan(0);
    expect(screen.getByText("openid")).toBeInTheDocument();
    expect(screen.getByText("mailox_refresh")).toBeInTheDocument();
    expect(screen.getByText("mailox_oauth_state")).toBeInTheDocument();
    expect(
      screen.getByText(/Sign-In Identity Only — No Gmail Mailbox Access/i)
    ).toBeInTheDocument();
  });

  it("renders Terms of Service with section index and cross-links", () => {
    render(<TermsOfServicePage />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Terms of Service" })
    ).toBeInTheDocument();

    const indexNav = screen.getByRole("navigation", {
      name: "Terms of Service section index",
    });
    for (const section of TERMS_SECTIONS) {
      const link = within(indexNav).getByRole("link", {
        name: new RegExp(section.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      });
      expect(link).toHaveAttribute("href", `#${section.id}`);
    }

    expect(
      screen.getByRole("link", { name: /Read Privacy Policy/i })
    ).toHaveAttribute("href", "/privacy");
  });

  it("renders Legal Index with direct section anchor links for both documents", () => {
    render(<LegalIndexPage />);

    expect(
      screen.getByRole("heading", {
        level: 1,
        name: /Mailox Legal & Policy Index/i,
      })
    ).toBeInTheDocument();

    expect(
      screen.getByRole("link", { name: /Open Privacy Policy/i })
    ).toHaveAttribute("href", "/privacy");
    expect(
      screen.getByRole("link", { name: /Open Terms of Service/i })
    ).toHaveAttribute("href", "/terms");

    for (const section of PRIVACY_SECTIONS) {
      expect(screen.getByRole("link", { name: section.title })).toHaveAttribute(
        "href",
        `/privacy#${section.id}`
      );
    }
    for (const section of TERMS_SECTIONS) {
      expect(screen.getByRole("link", { name: section.title })).toHaveAttribute(
        "href",
        `/terms#${section.id}`
      );
    }
  });

  it("renders footer links to Privacy Policy, Terms of Service, and Legal Index", () => {
    const { rerender } = render(<PublicFooter />);
    expect(
      screen.getByRole("link", { name: "Privacy Policy" })
    ).toHaveAttribute("href", "/privacy");
    expect(
      screen.getByRole("link", { name: "Terms of Service" })
    ).toHaveAttribute("href", "/terms");
    expect(screen.getByRole("link", { name: "Legal Index" })).toHaveAttribute(
      "href",
      "/legal"
    );

    rerender(<PublicFooter compact />);
    expect(
      screen.getByRole("link", { name: "Privacy Policy" })
    ).toHaveAttribute("href", "/privacy");
    expect(
      screen.getByRole("link", { name: "Terms of Service" })
    ).toHaveAttribute("href", "/terms");
  });

  it("exposes sitemap and robots metadata routes for mailox.me verification", () => {
    const entries = sitemap();
    const urls = entries.map((entry) => entry.url);
    expect(urls).toContain(`${SITE_URL}/`);
    expect(urls).toContain(`${SITE_URL}/privacy`);
    expect(urls).toContain(`${SITE_URL}/terms`);
    expect(urls).toContain(`${SITE_URL}/legal`);

    const robotsConfig = robots();
    expect(robotsConfig.sitemap).toBe(`${SITE_URL}/sitemap.xml`);
    expect(robotsConfig.host).toBe(SITE_URL);
  });
});
