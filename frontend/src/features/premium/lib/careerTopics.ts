/** Every topic the career labels know, in the order the chips show them: tech, consulting and medicine first (Tony, 2026-12-30). */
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

/** The topics that have something in them today, out of the server's counts, which leave out the others. */
export function careerTopics(counts: object): CareerTopic[] {
  return CAREER_TOPICS.filter((topic) => topic in counts);
}
