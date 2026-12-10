import { isBrandRequest } from "@/shared/api/schools.server";
import { ROUTES } from "@/shared/constants/routes";
import { getBrandCanonicalUrl } from "@/shared/lib/seo";
import { renderUrlset, sitemapResponse } from "@/shared/lib/sitemaps";

export const dynamic = "force-dynamic";

/** Wat2Do's own pages: each names its wat2do.io address as its canonical URL. */
const BRAND_PAGES = [
  ROUTES.SCHOOLS,
  ROUTES.ABOUT,
  ROUTES.PROMOTE,
  ROUTES.SUPPORT_LOCAL,
  ROUTES.DATA_POLICY,
  ROUTES.CLUB_PAYOUT_TERMS,
] as const;

/** The sitemap of Wat2Do's own pages, which only wat2do.io serves; a school's site has none. */
export async function GET(): Promise<Response> {
  if (!(await isBrandRequest())) return new Response("Not found", { status: 404 });
  return sitemapResponse(renderUrlset(BRAND_PAGES.map((page) => ({
    url: getBrandCanonicalUrl(page),
    changeFrequency: page === ROUTES.SCHOOLS ? "weekly" : "monthly",
  }))));
}
