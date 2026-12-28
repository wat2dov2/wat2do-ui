import { headers } from "next/headers";
import { readDiscoverySnapshot } from "@/shared/services/discoveryCache.server";
import {
  getHostnameSchoolStatus,
  getSchoolFromRequestHost,
  isBrandHostname,
  resolveSchool,
  type HostnameSchoolStatus,
} from "@/shared/constants/schools";
import {
  fetchServerSnapshot,
  getServerApiBaseUrl,
} from "@/shared/services/serverApi";
import type { School, SchoolSummary } from "@/shared/api/schools.api";
import controls from "../../../../backend/controlbox/discovery_cache.json" with { type: "json" };
// The page gets only its school names; the rest is how the follow accounts work.
import followControls from "../../../../backend/controlbox/instagram_follow.json" with { type: "json" };

const SCHOOL_NAMES: Readonly<Record<string, readonly string[] | undefined>> = followControls.school_names;

/** Each school is served from its own subdomain, so the Host header scopes a request. */
export async function getRequestSchool(): Promise<string> {
  const requestHeaders = await headers();
  return getSchoolFromRequestHost(
    requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host"),
  );
}

/** The hostname the request came to, without its port. */
async function getRequestHostname(): Promise<string> {
  const requestHeaders = await headers();
  const host = requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host") ?? "";
  return host.split(":")[0];
}

/** Whether the request came to Wat2Do's own address (wat2do.io) rather than a school's site. */
export async function isBrandRequest(): Promise<boolean> {
  return isBrandHostname(await getRequestHostname());
}

/**
 * The request host's school and the subdomain it was read from, so the server and
 * the browser make the same unknown-school decision (the browser's own hostname is
 * not available while rendering on the server).
 */
export async function getRequestHostnameSchoolStatus(): Promise<HostnameSchoolStatus> {
  return getHostnameSchoolStatus(await getRequestHostname());
}

export async function buildSchoolSnapshot(
  school: string,
): Promise<School | null> {
  const slug = resolveSchool(school);
  const response = await fetchServerSnapshot(
    `${getServerApiBaseUrl()}/schools/${encodeURIComponent(slug)}`,
    {
      cache: "no-store",
    },
  );

  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`School request failed with status ${response.status}`);
  }
  return (await response.json()) as School;
}

/** Every live school, or an error once the API's limit may have cut the list off. */
export async function buildSchoolDirectorySnapshot(): Promise<SchoolSummary[]> {
  const params = new URLSearchParams({
    q: "",
    limit: String(controls.maximum_school_count),
  });
  const response = await fetchServerSnapshot(
    `${getServerApiBaseUrl()}/schools?${params.toString()}`,
    {
      cache: "no-store",
    },
  );

  if (!response.ok) {
    throw new Error(
      `School directory request failed with status ${response.status}`,
    );
  }
  const schools = (await response.json()) as SchoolSummary[];
  if (schools.length >= controls.maximum_school_count)
    throw new Error(
      "School directory may be truncated; raise maximum_school_count in backend/controlbox/discovery_cache.json",
    );
  return schools;
}

export async function getSchool(school: string): Promise<School | null> {
  const slug = resolveSchool(school);
  return readDiscoverySnapshot(slug, "branding", () =>
    buildSchoolSnapshot(slug),
  );
}

export async function getSchoolDirectory(): Promise<SchoolSummary[]> {
  return readDiscoverySnapshot(
    "_global",
    "schools",
    buildSchoolDirectorySnapshot,
  );
}

/** Whether `school` is a live school: one the directory lists, which leaves out hidden schools such as testu. */
export async function isListedSchool(school: string): Promise<boolean> {
  return (await getSchoolDirectory()).some((item) => item.slug === school);
}

/** The school directory, or none when it cannot be read, for a page that still renders without it. */
export async function getSchoolDirectoryOrNone(): Promise<SchoolSummary[]> {
  return getSchoolDirectory().catch((error: unknown) => {
    console.error("School directory fetch failed:", error);
    return [];
  });
}

/**
 * The directory a page hands the browser on `requestSchool`'s site. A school's
 * campus seasons (about 7 KB each, labelled in every language) only matter on
 * that school's own site, so every other school goes without them; shipping
 * all of them added about 140 KB to every page's HTML. Each school gains the
 * other names people search for it by. A name that is another school's address
 * (U of T's campuses list each other) stays with that school.
 */
export async function getSchoolDirectoryForPage(
  requestSchool: string,
): Promise<SchoolSummary[]> {
  const schools = await getSchoolDirectory();
  const slugs = new Set(schools.map((school) => school.slug));
  return schools.map((school) => {
    const otherNames = (SCHOOL_NAMES[school.slug] ?? []).filter((name) => !slugs.has(name));
    const summary = otherNames.length > 0 ? { ...school, other_names: otherNames } : { ...school };
    if (school.slug === requestSchool) return summary;
    delete summary.event_seasons;
    return summary;
  });
}
