import type { Metadata } from "next";
import { CAREER_TIER_OPEN } from "@/features/premium/lib/tierSwitch";
import { buildNoIndexPageMetadata } from "@/shared/lib/seo";

/**
 * Never in a search engine: the way in is a link we post, and this is what the
 * link shows where it is posted. While the tier is closed the page says nothing
 * about it, only that it stays out of search.
 */
export function careerPageMetadata(copy: { title: string; description: string }): Metadata {
  return CAREER_TIER_OPEN ? buildNoIndexPageMetadata(copy) : { robots: { index: false } };
}
