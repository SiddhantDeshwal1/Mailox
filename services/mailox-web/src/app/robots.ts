import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/legal/documents";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/", "/privacy", "/terms", "/legal", "/login", "/signup"],
        disallow: ["/api/", "/auth/", "/inbox", "/settings"],
      },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
