import { NextRequest, NextResponse } from "next/server";
import sharp from "sharp";
import {
  CoverSlideTemplate,
  EventSlideTemplate,
  OutroSlideTemplate,
} from "@/features/admin/components/instagram/slides/SlideTemplates";
import {
  SLIDE_AUTHOR_TEXT,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  SLIDE_POSTER_REGIONS,
  buildCoverSlideModel,
  buildEventSlideModel,
  buildOutroSlideModel,
  buildPositionsSlideModel,
  eventSlideAuthorWidth,
  fitEventSlidePoster,
  selectOutroEvents,
  type SlideEvent,
} from "@/features/admin/lib/instagramSlides";
import { getSchool } from "@/shared/api/schools.server";
import type { ApiInstagramPositionPostResponse } from "@/shared/generated";
import { getSchoolColors } from "@/shared/lib/schoolBranding";
import { fitImageText } from "@/shared/services/imageFonts.server";
import { fetchMediaImage, inlineArtworkImage, renderImageJpeg } from "@/shared/services/imageRenderer.server";
import instagramPublishing from "../../../../../backend/controlbox/instagram_publishing.json" with { type: "json" };

export const runtime = "nodejs";

interface EventSlideRequest {
  kind: "event";
  event: SlideEvent;
  school?: string | null;
}

interface CoverSlideRequest {
  batch_kind?: Parameters<typeof buildCoverSlideModel>[0]["batchKind"];
  kind: "cover";
  events: SlideEvent[];
  school?: string | null;
  /** The batch's `local_date`, as `YYYY-MM-DD`. */
  local_date?: string | null;
  /** Events added to the school in the batch's scrape window. */
  new_event_count?: number | null;
  body?: string | null;
}

interface OutroSlideRequest {
  batch_kind?: Parameters<typeof buildOutroSlideModel>[0]["batchKind"];
  kind: "outro";
  /** The scrape window's other upcoming events, soonest first; may be empty. */
  events: SlideEvent[];
  school: string;
}

interface PositionsSlideRequest {
  kind: "positions";
  /** The scrape window's recruiting posts, soonest deadline first; never empty. */
  posts: ApiInstagramPositionPostResponse[];
  school: string;
}

type SlideRequest = EventSlideRequest | CoverSlideRequest | OutroSlideRequest | PositionsSlideRequest;

function getBearerSecret(request: NextRequest): string | null {
  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) return null;
  return authorization.slice("Bearer ".length).trim();
}

/** Slide artwork as a data URI, at the size its template draws it. */
async function inlineImage(sourceUrl: string | null | undefined, kind: keyof typeof SLIDE_POSTER_REGIONS): Promise<string> {
  if (!sourceUrl) return "";
  return inlineArtworkImage(await fetchMediaImage(sourceUrl), {
    ...SLIDE_POSTER_REGIONS[kind],
    fit: kind === "event" ? "inside" : "cover",
  });
}

/** A grid's poster images. An unavailable poster leaves only its own card's poster well blank. */
function inlineCardPosters(cards: { source_image_url?: string | null }[]): Promise<string[]> {
  return Promise.all(selectOutroEvents(cards).map(card => inlineImage(card.source_image_url, "outro").catch(() => "")));
}

