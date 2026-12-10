import type { Metadata } from "next";

import { SchoolsPage } from "@/features/contact/pages/SchoolsPage";
import { ROUTES } from "@/shared/constants/routes";
import { buildPublicPageMetadata, getBrandCanonicalUrl } from "@/shared/lib/seo";

// A school's site sends this page to wat2do.io (src/proxy.ts), so it renders only there.
export const metadata: Metadata = buildPublicPageMetadata({
  title: "Campus Club Events in Canada and the US | Wat2Do",
  description:
    "Club events, free food, parties and open club roles at universities across Canada and the US. Pick a campus to see what is on there this week.",
  canonicalUrl: getBrandCanonicalUrl(ROUTES.SCHOOLS),
});

export default function SchoolsRoute() {
  return <SchoolsPage />;
}
