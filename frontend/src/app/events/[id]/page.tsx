import { cache } from "react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, permanentRedirect } from "next/navigation";
import { getEventDetailSnapshot } from "@/features/events/api/eventFeed.server";
import {
  buildEventDescription,
  buildEventStructuredData,
  isEventIndexable,
} from "@/features/events/lib/eventSeo";
import { eventPagePath } from "@/features/events/lib/eventUrls";
import { EventDetailsPageContainer } from "@/features/events/pages/EventDetailsPageContainer";
import { getSchool } from "@/shared/api/schools.server";
import { parseRecordPageId } from "@/shared/constants/routes";
import {
  buildNoIndexPageMetadata,
  buildPublicPageMetadata,
  getSchoolCanonicalUrl,
  hostServesSchool,
  selectSeoImage,
} from "@/shared/lib/seo";
import type { Event } from "@/shared/types";
import { StructuredData } from "@/shared/ui/structured-data";

const loadDetailSnapshot = cache(getEventDetailSnapshot);

interface EventDetailsPageProps {
  params: Promise<{
    id: string;
  }>;
}

async function loadEvent(eventId: number): Promise<Event | null> {
  try {
    return await loadDetailSnapshot(eventId);
  } catch (error) {
    console.error("Event SEO detail fetch failed:", error);
    return null;
  }
}

export async function generateMetadata({
  params,
}: EventDetailsPageProps): Promise<Metadata> {
  const { id } = await params;
  const eventId = parseRecordPageId(id);
  const event = eventId ? await loadEvent(eventId) : null;

  if (!event) {
    return buildNoIndexPageMetadata({
      title: "Event Not Found | Wat2Do",
      description: "This Wat2Do event could not be found.",
    });
  }

  const school = event.school ?? "uwaterloo";
  const schoolRecord = await getSchool(school);
  const schoolName = schoolRecord?.name ?? school;
  const title = `${event.title} at ${schoolName} | Wat2Do`;
  const description = buildEventDescription(event, schoolName);

  return buildPublicPageMetadata({
    title,
    description,
    canonicalUrl: getSchoolCanonicalUrl(school, eventPagePath(event.id)),
    image: selectSeoImage(
      event.source_image_url,
      `${event.title} event poster`,
    ),
    index: isEventIndexable(event),
  });
}

export default async function EventDetailsPage({ params }: EventDetailsPageProps) {
  const { id } = await params;
  const eventId = parseRecordPageId(id);
  if (!eventId) notFound();

  const event = await loadDetailSnapshot(eventId);
  if (!event) notFound();

  const canonicalUrl = getSchoolCanonicalUrl(
    event.school ?? "uwaterloo",
    eventPagePath(event.id),
  );
  // proxy.ts already moved a document request to its school's site before the
  // first byte; this moves an in-app navigation, which skips that check.
  const requestHeaders = await headers();
  const requestHost =
    requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host");
  if (!hostServesSchool(requestHost, event.school ?? "uwaterloo")) {
    permanentRedirect(canonicalUrl);
  }

  const schoolRecord = await getSchool(event.school ?? "uwaterloo");
  const structuredData = schoolRecord
    ? buildEventStructuredData(event, schoolRecord)
    : null;

  return (
    <>
      {structuredData ? <StructuredData data={structuredData} /> : null}
      <EventDetailsPageContainer eventId={event.id} initialEvent={event} />
    </>
  );
}
