import { NextResponse, type NextRequest } from "next/server";
import { getClubDetailSnapshot } from "@/features/clubs/api/clubDirectory.server";
import { getEventDetailSnapshot } from "@/features/events/api/eventFeed.server";
import { eventPagePath } from "@/features/events/lib/eventUrls";
import { clubPagePath, parseRecordPageId } from "@/shared/constants/routes";
import { resolveSchool } from "@/shared/constants/schools";
import { getSchoolCanonicalUrl, hostServesSchool } from "@/shared/lib/seo";

/** Where a record's page lives: its school's site, at this path. */
interface RecordPage {
  school: string;
  path: string;
}

const RECORD_PAGES: Record<string, (id: number) => Promise<RecordPage | null>> = {
  events: async (id) => {
    const event = await getEventDetailSnapshot(id);
    return event && { school: resolveSchool(event.school), path: eventPagePath(event.id) };
  },
  clubs: async (id) => {
    const club = await getClubDetailSnapshot(id);
    return club && { school: club.school, path: clubPagePath(club.id) };
  },
};

/**
 * An event's or club's page answers a document request with its real status,
 * which the page cannot do itself: its loading state streams first, and a page
 * that has started streaming has answered 200. A record that does not exist, or
 * has no public page, answers 404 with the site's not-found page, and a record
 * of another school moves to that school's site for good (308).
 *
 * The browser's own fetches (`Sec-Fetch-Dest: empty`: in-app navigations and
 * prefetches) skip the check, so it never holds their loading state; the page
 * handles those itself. When the record cannot be read, the page renders as
 * it would without this check.
 */
export async function proxy(request: NextRequest) {
  if (request.headers.get("sec-fetch-dest") === "empty") return NextResponse.next();

  const [, kind = "", id = ""] = request.nextUrl.pathname.split("/");
  const recordId = parseRecordPageId(id);
  let page: RecordPage | null;
  try {
    page = recordId === null ? null : await RECORD_PAGES[kind]!(recordId);
  } catch (error) {
    console.error(`Record page check failed for ${request.nextUrl.pathname}:`, error);
    return NextResponse.next();
  }

  if (!page) return NextResponse.rewrite(new URL("/_not-found", request.url));
  const requestHost = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!hostServesSchool(requestHost, page.school)) {
    return NextResponse.redirect(getSchoolCanonicalUrl(page.school, page.path), 308);
  }
  return NextResponse.next();
}

// Numeric ids only: /events/submit and /clubs/new are pages of their own.
export const config = {
  matcher: ["/events/:id(\\d+)", "/clubs/:id(\\d+)"],
};
