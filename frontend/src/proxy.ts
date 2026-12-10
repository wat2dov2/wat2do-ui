import { NextResponse, type NextRequest } from "next/server";
import { getClubDetailSnapshot } from "@/features/clubs/api/clubDirectory.server";
import { getEventDetailSnapshot } from "@/features/events/api/eventFeed.server";
import { eventPagePath } from "@/features/events/lib/eventUrls";
import { getSchool } from "@/shared/api/schools.server";
import { clubPagePath, opensOnEveryHost, parseRecordPageId, ROUTES } from "@/shared/constants/routes";
import {
  getHostnameSchoolStatus,
  isBrandHostname,
  isSchoolSiteHostname,
  resolveSchool,
} from "@/shared/constants/schools";
import { getBrandCanonicalUrl, getSchoolCanonicalUrl, hostServesSchool } from "@/shared/lib/seo";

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

/** An event's or club's own page; /events/submit and /clubs/new are pages of their own. */
const RECORD_PAGE_PATH = /^\/(events|clubs)\/(\d+)$/;

/** The hostname a request came to, without its port. */
function requestHostname(request: NextRequest): string {
  return (request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "").split(":")[0];
}

/** The site's not-found page, with its 404. */
function notFoundPage(request: NextRequest): NextResponse {
  return NextResponse.rewrite(new URL("/_not-found", request.url));
}

/**
 * The school a school's site belongs to, as the host names it: live, hidden
 * (kept out of search, as the agent tests' testu is) or unknown (a made-up
 * subdomain). Null when the host names no school (wat2do.io itself, a dev or
 * preview host), when the page opens on every host, or when the school cannot
 * be read, so the page renders as it would without the check.
 */
async function hostSchoolState(
  hostname: string,
  pathname: string,
): Promise<"live" | "hidden" | "unknown" | null> {
  const { candidate } = getHostnameSchoolStatus(hostname);
  if (!candidate || opensOnEveryHost(pathname)) return null;
  try {
    const school = await getSchool(candidate);
    if (!school) return "unknown";
    return school.hidden ? "hidden" : "live";
  } catch (error) {
    console.error(`School check failed for ${hostname}:`, error);
    return null;
  }
}

/**
 * What one page of a known host answers. An event's or club's page answers
 * with its real status, which the page cannot do itself: its loading state
 * streams first, and a page that has started streaming has answered 200. A
 * record that does not exist, or has no public page, answers 404 with the
 * site's not-found page, and a record of another school moves to that
 * school's site for good (308). When the record cannot be read, the page
 * renders as it would without this check.
 *
 * The campus hub lives only on Wat2Do's own address, so a school's site moves
 * its /schools there for good (308); any other host (a dev server's
 * localhost) serves it in place.
 */
async function pageResponse(request: NextRequest, hostname: string): Promise<NextResponse> {
  const { pathname } = request.nextUrl;
  if (pathname === ROUTES.SCHOOLS) {
    return isSchoolSiteHostname(hostname) && !isBrandHostname(hostname)
      ? NextResponse.redirect(getBrandCanonicalUrl(ROUTES.SCHOOLS), 308)
      : NextResponse.next();
  }

  const record = RECORD_PAGE_PATH.exec(pathname);
  if (!record) return NextResponse.next();
  const [, kind, id] = record;
  const recordId = parseRecordPageId(id);
  let page: RecordPage | null;
  try {
    page = recordId === null ? null : await RECORD_PAGES[kind]!(recordId);
  } catch (error) {
    console.error(`Record page check failed for ${pathname}:`, error);
    return NextResponse.next();
  }

  if (!page) return notFoundPage(request);
  if (!hostServesSchool(hostname, page.school)) {
    return NextResponse.redirect(getSchoolCanonicalUrl(page.school, page.path), 308);
  }
  return NextResponse.next();
}

/**
 * Every page's status, decided before its first byte. A subdomain that names
 * no school answers 404 with the site's not-found page, so a made-up address
 * never stands as a page of its own. A hidden school's site still opens, for
 * the agent tests, but every page of it tells crawlers to leave it out of
 * search (`X-Robots-Tag: noindex`).
 *
 * The browser's own fetches (`Sec-Fetch-Dest: empty`: in-app navigations and
 * prefetches) skip the checks, so they never hold their loading state; the
 * page handles those itself.
 */
export async function proxy(request: NextRequest) {
  if (request.headers.get("sec-fetch-dest") === "empty") return NextResponse.next();
  const hostname = requestHostname(request);
  const school = await hostSchoolState(hostname, request.nextUrl.pathname);
  if (school === "unknown") return notFoundPage(request);

  const response = await pageResponse(request, hostname);
  if (school === "hidden") response.headers.set("X-Robots-Tag", "noindex");
  return response;
}

// Every page; never Next's own files, the API or files with an extension
// (robots.txt and the sitemaps answer for an unknown host themselves).
export const config = {
  matcher: ["/((?!_next/|api/)[^.]*)"],
};
