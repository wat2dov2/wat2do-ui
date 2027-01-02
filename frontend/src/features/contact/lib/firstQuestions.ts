import type { TFunction } from "i18next";

import type { Event } from "@/shared/types";
import { hasActiveEventOccurrence } from "@/shared/utils/date";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const MOST = 4;

/**
 * What to ask Minnie first at this school now. `events` is what the browser has
 * already read of the school's feed: food is only offered when some is there
 * within the week, as a first question should find something.
 */
export function firstQuestions(events: readonly Event[] | undefined, nowMs: number, t: TFunction): string[] {
  const soon = (events ?? []).filter((event) => !event.cancelled
    && hasActiveEventOccurrence(event, nowMs)
    && event.occurrences.some(({ dtstart_utc: start }) => Date.parse(start) < nowMs + WEEK_MS));
  return [
    soon.length > 0 || !events ? t("siteMessage.ask.thisWeek") : t("siteMessage.ask.comingUp"),
    soon.some((event) => event.free_food_on_campus) && t("siteMessage.ask.freeFood"),
    t("siteMessage.ask.map"),
    t("siteMessage.ask.roles"),
    t("siteMessage.ask.addEvent"),
  ].filter((question): question is string => Boolean(question)).slice(0, MOST);
}
