import {
  EventLinkImage,
  EventStoryImage,
  LINK_LAYOUT,
  STORY_LAYOUT,
  type EventShareArtwork,
} from "@/features/events/components/EventShareImage";
import type { EventShareCard, EventSharePicture } from "@/features/events/lib/eventShareCard";
import { layPoster, trimPosterBars, type PosterArtwork, type PosterPlace } from "@/features/events/lib/posterArtwork.server";
import { controlBox } from "@/shared/config/controlBox";
import { getClubCategoryDoodleDataUris } from "@/shared/data/clubCategoryStyles";
import { buildInstagramCoverLogo } from "@/shared/lib/instagramCoverLogo";
import { getSchoolInk } from "@/shared/lib/schoolBranding";
import { fetchMediaImage, inlineArtworkImage, renderImageJpeg } from "@/shared/services/imageRenderer.server";
import { setImageText, type ImageTextBlock, type ImageTextOptions } from "@/shared/services/imageText.server";

const {
  width: LINK_WIDTH,
  height: LINK_HEIGHT,
  eventStory: STORY,
  eventImageMaxBytes,
  eventImageSourceTimeoutMs,
} = controlBox.socialPreviews;
/** The narrowest a link preview's poster part gets for a poster taller than 4:5, before what is left beside it is filled. */
const NARROWEST_POSTER = 420;
const TIGHT = -0.02;
/** The least space left above and below the title and place. */
const AIR = 22;
const QUALITY = 86;
/** Enough to cover the largest space they fill. */
const DOODLES = 56;

type TextRoom = Pick<ImageTextOptions, "maxWidth" | "maxLines" | "maxHeight" | "fontSizes" | "lineHeight">;
type TitleRoom = TextRoom & { maxHeight: number };

/** How each line of a picture is set. */
interface TextLayout {
  /** The space the lines share. */
  room: number;
  height: number;
  headline: TextRoom;
  detail: TextRoom;
  title: TitleRoom;
  place: TextRoom;
  host: Omit<TextRoom, "maxWidth">;
  site: TextRoom;
  logo: { size: number; gap: number };
}

/** What an event has decides where its date stands, and so the room its lines get. */
interface Has {
  poster: boolean;
  logo: boolean;
}

function linkText(has: Has, partWidth: number): TextLayout {
  const { margin, wordmarkWidth, logo } = LINK_LAYOUT;
  const room = LINK_WIDTH - partWidth - margin * 2;
  const besideMark = room - wordmarkWidth - 24;
  const besideDate = partWidth - 72;
  return {
    room,
    height: LINK_HEIGHT - margin * 2,
    headline: has.poster
      ? { maxWidth: besideMark, maxLines: 1, fontSizes: [136, 120, 104, 90, 78, 66], lineHeight: 1 }
      : has.logo
        ? { maxWidth: besideDate, maxLines: 1, fontSizes: [140, 124, 110, 96, 84, 72], lineHeight: 1 }
        : { maxWidth: besideDate, maxLines: 2, fontSizes: [230, 200, 170, 140, 120, 100, 84], lineHeight: 0.98 },
    detail: { maxWidth: has.poster ? room : besideMark, maxLines: has.poster ? 1 : 2, fontSizes: [40, 37, 34, 31, 28, 25, 22], lineHeight: 1.2 },
    title: { maxWidth: room, maxLines: has.poster ? 3 : 4, maxHeight: has.poster ? 226 : 300, fontSizes: [92, 84, 76, 69, 62, 56, 50, 45, 41, 38, 35], lineHeight: 1.06 },
    place: { maxWidth: room, maxLines: 2, fontSizes: [34, 31, 28], lineHeight: 1.2 },
    host: { maxLines: 2, fontSizes: [27, 25, 23], lineHeight: 1.12 },
    site: { maxWidth: room, maxLines: 1, fontSizes: [24], lineHeight: 1.2 },
    logo,
  };
}

function storyText(has: Has): TextLayout {
  const { margin, textTop, wordmarkWidth, logo } = STORY_LAYOUT;
  const room = STORY.width - margin * 2;
  const besideMark = room - wordmarkWidth - 32;
  return {
    room,
    height: STORY.height - STORY.clearBottom - textTop,
    headline: has.poster
      ? { maxWidth: besideMark, maxLines: 1, fontSizes: [136, 124, 112, 100, 88], lineHeight: 1 }
      : has.logo
        ? { maxWidth: room, maxLines: 1, fontSizes: [230, 200, 176, 150, 130], lineHeight: 1 }
        : { maxWidth: room, maxLines: 2, fontSizes: [330, 290, 250, 210, 180, 150], lineHeight: 0.98 },
    detail: { maxWidth: besideMark, maxLines: 1, fontSizes: [48, 44, 40, 36, 32, 28], lineHeight: 1.2 },
    title: { maxWidth: room, maxLines: 3, maxHeight: has.poster ? 176 : 270, fontSizes: [88, 80, 72, 64, 58, 52, 47, 43], lineHeight: 1.06 },
    place: { maxWidth: room, maxLines: 1, fontSizes: [42, 38, 34, 30], lineHeight: 1.2 },
    host: { maxLines: 2, fontSizes: [32, 29, 27], lineHeight: 1.12 },
    site: { maxWidth: room, maxLines: 1, fontSizes: [32], lineHeight: 1.2 },
    logo,
  };
}

