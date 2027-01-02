import { Suspense } from "react";
import type { Metadata } from "next";
import { BrandStructuredData } from "@/app/brand-structured-data";
import { getFeaturePreviews } from "@/features/contact/api/featurePreviews.server";
import { getSiteTotalsOrNone } from "@/features/contact/api/siteTotals.server";
import { FeatureCards } from "@/features/contact/components/FeatureCards";
import { AboutPage as AboutPageContent } from "@/features/contact/pages/AboutPage";
import { getRequestSchool, getSchoolDirectoryOrNone } from "@/shared/api/schools.server";
import { ROUTES } from "@/shared/constants/routes";
import {
  buildPublicPageMetadata,
  getBrandCanonicalUrl,
} from "@/shared/lib/seo";

export const metadata: Metadata = buildPublicPageMetadata({
  title: "About Wat2Do, Every Campus Club Event in One Place",
  description:
    "Wat2Do tracks club events, free food, parties and club roles at universities in Canada and the US. Tony and Erica, two University of Waterloo students, run it.",
  canonicalUrl: getBrandCanonicalUrl(ROUTES.ABOUT),
});

async function SchoolFeatureCards() {
  return <FeatureCards previews={await getFeaturePreviews(await getRequestSchool())} />;
}

export default async function AboutPage() {
  const [schools, totals] = await Promise.all([getSchoolDirectoryOrNone(), getSiteTotalsOrNone()]);
  return (
    <>
      <BrandStructuredData schools={schools} />
      <AboutPageContent
        totals={totals}
        // The cards read the school's whole feeds: the rest of the page never waits for them.
        features={<Suspense fallback={<FeatureCards isLoading />}><SchoolFeatureCards /></Suspense>}
      />
    </>
  );
}
