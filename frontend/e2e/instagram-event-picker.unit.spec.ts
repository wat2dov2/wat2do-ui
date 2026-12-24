import { expect, test } from "@playwright/test";

import {
  isBatchEditable,
  nextUndecided,
  pickableEvents,
  togglePick,
} from "../src/features/admin/lib/instagramCarousel";
import type { ApiInstagramPublishBatchResponse } from "../src/shared/generated";
import instagramPublishing from "../../backend/controlbox/instagram_publishing.json" with { type: "json" };

type Batch = ApiInstagramPublishBatchResponse;

const event = (id: number) => ({ id, title: `Event ${id}`, occurrences: [] });
const batch = (fields: object) => ({ items: [], other_events: [], ...fields }) as unknown as Batch;

test("the picker lists the draft's slides in order, then every other new event once", () => {
  const draft = batch({
    items: [
      { position: 2, event_id: 7, event: event(7) },
      { position: 1, event_id: 9, event: event(9) },
      { position: 3, event_id: 5, event: null },
    ],
    other_events: [event(3), event(9), event(4)],
  });
  expect(pickableEvents(draft).map(({ id }) => id)).toEqual([9, 7, 3, 4]);
});

test("a draft Claude left empty lists its school's new events and can be edited", () => {
  const empty = batch({ status: "empty", other_events: [event(3), event(4)] });
  expect(pickableEvents(empty).map(({ id }) => id)).toEqual([3, 4]);
  expect(isBatchEditable(empty)).toBe(true);
  for (const status of ["generating", "publishing", "published"] as const) {
    expect(isBatchEditable({ status })).toBe(false);
  }
});

test("a tap adds an event last, a second tap takes it off, and a full carousel takes no more", () => {
  expect(togglePick([1, 2], 3)).toEqual([1, 2, 3]);
  expect(togglePick([1, 2, 3], 2)).toEqual([1, 3]);
  const full = Array.from({ length: instagramPublishing.maximum_event_slides }, (_, index) => index + 1);
  expect(togglePick(full, 99)).toEqual(full);
  expect(togglePick(full, 1)).toHaveLength(full.length - 1);
});

test("Next goes to the same day's next school to decide, then round to the ones skipped", () => {
  const rows = [
    { id: "a", status: "ready_for_review", local_date: "2026-12-25" },
    { id: "b", status: "published", local_date: "2026-12-25" },
    { id: "c", status: "empty", local_date: "2026-12-25" },
    { id: "d", status: "ready_for_review", local_date: "2026-12-24" },
  ] as const;
  expect(nextUndecided([...rows], rows[0])?.id).toBe("c");
  expect(nextUndecided([...rows], rows[2])?.id).toBe("a");
  expect(nextUndecided([rows[0], rows[3]], rows[0])).toBeUndefined();
});
