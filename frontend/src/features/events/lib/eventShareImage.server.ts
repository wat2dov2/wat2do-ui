import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { layOutLink, layOutStory, LINK_SIZE, STORY_SIZE, type PictureWords } from "@/features/events/lib/eventPictureLayout.server";
import type { EventShareCard, EventSharePicture } from "@/features/events/lib/eventShareCard";
import { fromPixels, hangWall, pinPrint, preparePoster, toPixels, type Pixels } from "@/features/events/lib/posterArtwork.server";
import { posterEdgePalette, posterPalette, schoolPalette } from "@/features/events/lib/posterPalette.server";
import { controlBox } from "@/shared/config/controlBox";
import { fetchMediaImage } from "@/shared/services/imageRenderer.server";
import { DISPLAY_FACE, prepareImageText, satoshiFace, type ImageText, type ImageTextFace } from "@/shared/services/imageText.server";

const { eventImageMaxBytes, eventImageSourceTimeoutMs, eventStory } = controlBox.socialPreviews;
const QUALITY = 86;
const LEAST_QUALITY = 40;

let logoPromise: Promise<string> | null = null;
/** The Wat2Do mark as an SVG, read once per server process. */
function loadLogo(): Promise<string> {
  logoPromise ??= readFile(path.join(process.cwd(), "public", "images", "brand", "wat2do-primary-white.svg"), "utf8");
  return logoPromise;
}

/** A drawn picture, and whether everything the event has could be read for it. */
export interface DrawnPicture {
  jpeg: Uint8Array<ArrayBuffer>;
  complete: boolean;
}

/**
 * Draw one of an event's shared pictures. It never waits long for, or fails on,
 * what it can do without: with a poster or font it cannot read, the date and
 * title are drawn all the same, in the school's colours.
 */
export async function drawEventPicture(card: EventShareCard, picture: EventSharePicture): Promise<DrawnPicture> {
  let complete = true;
  function missed(what: string, error: unknown) {
    complete = false;
    console.error(`Event picture drawn without its ${what}:`, error);
  }
  async function readPoster(url: string): Promise<Pixels | null> {
    try {
      return await preparePoster(await fetchMediaImage(url, { timeoutMs: eventImageSourceTimeoutMs }), card.cancelled !== null);
    } catch (error) {
      missed("poster", error);
      return null;
    }
  }
  // One script's font that cannot be read is waited for once, not again for every line.
  let fontTimeoutMs = eventImageSourceTimeoutMs;
  async function prepare(text: string | null | undefined, face: ImageTextFace): Promise<ImageText | null> {
    if (!text) return null;
    return prepareImageText(text, face, {
      fontTimeoutMs,
      onFontError: (error) => {
        fontTimeoutMs = 0;
        missed("script's font", error);
      },
    });
  }
  const isText = (text: ImageText | null) => text !== null;

  const [poster, logo, title, cancelled, day, beside] = await Promise.all([
    card.posterUrl ? readPoster(card.posterUrl) : null,
    loadLogo(),
    // A title in letters that cannot be drawn leaves its place to who runs the event.
    prepare(card.title, DISPLAY_FACE).then((text) => text ?? prepare(card.host, DISPLAY_FACE)),
    prepare(card.cancelled, DISPLAY_FACE),
    prepare(card.date?.day, DISPLAY_FACE),
    Promise.all((card.date?.beside ?? []).map((line) => prepare(line, DISPLAY_FACE))),
  ]);
  const foot = await Promise.all([card.place, card.host].filter((line) => line !== null).map((line, index) => prepare(line, satoshiFace(index === 0 ? 700 : 500))));
  const words: PictureWords = { title, day, beside: beside.filter(isText), foot: foot.filter(isText), cancelled };

  const colours = poster ? await posterPalette(poster, card.colors) : schoolPalette(card.colors);
  const palette = poster && picture === "poster" ? await posterEdgePalette(poster, colours) : colours;
  const ratio = poster && poster.info.width / poster.info.height;
  const size = picture === "link" ? LINK_SIZE : STORY_SIZE;
  const layout = picture === "link" ? layOutLink(words, palette, logo, ratio) : layOutStory(picture, words, palette, logo, ratio, card.leansLeft);

  const ground = poster && layout.print ? await pinPrint(poster, layout.print, size, palette.ground)
    : poster && layout.wall ? await hangWall(poster, layout.wall, size, palette.ground)
      : await toPixels(sharp({ create: { ...size, channels: 3, background: palette.ground } }));
  const said = `<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}">${layout.words}</svg>`;
  const artwork = await toPixels(fromPixels(ground).composite([{ input: Buffer.from(said), left: 0, top: 0 }]).removeAlpha());
  const maxBytes = picture === "link" ? eventImageMaxBytes : eventStory.maxBytes;
  for (let quality = QUALITY; ; quality -= 10) {
    // Its colours are kept whole, or the red and blue letters would bleed.
    const jpeg = await fromPixels(artwork).jpeg({ progressive: true, chromaSubsampling: "4:4:4", quality }).toBuffer();
    if (jpeg.byteLength <= maxBytes || quality <= LEAST_QUALITY) return { jpeg: new Uint8Array(jpeg), complete };
  }
}
