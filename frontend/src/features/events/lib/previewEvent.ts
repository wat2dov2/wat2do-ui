/**
 * The event a form is currently describing.
 *
 * Preview surfaces render the real event card, so they need an ``Event`` and
 * not a form. This is the one place that builds one from form state, which is
 * what lets a preview update on every keystroke while staying the same card
 * the feed shows.
 */

import type { Club, Event, EventFormData } from "@/shared/types";
import type { ApiEventCreate } from "@/shared/generated";
import { buildEventOccurrence } from "@/shared/api/eventPayload";

/** Stands in for the not-yet-saved event's id on the preview's occurrences. */
const PREVIEW_EVENT_ID = -1;

interface PreviewEventOptions {
  school: string;
  formData: EventFormData;
  /** Data URL or stored URL of the poster the form is showing. */
  imagePreview: string;
  /** The selected club, absent when none is selected. */
  club: Club | undefined;
  /** Shown while the title field is empty, so the card never renders blank. */
  fallbackTitle: string;
  /**
   * The saved event being edited, when there is one. Fields the form does not
   * own - school, host name on a scraped event - carry over from it instead of
   * disappearing mid-edit.
   */
  base?: Event | null;
}

export function buildPreviewEvent({
  school,
  formData,
  imagePreview,
  club,
  fallbackTitle,
  base,
}: PreviewEventOptions): Event {
  const id = base?.id ?? PREVIEW_EVENT_ID;
  const now = new Date().toISOString();

  return {
    ...base,
    school,
    id,
    title: formData.title || fallbackTitle,
    location: formData.location,
    map_location: formData.map_location || null,
    occurrences: formData.occurrences.flatMap((occurrence, index) => {
      try {
        return [{
          ...buildEventOccurrence(occurrence, formData.timeZone),
          id: occurrence.id ?? `preview-${index}`,
          event_id: id,
          created_at: now,
        }];
      } catch {
        return [];
      }
    }),
    price: formData.price,
    food: formData.food,
    registration: formData.registration,
    source_image_url: imagePreview || null,
    category: formData.category || null,
    club: club?.club_name || base?.club || null,
    club_id: club?.id ?? base?.club_id ?? null,
    // The card shows the club's verified check as the feed will.
    verified: club?.verified ?? base?.verified ?? false,
    cancelled: base?.cancelled ?? false,
    added_at: base?.added_at ?? now,
    announced_at: base ? base.announced_at : now,
  };
}

interface SubmittedPreviewEventOptions {
  school: string | null | undefined;
  /** The event as it was submitted, before anyone approved it. */
  eventData: ApiEventCreate;
  /** The submission's club, once loaded; its name stands in until then. */
  club: Club | undefined;
  clubName: string | null | undefined;
  /** When it was submitted, shown where a published event shows when it was added. */
  submittedAt: string;
}

/**
 * The event a submission would publish, so a reviewer sees it as its event
 * page will show it.
 */
export function buildSubmittedPreviewEvent({
  school,
  eventData,
  club,
  clubName,
  submittedAt,
}: SubmittedPreviewEventOptions): Event {
  const id = PREVIEW_EVENT_ID;
  return {
    school: school ?? club?.school ?? "",
    id,
    title: eventData.title,
    description: eventData.description ?? null,
    location: eventData.location,
    map_location: eventData.map_location ?? null,
    occurrences: eventData.occurrences.map((occurrence, index) => ({
      id: `preview-${index}`,
      event_id: id,
      created_at: submittedAt,
      dtstart_utc: occurrence.dtstart_utc,
      dtend_utc: occurrence.dtend_utc ?? null,
      duration: occurrence.duration ?? null,
      tz: occurrence.tz ?? null,
    })),
    price: eventData.price ?? null,
    food: eventData.food ?? null,
    registration: eventData.registration ?? false,
    source_image_url: eventData.source_image_url ?? null,
    source_url: eventData.source_url ?? null,
    ig_handle: eventData.ig_handle ?? null,
    category: eventData.category ?? null,
    club: club?.club_name ?? clubName ?? null,
    club_id: eventData.club_id,
    club_logo_url: club?.logo_url ?? null,
    verified: club?.verified ?? false,
    cancelled: eventData.cancelled ?? false,
    added_at: submittedAt,
    announced_at: submittedAt,
    // Only ingestion lists directory events, and only a featured event shows a drawn title.
    is_directory_event: false,
    source_gone: false,
    featured: false,
    title_svg: null,
  };
}