/** The part of each picture its poster fills. */
function posterPlace(poster: PosterArtwork, picture: EventSharePicture): PosterPlace {
  if (picture === "story.jpg") return { width: STORY.width, height: STORY_LAYOUT.panelTop, ...STORY_LAYOUT.poster };
  const width = Math.min(LINK_LAYOUT.posterWidth, Math.max(NARROWEST_POSTER, LINK_HEIGHT * (poster.width / poster.height)));
  return { width: Math.round(width), height: LINK_HEIGHT };
}

const heightOf = (block: ImageTextBlock | null) => (block ? block.lineHeight * block.lines.length : 0);

/** A drawn picture, and whether everything the event has could be read for it. */
export interface DrawnPicture {
  jpeg: Uint8Array<ArrayBuffer>;
  complete: boolean;
}

/**
 * Draw one of an event's shared pictures. It never waits long for, or fails on,
 * what it can do without: a poster, logo or font it cannot read is left out,
 * and the date, the school's colours and the wordmark are drawn all the same.
 */
export async function drawEventPicture(card: EventShareCard, picture: EventSharePicture): Promise<DrawnPicture> {
  let complete = true;
  function missed(what: string, error: unknown) {
    complete = false;
    console.error(`Event picture drawn without its ${what}:`, error);
  }
  async function read<T>(url: string | null | undefined, what: string, prepare: (bytes: Buffer) => Promise<T>): Promise<T | null> {
    if (!url) return null;
    try {
      return await prepare(await fetchMediaImage(url, { timeoutMs: eventImageSourceTimeoutMs }));
    } catch (error) {
      missed(what, error);
      return null;
    }
  }
  const [poster, hostLogoSrc] = await Promise.all([
    read(card.posterUrl, "poster", async (bytes) => {
      const trimmed = await trimPosterBars(bytes);
      const place = posterPlace(trimmed, picture);
      return { part: await layPoster(trimmed, place, card.cancelled), width: place.width };
    }),
    read(card.host?.logoUrl, "host's logo", (bytes) => inlineArtworkImage(bytes, { width: 330, height: 330, fit: "cover" })),
  ]);

  const { primary, secondary } = card.colors;
  const ink = getSchoolInk(card.colors);
  const has = { poster: poster !== null, logo: hostLogoSrc !== null };
  const layout = picture === "story.jpg" ? storyText(has) : linkText(has, poster?.width ?? LINK_LAYOUT.posterWidth);
  // One script's font that cannot be read is waited for once, not again for every line.
  let fontTimeoutMs = eventImageSourceTimeoutMs;
  function set(text: string | null | undefined, room: TextRoom, style: Pick<ImageTextOptions, "fontWeight" | "color" | "letterSpacing" | "struckThrough">) {
    if (!text) return null;
    return setImageText(text, {
      ...room,
      ...style,
      fontTimeoutMs,
      onFontError: (error) => {
        fontTimeoutMs = 0;
        missed("script's font", error);
      },
    });
  }

  const titleStyle = { fontWeight: 700, color: ink, letterSpacing: TIGHT } as const;
  const site = await set(card.siteLine, layout.site, { fontWeight: 600, color: secondary });
  const besideName = (site?.lines[0].width ?? 0) + (has.poster && has.logo ? layout.logo.size + layout.logo.gap : 0) + 28;
  const [headline, detail, place, hostName] = await Promise.all([
    set(card.headline, layout.headline, { fontWeight: 700, color: has.poster ? secondary : primary, letterSpacing: TIGHT }),
    set([card.detail, card.moreDates].filter(Boolean).join(" · "), layout.detail, { fontWeight: 600, color: ink, struckThrough: card.cancelled }),
    set(card.place, layout.place, { fontWeight: 500, color: ink }),
    set(card.host?.name, { ...layout.host, maxWidth: layout.room - besideName }, { fontWeight: 600, color: ink }),
  ]);
  // The title is as large as the lines above and below it leave room for.
  const above = (has.poster ? heightOf(headline) : 0) + heightOf(detail);
  const below = heightOf(place) + Math.max(heightOf(hostName), has.poster && has.logo ? layout.logo.size : 0);
  const titleRoom = { ...layout.title, maxHeight: Math.min(layout.title.maxHeight, layout.height - above - below - AIR * 3) };
  const title = await set(card.title, titleRoom, titleStyle);
  const art: EventShareArtwork = {
    colors: card.colors,
    ink,
    posterWidth: poster?.width ?? null,
    wordmarkSrc: buildInstagramCoverLogo(card.colors),
    doodles: { onPrimary: getClubCategoryDoodleDataUris(secondary, DOODLES), onSecondary: getClubCategoryDoodleDataUris(primary, DOODLES) },
    hostLogoSrc,
    headline,
    detail,
    // A title in letters that cannot be drawn leaves its place to who runs the event.
    title: title ?? await set(card.host?.name, titleRoom, titleStyle),
    place,
    hostName: title ? hostName : null,
    site,
  };
  const corner = poster?.part;
  const jpeg = picture === "story.jpg"
    ? await renderImageJpeg(<EventStoryImage art={art} />, { width: STORY.width, height: STORY.height }, { quality: QUALITY, corner })
    : await renderImageJpeg(<EventLinkImage art={art} />, { width: LINK_WIDTH, height: LINK_HEIGHT }, { quality: QUALITY, corner, maxBytes: eventImageMaxBytes });
  return { jpeg, complete };
}
