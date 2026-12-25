import sharp from "sharp";

/** A poster ready to be laid on artwork: upright, without a video frame's bars. */
export interface PosterArtwork {
  data: Buffer;
  width: number;
  height: number;
}

interface Size {
  width: number;
  height: number;
}

/** How wide the copy is that bars are looked for on. */
const SCAN_WIDTH = 160;
const BLACK = 18;
/** A bar covers its whole row, and the picture under it begins across nearly the whole of the next. */
const PICTURE_SHARE = 0.85;

/** How many rows of pure black open a picture, when a picture then begins edge to edge; 0 for a poster that is itself black. */
function blackRows(rows: Uint8Array[]): number {
  const bright = (row: Uint8Array) => row.reduce((count, value) => count + (value > BLACK ? 1 : 0), 0);
  const first = rows.findIndex((row) => bright(row) > 0);
  if (first <= 0) return 0;
  // The row where the bar meets the picture may be a blend of both.
  return rows.slice(first, first + 3).some((row) => bright(row) >= row.length * PICTURE_SHARE) ? first : 0;
}

/** The bars at the two opposite ends of `rows`. A frame's come in pairs; black at one end alone is the poster's own. */
function barPair(rows: Uint8Array[]): [number, number] {
  const start = blackRows(rows);
  const end = start && blackRows(rows.toReversed());
  return end ? [start, end] : [0, 0];
}

/**
 * A poster without the black bars a phone's video frame or story screenshot
 * carries, upright. Only bars are cut: a poster on black keeps its margins.
 */
export async function trimPosterBars(bytes: Uint8Array): Promise<PosterArtwork> {
  const upright = await sharp(bytes).autoOrient().toBuffer({ resolveWithObject: true });
  const { width, height } = upright.info;
  const scan = await sharp(upright.data)
    .flatten({ background: "#ffffff" })
    .resize({ width: SCAN_WIDTH, withoutEnlargement: true })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width: columns, height: rows, channels } = scan.info;
  const pixel = (x: number, y: number) => scan.data[(y * columns + x) * channels];
  const byRow = Array.from({ length: rows }, (_, y) => Uint8Array.from({ length: columns }, (_, x) => pixel(x, y)));
  const [top, bottom] = barPair(byRow);
  const inner = byRow.slice(top, rows - bottom);
  const byColumn = Array.from({ length: columns }, (_, x) => Uint8Array.from(inner, (row) => row[x]));
  const [left, right] = barPair(byColumn);
  if (top + bottom + left + right === 0) return { data: upright.data, width, height };

  // Two scanned rows more than the bar, since shrinking blends its edge into the rows around it.
  const scale = width / columns;
  const cut = (count: number) => (count ? Math.ceil((count + 2) * scale) : 0);
  const area = { left: cut(left), top: cut(top), width: width - cut(left) - cut(right), height: height - cut(top) - cut(bottom) };
  return { data: await sharp(upright.data).extract(area).toBuffer(), width: area.width, height: area.height };
}

/** A poster this close to a space's own shape fills it, rather than leaving a hairline beside it. */
const SAME_SHAPE = 0.02;

/** The size the whole poster takes inside `space`. */
function fitPoster(poster: Size, space: Size): Size {
  const ratio = poster.width / poster.height / (space.width / space.height);
  if (Math.abs(ratio - 1) < SAME_SHAPE) return space;
  const scale = Math.min(space.width / poster.width, space.height / poster.height);
  return { width: Math.round(poster.width * scale), height: Math.round(poster.height * scale) };
}

/** Where a picture shows its poster: the part it fills, and the space within that the poster itself takes at most. */
export interface PosterPlace extends Size {
  space?: Size & { top: number };
  radius?: number;
}

/**
 * The poster's part of a picture: the whole poster, never cropped, over a dim,
 * blurred copy of itself where its shape leaves a gap. A cancelled event's is grey.
 */
export async function layPoster(poster: PosterArtwork, { width, height, space, radius = 0 }: PosterPlace, cancelled: boolean): Promise<Buffer> {
  const inside = space ?? { width, height, top: 0 };
  const size = fitPoster(poster, inside);
  const opaque = sharp(poster.data).flatten({ background: "#ffffff" });
  const paper = cancelled ? opaque.modulate({ saturation: 0, brightness: 0.7 }) : opaque;
  const whole = await paper.clone().resize({ ...size, fit: "cover" }).png().toBuffer();
  if (size.width === width && size.height === height) return whole;

  const rounded = radius
    ? await sharp(whole)
      .ensureAlpha()
      .composite([{ input: Buffer.from(`<svg width="${size.width}" height="${size.height}"><rect width="100%" height="100%" rx="${radius}"/></svg>`), blend: "dest-in" }])
      .png()
      .toBuffer()
    : whole;
  // Blurred at a quarter of its size, which looks the same and takes a sixteenth of the work. Dimmed
  // here too: in the pipeline below, sharp would dim the poster laid over it as well.
  const blurred = await paper
    .clone()
    .resize({ width: Math.ceil(width / 4), height: Math.ceil(height / 4), fit: "cover" })
    .blur(width / 63)
    .linear(0.72)
    .png()
    .toBuffer();
  return sharp(blurred)
    .resize({ width, height, fit: "fill" })
    .composite([{ input: rounded, left: Math.round((width - size.width) / 2), top: Math.round(inside.top + (inside.height - size.height) / 2) }])
    .png()
    .toBuffer();
}
