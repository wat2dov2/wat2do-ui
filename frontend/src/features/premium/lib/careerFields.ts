import type { ApiPremiumResponse } from "@/shared/generated";

type EventCounts = ApiPremiumResponse["counts"]["events"];

/** The jobs somebody can be after, by the topic their events have, in the order the answers stand. */
const CAREER_FIELD_TOPICS = ["tech", "consulting", "medicine", "law", "finance", "engineering"] as const;

type CareerFieldTopic = (typeof CAREER_FIELD_TOPICS)[number];

/** An answer to "What offer are you after?"; `all` is not sure yet. */
export type CareerField = CareerFieldTopic | "all";

/** Every answer there can be, in the order they stand. */
export const ALL_CAREER_FIELDS: readonly CareerField[] = [...CAREER_FIELD_TOPICS, "all"];

/** A field with fewer coming events is no answer: somebody who picks it would pay for next to nothing. */
const MINIMUM_EVENTS = 5;

/** The field a link names (`?for=law`), a list is narrowed to or this browser kept; null for anything else. */
export function readCareerField(value: unknown): CareerField | null {
  return ALL_CAREER_FIELDS.find((field) => field === value) ?? null;
}

/** The events the visitor can go to for certain. The rest of `total` does not say who may come. */
export function surelyOpen({ at_school, online, open }: EventCounts): number {
  return at_school + online + open;
}

/** The answers there are today: every field with enough coming up, some of it surely open to the visitor, then not sure yet. */
export function careerFields(counts: ApiPremiumResponse["counts"]): CareerField[] {
  return [
    ...CAREER_FIELD_TOPICS.filter((topic) => {
      const events = counts.events_by_topic[topic];
      return events !== undefined && events.total >= MINIMUM_EVENTS && surelyOpen(events) > 0;
    }),
    "all",
  ];
}

/** The topic a field's list is narrowed to; none for somebody who is not sure yet or has not answered. */
export function fieldTopic(field: CareerField | null): CareerFieldTopic | null {
  return field === "all" ? null : field;
}
