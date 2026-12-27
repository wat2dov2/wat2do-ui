import bundledAtlasImage from "@/assets/event-mosaic-uwaterloo.webp";
import bundledPreviewImage from "@/assets/event-mosaic-uwaterloo-preview.webp";
import type { MosaicAtlas, MosaicContent } from "@/features/landing/lib/eventPixelMosaic";
import { mosaicEvents, type MosaicEventsFile } from "@/features/landing/lib/mosaicEvents";
import { plainSquares } from "@/features/landing/lib/plainSquares";
import type { SchoolColors } from "@/shared/lib/schoolBranding";
import type { Event } from "@/shared/types";

/** What `npm run build-event-mosaic` writes for a school whose posters can spell the logo; one with too few has no posters. */
type MosaicManifest = { posters: [] } | (AtlasLayout & {
  version: string;
  /** The first-paint atlas, as a data URL. */
  preview: string;
});

/** The posters in both atlases, and how they are packed. */
interface AtlasLayout {
  tilePixels: number;
  previewTilePixels: number;
  columns: number;
  posters: MosaicContent["posters"];
}

/** The squares a mosaic is made of: a school's posters, or the plain squares that stand in for them. */
export interface MosaicSquares {
  posters: MosaicContent["posters"];
  /** Ready to draw: a tiny copy of the posters, or the plain squares. */
  firstAtlas: MosaicAtlas;
  /** The full-resolution posters, sharp at the page's largest cells on a 2x screen; plain squares have none. */
  loadFullAtlas?: () => Promise<MosaicAtlas>;
  /** Each poster's event, in atlas order, or null for a position's; plain squares have none. */
  loadEvents?: () => Promise<(Event | null)[]>;
}

/** What a school's mosaic is drawn from: its squares and the logo they spell. */
export type SchoolMosaic = MosaicSquares & Pick<MosaicContent, "logoMask" | "logoColours">;

/** Where the site serves the mosaics, on every school's own address. */
const MOSAICS_PATH = "/images/event-mosaics";

/** The file a school's mosaic is read from first, for a page whose mosaic shows first to preload. */
export const schoolMosaicUrl = (school: string) => `${MOSAICS_PATH}/${school}.json`;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = src;
  });
}

async function readJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return (await response.json()) as T;
}

/** Posters ready to draw from their first-paint atlas; the full one is fetched once, when asked for. */
async function posterSquares(
  { posters, columns, tilePixels, previewTilePixels }: AtlasLayout,
  images: { preview: string; full: string },
  readEvents: () => Promise<MosaicEventsFile>,
): Promise<MosaicSquares> {
  const atlas = async (src: string, pixels: number) => ({ image: await loadImage(src), tilePixels: pixels, columns, count: posters.length });
  let full: Promise<MosaicAtlas> | undefined;
  return {
    posters,
    firstAtlas: await atlas(images.preview, previewTilePixels),
    loadFullAtlas: () => (full ??= atlas(images.full, tilePixels)),
    loadEvents: () => readEvents().then(mosaicEvents),
  };
}

/** The school's stored posters, or null when it has too few. */
async function storedPosters(school: string): Promise<MosaicSquares | null> {
  const manifest = await readJson<MosaicManifest>(schoolMosaicUrl(school));
  if (!("version" in manifest)) return null;
  const files = `${MOSAICS_PATH}/${school}-${manifest.version}`;
  return posterSquares(manifest, { preview: manifest.preview, full: `${files}.webp` }, () => readJson(`${files}-events.json`));
}

/**
 * The school whose posters also ship with the site, for when its stored ones
 * cannot be read: Waterloo, which wat2do.io itself shows too.
 */
const BUNDLED_SCHOOL = "uwaterloo";

async function bundledPosters(): Promise<MosaicSquares> {
  const { default: manifest } = await import("@/assets/event-mosaic-uwaterloo.json");
  return posterSquares(
    manifest,
    { preview: bundledPreviewImage.src, full: bundledAtlasImage.src },
    () => import("@/assets/event-mosaic-uwaterloo-events.json").then((module) => module.default),
  );
}

/** The school's posters, or null when it has too few or they cannot be read. */
async function readPosters(school: string): Promise<MosaicSquares | null> {
  try {
    return await storedPosters(school);
  } catch {
    return school === BUNDLED_SCHOOL ? bundledPosters().catch(() => null) : null;
  }
}

async function readSchoolMosaic(school: string, colours: SchoolColors | undefined): Promise<SchoolMosaic> {
  const [logo, posters] = await Promise.all([
    import("@/assets/wat2do-logo-mask.json").then((module) => module.default),
    readPosters(school),
  ]);
  return { ...(posters ?? plainSquares(logo.colours, colours)), logoMask: logo.mask, logoColours: logo.colours };
}

const mosaics = new Map<string, Promise<SchoolMosaic>>();

/**
 * The school's own posters, read once however many mosaics the page shows. A
 * school with too few, or whose files cannot be read, gets plain squares in
 * its colours, never another school's posters.
 */
export function loadSchoolMosaic(school: string, colours: SchoolColors | undefined): Promise<SchoolMosaic> {
  let mosaic = mosaics.get(school);
  if (!mosaic) {
    mosaic = readSchoolMosaic(school, colours);
    mosaics.set(school, mosaic);
  }
  return mosaic;
}
