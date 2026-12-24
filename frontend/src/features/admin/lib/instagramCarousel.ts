/**
 * Carousel state derived from a publish batch.
 *
 * The editor works in event ids: a slide is an event, its order is its position
 * in the carousel, and the cover is compiled from whatever events are currently
 * on it. These helpers are the one place that reads a batch's stored items.
 */

import type { ApiInstagramPublishBatchResponse } from "@/shared/generated";
import type { Event } from "@/shared/types";
import instagramPublishing from "../../../../../backend/controlbox/instagram_publishing.json" with { type: "json" };

type Batch = ApiInstagramPublishBatchResponse;
type Occurrence = Event["occurrences"][number];

const HOUR_MS = 3_600_000;

/**
 * The occurrence a carousel posted at `now` promotes, the one its slides and
 * caption print (the backend's `promoted_occurrence`): the first starting in
 * the lead window draft candidates are chosen by, else the next to start,
 * else one still under way; never one that has ended.
 */
export function promotedOccurrence(event: Event, now = new Date()): Occurrence | undefined {
  const at = now.getTime();
  const from = at + instagramPublishing.minimum_lead_hours * HOUR_MS;
  const to = at + instagramPublishing.maximum_lead_days * 24 * HOUR_MS;
  const start = (occurrence: Occurrence) => Date.parse(occurrence.dtstart_utc);
  const occurrences = [...event.occurrences].sort((left, right) => start(left) - start(right));
  return occurrences.find(occurrence => start(occurrence) >= from && start(occurrence) <= to)
    ?? occurrences.find(occurrence => start(occurrence) >= at)
    ?? occurrences.find(occurrence => Date.parse(occurrence.dtend_utc ?? occurrence.dtstart_utc) >= at);
}

/** Carousel order, as Instagram will show it after the cover. */
function carouselItems(batch: Batch): Batch["items"] {
  return [...batch.items].sort(
    (left, right) => Number(left.position) - Number(right.position),
  );
}

export function carouselEventIds(batch: Batch): number[] {
  return carouselItems(batch).flatMap((item) => item.event_id == null ? [] : [item.event_id]);
}

/** Slide events by event id, as the backend hydrated them onto the batch. */
export function carouselSlideEvents(batch: Batch): Record<number, Event> {
  return Object.fromEntries(
    carouselItems(batch).flatMap((item) => item.event_id == null || !item.event
      ? [] : [[item.event_id, item.event]]),
  );
}

/** A draft an admin may still change; an empty one becomes ready once events are picked for it. */
export function isBatchEditable(batch: Pick<Batch, "status">): boolean {
  return batch.status === "ready_for_review" || batch.status === "failed" || batch.status === "empty";
}

/**
 * Every event the carousel can hold: the draft's own slides first, then the
 * school's other new events, soonest first.
 */
export function pickableEvents(batch: Batch): Event[] {
  const slides = carouselSlideEvents(batch);
  const picked = carouselEventIds(batch).flatMap((id) => slides[id] ? [slides[id]] : []);
  return [...picked, ...(batch.other_events ?? []).filter((event) => !(event.id in slides))];
}

/** `eventIds` with `eventId` taken off, or added last while there is room for it. */
export function togglePick(eventIds: number[], eventId: number): number[] {
  if (eventIds.includes(eventId)) return eventIds.filter((id) => id !== eventId);
  return eventIds.length < instagramPublishing.maximum_event_slides ? [...eventIds, eventId] : eventIds;
}

/** The next draft of the same day still to be decided, in the list's order; back to its start after the last. */
export function nextUndecided<Row extends Pick<Batch, "id" | "status" | "local_date">>(
  rows: Row[],
  current: Pick<Batch, "id" | "local_date">,
): Row | undefined {
  const at = rows.findIndex((row) => row.id === current.id);
  return [...rows.slice(at + 1), ...rows.slice(0, Math.max(at, 0))].find(
    (row) => row.local_date === current.local_date && isBatchEditable(row),
  );
}

/**
 * The images a published run posted, indexed by slide: 0 is the cover, then the
 * event slides in carousel order, then the outro and the positions slide when
 * the run posted them.
 *
 * Empty until the run publishes, which is what makes the editor fall back to
 * rendering the templates from live event data.
 */
export function publishedCarouselAssets(batch: Batch): (string | null)[] {
  if (!batch.published_cover_url) return [];
  return [
    batch.published_cover_url,
    ...carouselItems(batch).map((item) => item.published_asset_url ?? null),
    ...(batch.published_outro_url ? [batch.published_outro_url] : []),
    ...(batch.published_positions_url ? [batch.published_positions_url] : []),
  ];
}
