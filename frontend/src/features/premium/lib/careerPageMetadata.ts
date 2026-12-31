import type { Metadata } from "next";
import { CAREER_TIER_OPEN } from "@/features/premium/lib/tierSwitch";
import { buildNoIndexPageMetadata } from "@/shared/lib/seo";

/** What the tab of the student page says, on the server and in the browser alike. */
export const careerTabTitle = (name: string) => `${name} | Wat2Do`;

/**
 * Never in a search engine: the way in is a link we post, and `title` and
 * `description` are what the link shows where it is posted, `tab` what the
 * browser's tab says. While the tier is closed the page says nothing about it,
 * only that it stays out of search.
 */
export function careerPageMetadata({ tab, ...preview }: { tab: string; title: string; description: string }): Metadata {
  if (!CAREER_TIER_OPEN) return { robots: { index: false } };
  return { ...buildNoIndexPageMetadata(preview), title: { absolute: tab } };
}