async function buildSlide(slide: SlideRequest): Promise<React.ReactElement> {
  const school = slide.kind === "event"
    ? slide.event.school ?? slide.school ?? ""
    : slide.kind === "outro" || slide.kind === "positions"
      ? slide.school
      : slide.school ?? slide.events[0]?.school ?? "";
  const schoolRecord = await getSchool(school);
  if (!schoolRecord) throw new Error(`School not found for slide rendering: ${school}`);

  if (slide.kind === "event") {
    const [imageSrc, avatarSrc] = await Promise.all([
      inlineImage(slide.event.source_image_url, "event"),
      // An unavailable optional club logo uses the template's initials.
      inlineImage(slide.event.club_logo_url, "avatar").catch(() => ""),
    ]);
    const dimensions = imageSrc ? await sharp(Buffer.from(imageSrc.split(",")[1], "base64")).metadata() : null;
    const model = await buildEventSlideModel({ ...slide.event, school }, schoolRecord.language, imageSrc, avatarSrc, {
      school: schoolRecord,
      poster: dimensions?.width && dimensions.height ? fitEventSlidePoster(dimensions.width, dimensions.height) : undefined,
    });
    // A long handle ends in "…" right before the verified check, as on Instagram.
    const author = await fitImageText(model.author, eventSlideAuthorWidth(model.poster, Boolean(model.verifiedLabel)), SLIDE_AUTHOR_TEXT);
    return <EventSlideTemplate model={{ ...model, author }} />;
  }

  if (slide.kind === "outro") {
    return (
      <OutroSlideTemplate
        model={buildOutroSlideModel({
          school,
          language: schoolRecord.language ?? "en",
          colors: getSchoolColors(schoolRecord),
          batchKind: slide.batch_kind,
          events: slide.events,
          posters: await inlineCardPosters(slide.events),
        })}
      />
    );
  }

  if (slide.kind === "positions") {
    return (
      <OutroSlideTemplate
        model={buildPositionsSlideModel({
          school,
          language: schoolRecord.language ?? "en",
          colors: getSchoolColors(schoolRecord),
          posts: slide.posts,
          posters: await inlineCardPosters(slide.posts),
        })}
      />
    );
  }

  const posterUrls = slide.events
    .flatMap(event => event.source_image_url ? [event.source_image_url] : [])
    .slice(0, instagramPublishing.maximum_event_slides);
  // Recurring events can share a poster. Download and decode it once per cover,
  // while preserving every event's position in the visible fan.
  const images = new Map([...new Set(posterUrls)].map(url => [url, inlineImage(url, "cover")]));
  const tiles = await Promise.all(posterUrls.map(url => images.get(url)!));
  return (
    <CoverSlideTemplate
      model={buildCoverSlideModel({
        school,
        language: schoolRecord.language ?? "en",
        colors: getSchoolColors(schoolRecord),
        localDate: slide.local_date ?? "",
        batchKind: slide.batch_kind,
        // A cover always has at least one event, so the carousel size is the
        // honest floor when the caller cannot say what the scrape found.
        newEventCount: slide.new_event_count ?? slide.events.length,
        eventCount: slide.events.length,
        body: slide.body ?? "",
        tiles,
      })}
    />
  );
}

function isSlideRequest(value: unknown): value is SlideRequest {
  if (typeof value !== "object" || value === null) return false;
  const slide = value as Partial<SlideRequest>;
  if (slide.kind === "event") return typeof (slide as EventSlideRequest).event?.id === "number";
  if (slide.kind === "cover") return Array.isArray((slide as CoverSlideRequest).events);
  if (slide.kind === "outro") {
    const outro = slide as OutroSlideRequest;
    return Array.isArray(outro.events) && typeof outro.school === "string";
  }
  if (slide.kind === "positions") {
    const positions = slide as PositionsSlideRequest;
    return Array.isArray(positions.posts) && typeof positions.school === "string";
  }
  return false;
}

export async function POST(request: NextRequest) {
  const configuredSecret = process.env.INSTAGRAM_SLIDE_RENDER_SECRET?.trim();
  if (!configuredSecret && process.env.NODE_ENV === "production") {
    return NextResponse.json({ error: "Slide render secret is not configured" }, { status: 500 });
  }
  if (configuredSecret && getBearerSecret(request) !== configuredSecret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body: unknown = await request.json().catch(() => null);
  if (!isSlideRequest(body)) {
    return NextResponse.json({ error: "Unsupported slide payload" }, { status: 400 });
  }
  if (body.kind === "cover" && body.events.length === 0) {
    return NextResponse.json({ error: "A cover needs at least one event" }, { status: 400 });
  }
  if (body.kind === "positions" && body.posts.length === 0) {
    return NextResponse.json({ error: "A positions slide needs at least one post" }, { status: 400 });
  }

  // Meta downloads every slide from our media host while publishing; a JPEG is
  // about a sixth of the PNG, so several carousels can publish at once.
  const jpeg = await renderImageJpeg(await buildSlide(body), { width: SLIDE_WIDTH, height: SLIDE_HEIGHT }, { quality: 95 });

  return new NextResponse(jpeg, {
    headers: {
      "content-type": "image/jpeg",
      "cache-control": "no-store",
    },
  });
}
