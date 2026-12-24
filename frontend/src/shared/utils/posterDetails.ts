import type { ApiPositionImageResponse } from "@/shared/generated";
import type { EventFormData } from "@/shared/types";
import { formatPosterDay } from "@/shared/utils/date";

/** One detail the form takes from a poster, as the reader's answer has it. */
export interface PosterDetail {
  field: "title" | "date" | "place" | "deadline";
  /** Null when the poster does not say. */
  value: string | null;
  /** The answer cannot tell whether the poster said it. */
  unsure?: boolean;
}

const HOUR_MS = 60 * 60 * 1000;
// How far a visitor's clock may be off the server's.
const CLOCK_SLACK_MS = 5 * 60 * 1000;

const written = (text: string | null | undefined): string | null => text?.trim() || null;

/**
 * Whether the start may be the server's own stand-in: for a poster with no
 * date it answers one start, the next whole hour in UTC, and no end
 * (`default_local_datetime` in rust/src/api/routes/ai/extractor.rs).
 */
function mayBeStandIn(occurrences: EventFormData["occurrences"], askedAt: number, answeredAt: number): boolean {
  if (occurrences.length !== 1 || occurrences[0].dtend_local) return false;
  return [askedAt - CLOCK_SLACK_MS, answeredAt + CLOCK_SLACK_MS].some((at) => {
    const nextHour = new Date((Math.floor(at / HOUR_MS) + 1) * HOUR_MS);
    return nextHour.toISOString().slice(0, 16) === occurrences[0].dtstart_local;
  });
}

/** What an event's poster said: "Fri, Jan 29", or "Fri, Jan 29 (+2)" with two more days after it. */
export function eventPosterDetails(
  answer: Pick<EventFormData, "title" | "location" | "occurrences">,
  read: { askedAt: number; answeredAt: number },
  locale: string,
): PosterDetail[] {
  const occurrences = answer.occurrences ?? [];
  const days = [...new Set(occurrences.map(({ dtstart_local }) => dtstart_local.slice(0, 10)).filter(Boolean))];
  const first = days.length ? formatPosterDay(days[0], locale) : null;
  return [
    { field: "title", value: written(answer.title) },
    {
      field: "date",
      value: first && days.length > 1 ? `${first} (+${days.length - 1})` : first,
      unsure: mayBeStandIn(occurrences, read.askedAt, read.answeredAt),
    },
    { field: "place", value: written(answer.location) },
  ];
}

/** What a position's poster said. */
export function positionPosterDetails(
  answer: Pick<ApiPositionImageResponse, "title" | "location" | "deadline_date">,
  locale: string,
): PosterDetail[] {
  return [
    { field: "title", value: written(answer.title) },
    { field: "deadline", value: answer.deadline_date ? formatPosterDay(answer.deadline_date, locale) : null },
    { field: "place", value: written(answer.location) },
  ];
}
