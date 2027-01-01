import type { MetadataRoute } from "next";
import aiCrawlers from "../../../backend/controlbox/ai_crawlers.json" with { type: "json" };
import { getRequestSchool, isBrandRequest, isListedSchool } from "@/shared/api/schools.server";

import { getBrandCanonicalUrl, getSchoolCanonicalUrl } from "@/shared/lib/seo";
import { SITEMAP_PATH } from "@/shared/lib/sitemaps";

export const dynamic = "force-dynamic";

/**
 * Crawl rules for the request's host. Pages that must stay out of search say
 * noindex themselves (login, onboarding and profile included), so they are not
 * disallowed here, where a crawler could never read that. A host with no live
 * school (made up, or hidden like testu) asks crawlers to stay out entirely;
 * when the directory cannot be read the host keeps its usual rules, since a
 * crawler may hold on to a robots.txt for a day. Wat2Do's own address
 * (wat2do.io) names the sitemap index of every school's site; a school's site
 * names its own sitemap. Crawlers that train AI are asked to stay out, and
 * CloudFront refuses one that comes anyway (infra/terraform/web/viewer_request.js).
 */
export default async function robots(): Promise<MetadataRoute.Robots> {
  const school = await getRequestSchool();
  const listed = await isListedSchool(school).catch((error: unknown) => {
    console.error("robots.txt could not read the school directory:", error);
    return true;
  });
  if (!listed) return { rules: { userAgent: "*", disallow: "/" } };

  return {
    rules: [{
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
    }, { userAgent: aiCrawlers.training, disallow: "/" }],
    sitemap: await isBrandRequest() ? getBrandCanonicalUrl(SITEMAP_PATH) : getSchoolCanonicalUrl(school, SITEMAP_PATH),
  };
}
