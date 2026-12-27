import { getEventDetailSnapshot } from "@/features/events/api/eventFeed.server";
import { buildEventShareCard, type EventSharePicture } from "@/features/events/lib/eventShareCard";
import { drawEventPicture } from "@/features/events/lib/eventShareImage.server";
import { shareImageVersion } from "@/features/events/lib/shareImage";
import { getSchool } from "@/shared/api/schools.server";
import { controlBox } from "@/shared/config/controlBox";
import { parseRecordPageId } from "@/shared/constants/routes";
import { resolveSchool } from "@/shared/constants/schools";
import { BRAND_SHARE_IMAGE } from "@/shared/lib/seo";

const { eventImageCurrentMaxAgeSeconds, eventImageStaleMaxAgeSeconds } = controlBox.socialPreviews;

/**
 * One of event `id`'s pictures, for its page's `share.jpg` and `story.jpg`, whose
 * `look` says which story.
 *
 * Its URL names the version of the event it shows, so a copy never goes stale
 * and may be kept for good: one crawler waits for the drawing and the next get
 * the stored one, for as long as CloudFront holds it (its policy's maximum TTL
 * in infra/terraform/web/cloudfront.tf is shorter). An old version's URL, or a
 * picture drawn without something that could not be read just then, is kept
 * only briefly. When the event itself cannot be read there is still a picture,
 * Wat2Do's own.
 */
export async function serveEventPicture(request: Request, id: string, picture: EventSharePicture): Promise<Response> {
  try {
    const eventId = parseRecordPageId(id);
    const event = eventId ? await getEventDetailSnapshot(eventId) : null;
    if (!event) return new Response("Unknown event", { status: 404, headers: { "Cache-Control": "no-store" } });
    const slug = resolveSchool(event.school);
    const school = await getSchool(slug);
    if (!school) throw new Error(`School not found for an event's picture: ${slug}`);

    const card = buildEventShareCard(event, school);
    const { jpeg, complete } = await drawEventPicture(card, picture);
    const current = new URL(request.url).searchParams.get("v") === shareImageVersion(card);
    return new Response(jpeg, {
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": `public, max-age=${current && complete ? eventImageCurrentMaxAgeSeconds : eventImageStaleMaxAgeSeconds}`,
      },
    });
  } catch (error) {
    console.error(`Event ${id}'s ${picture} picture could not be drawn:`, error);
    return new Response(null, { status: 302, headers: { Location: BRAND_SHARE_IMAGE.url, "Cache-Control": "no-store" } });
  }
}
