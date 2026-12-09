import type { MetadataRoute } from "next";
import { getRequestSchool, isListedSchool } from "@/shared/api/schools.server";

import { getSchoolCanonicalUrl } from "@/shared/lib/seo";

export const dynamic = "force-dynamic";

/**
 * Crawl rules for the request's host. Pages that must stay out of search say
 * noindex themselves (login, onboarding and profile included), so they are not
 * disallowed here, where a crawler could never read that. A host with no live
 * school (made up, or hidden like testu) asks crawlers to stay out entirely;
 * when the directory cannot be read the host keeps its usual rules, since a
 * crawler may hold on to a robots.txt for a day.
 */
export default async function robots(): Promise<MetadataRoute.Robots> {
  const school = await getRequestSchool();
  const listed = await isListedSchool(school).catch((error: unknown) => {
    console.error("robots.txt could not read the school directory:", error);
    return true;
  });
  if (!listed) return { rules: { userAgent: "*", disallow: "/" } };

  return {
    rules: {
      userAgent: "*",
      // The browser reads each list's complete catalog from /api/discovery, so a rendering crawler may too.
      allow: ["/", "/api/discovery"],
      disallow: [
        "/admin/",
        "/api/",
        "/auth/",
        "/claim/",
        "/club-panel/",
        "/design-system",
        "/invite/",
      ],
    },
    sitemap: getSchoolCanonicalUrl(school, "/sitemap.xml"),
  };
}
