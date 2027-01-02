import type { components } from "@/shared/generated/api-types";

type SectionTotals = components["schemas"]["SectionTotals"];

export interface SectionSummary {
  section: string;
  seen: number;
  /** The share of the visits that saw it, 0 to 1. */
  share: number;
  /** How long the visits that saw it had it on screen, on average. */
  averageSeconds: number;
  /** The visits that got this far down and no further; for the last section, those that got to the end. */
  stopped: number;
}

/**
 * What a page's totals say, its sections top to bottom. A section added later
 * than the ones below it was reached by fewer visits than they were, so nobody
 * counts as stopping just above them.
 */
export function summarizeReading(sections: readonly SectionTotals[]): { visits: number; sections: SectionSummary[] } {
  const visits = Math.max(0, ...sections.map(section => section.reached));
  return {
    visits,
    sections: sections.map(({ section, reached, seen, seconds }, index) => ({
      section,
      seen,
      share: visits > 0 ? Math.min(seen / visits, 1) : 0,
      averageSeconds: seen > 0 ? Math.round(seconds / seen) : 0,
      stopped: Math.max(0, reached - (sections[index + 1]?.reached ?? 0)),
    })),
  };
}
