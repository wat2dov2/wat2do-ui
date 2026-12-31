/** Every field the career labels know, in the order the chips show them: tech, consulting and medicine first (Tony, 2026-12-30). */
const CAREER_TOPICS = [
  "tech",
  "consulting",
  "medicine",
  "mcat",
  "networking",
  "resume_interview",
  "engineering",
  "hackathon",
  "finance",
  "quant",
  "law",
  "lsat",
  "general_career",
] as const;

export type CareerTopic = (typeof CAREER_TOPICS)[number];

/** The fields that have something in them today, with how much. */
export function topicsWithCounts(counts: Record<string, number>): { topic: CareerTopic; count: number }[] {
  return CAREER_TOPICS.map((topic) => ({ topic, count: counts[topic] ?? 0 })).filter(({ count }) => count > 0);
}
