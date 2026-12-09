import { NextRequest, NextResponse } from "next/server";
import { getSchoolBrowseSnapshot } from "@/features/events/api/eventFeed.server";
import { getPositionDirectorySnapshot } from "@/features/positions/api/positionDirectory.server";
import { getClubDirectorySnapshot } from "@/features/clubs/api/clubDirectory.server";
import { isListedSchool } from "@/shared/api/schools.server";

import controls from "../../../../../backend/controlbox/discovery_cache.json" with { type: "json" };

const readers = {
  events: getSchoolBrowseSnapshot,
  positions: getPositionDirectorySnapshot,
  clubs: getClubDirectorySnapshot,
};
/** Rendering crawlers may read the catalog (robots.ts allows it), but the JSON itself never belongs in search results. */
const NOT_INDEXED = { "X-Robots-Tag": "noindex" };

export async function GET(request: NextRequest) {
  const start = performance.now();
  const resource = request.nextUrl.searchParams.get("resource");
  const school = request.nextUrl.searchParams.get("school");
  if (!resource || !Object.hasOwn(readers, resource) || !school) {
    return NextResponse.json(
      { error: "Unknown discovery resource or school" },
      { status: 400, headers: { ...NOT_INDEXED, "Cache-Control": "no-store" } },
    );
  }
  try {
    if (!(await isListedSchool(school)))
      return NextResponse.json({ error: "Unknown school" }, { status: 400, headers: { ...NOT_INDEXED, "Cache-Control": "no-store" } });
    const snapshot = await readers[resource as keyof typeof readers](school);
    return NextResponse.json(snapshot, {
      headers: {
        ...NOT_INDEXED,
        "Cache-Control": `public, max-age=0, s-maxage=${controls.cdn_ttl_seconds}, stale-while-revalidate=${controls.cdn_stale_while_revalidate_seconds}`,
        "Server-Timing": `snapshot;dur=${(performance.now() - start).toFixed(1)}`,
        "X-Snapshot-Generated-At": String(snapshot.generated_at),
      },
    });
  } catch (error) {
    console.error("discovery_read_failed", { school, resource, error });
    return NextResponse.json(
      { error: "Discovery is temporarily unavailable" },
      { status: 503, headers: { ...NOT_INDEXED, "Cache-Control": "no-store" } },
    );
  }
}
