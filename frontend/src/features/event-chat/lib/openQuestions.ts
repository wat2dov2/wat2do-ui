import type { Event } from "@/shared/types";
import { hasEventEnded } from "@/shared/utils/date";

export type OpenQuestion = "place" | "food" | "price" | "alone" | "howWasIt" | "nextOne";

const PLACE_TO_COME = /^\s*(?:tb[acd]\b|to be (?:announced|confirmed|determined)|room tb[acd]|location tb[acd]|shared after)/i;
/** As many as fit without becoming a list to read. */
const QUESTIONS = 3;

/**
 * What the event itself leaves open, to ask with one press: nobody has to think
 * of the first message. The last is always the one that is no fact of the event.
 */
export function openQuestions(event: Pick<Event, "location" | "food" | "price" | "occurrences">, nowMs: number): OpenQuestion[] {
  if (hasEventEnded(event, nowMs)) return ["howWasIt", "nextOne"];
  const open: OpenQuestion[] = [];
  if (!event.location?.trim() || PLACE_TO_COME.test(event.location)) open.push("place");
  if (!event.food?.length) open.push("food");
  if (event.price === null || event.price === undefined) open.push("price");
  return [...open.slice(0, QUESTIONS - 1), "alone"];
}
