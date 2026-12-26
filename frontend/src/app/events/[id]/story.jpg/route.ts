import { serveEventPicture } from "@/features/events/lib/eventPictureResponse.server";
import { EVENT_STORY_LOOKS } from "@/features/events/lib/eventShareCard";

export const runtime = "nodejs";

/** The event as a story, which the share dialog hands to Instagram, in the look its address names. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const look = new URL(request.url).searchParams.get("look");
  return serveEventPicture(request, (await params).id, EVENT_STORY_LOOKS.find((known) => known === look) ?? "print");
}
