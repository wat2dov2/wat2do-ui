import { serveEventPicture } from "@/features/events/lib/eventPictureResponse.server";

export const runtime = "nodejs";

/** The event's link preview, which its page's metadata points to. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return serveEventPicture(request, (await params).id, "share.jpg");
}
