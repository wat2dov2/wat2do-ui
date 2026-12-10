import type { Metadata } from "next";
import { PromotePage as PromotePageContent } from "@/features/posters/pages/PromotePage";
import { ROUTES } from "@/shared/constants/routes";
import {
  buildPublicPageMetadata,
  getBrandCanonicalUrl,
} from "@/shared/lib/seo";

export const metadata: Metadata = buildPublicPageMetadata({
  title: "Promote Wat2Do on Campus | Student Promoter Program",
  description:
    "Help more students discover campus events by promoting Wat2Do at your school. Learn how the student promoter program works and how to join.",
  canonicalUrl: getBrandCanonicalUrl(ROUTES.PROMOTE),
});

export default function PromotePage() {
  return <PromotePageContent />;
}
