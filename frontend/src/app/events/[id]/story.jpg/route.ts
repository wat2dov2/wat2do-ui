import { serveEventPicture } from "@/features/events/lib/eventPictureResponse.server";

export const runtime = "nodejs";

/** The event as a story, which the share dialog hands to Instagram. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return serveEventPicture(request, (await params).id, "story.jpg");
}
