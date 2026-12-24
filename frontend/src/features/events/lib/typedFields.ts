import type { EventFormData } from "@/shared/types";
import { completeLink } from "@/shared/utils/url";

/** The form with its source link completed; the link it opened with is left as it is saved. */
export function withCompletedSourceLink(formData: EventFormData, saved?: EventFormData): EventFormData {
  if (!formData.source_url || formData.source_url === saved?.source_url) return formData;
  const link = completeLink(formData.source_url);
  return link && link.url !== formData.source_url ? { ...formData, source_url: link.url || null } : formData;
}

/** Whether the source link and the price were understood. An event with tickets has no price box. */
export function typedFieldsRead(formData: EventFormData, saved?: EventFormData): boolean {
  const linkRead =
    formData.source_url === (saved?.source_url ?? null) || completeLink(formData.source_url ?? "") !== null;
  return linkRead && (formData.tickets.enabled || !Number.isNaN(formData.price));
}
