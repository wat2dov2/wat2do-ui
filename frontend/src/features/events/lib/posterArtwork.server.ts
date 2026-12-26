import sharp, { type Matrix3x3, type OutputInfo, type OverlayOptions, type Sharp } from "sharp";
import type { PrintPlace, WallPlace } from "@/features/events/lib/eventPictureLayout.server";

/** An opaque picture as raw pixels, which each next step reads without decoding it again or losing any of it. */
export interface Pixels {
  data: Buffer;
  info: Pick<OutputInfo, "width" | "height" | "channels">;
}

interface Size {
  width: number;
  height: number;
}

export const toPixels = (image: Sharp): Promise<Pixels> => image.raw().toBuffer({ resolveWithObject: true });
const rawOf = ({ info: { width, height, channels } }: Pixels) => ({ width, height, channels });
export const fromPixels = (pixels: Pixels) => sharp(pixels.data, { raw: rawOf(pixels) });
/** `pixels` as a layer of another picture. */
const layer = (pixels: Pixels, left: number, top: number): OverlayOptions => ({ input: pixels.data, raw: rawOf(pixels), left, top });
const svgOf = ({ width, height }: Size, content: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${content}</svg>`);

/** No picture shows a poster larger than this. */
const POSTER_MOST = 1400;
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

/** `poster` without the black bars a phone's video frame or story screenshot carries. Only bars are cut: a poster on black keeps its margins. */
async function trimBars(poster: Pixels): Promise<Pixels> {
  const { width, height } = poster.info;
  const scan = await toPixels(fromPixels(poster).resize({ width: SCAN_WIDTH, withoutEnlargement: true }).greyscale());
  const { width: columns, height: rows, channels } = scan.info;
  const pixel = (x: number, y: number) => scan.data[(y * columns + x) * channels];
  const byRow = Array.from({ length: rows }, (_, y) => Uint8Array.from({ length: columns }, (_, x) => pixel(x, y)));
  const [top, bottom] = barPair(byRow);
  const inner = byRow.slice(top, rows - bottom);
  const byColumn = Array.from({ length: columns }, (_, x) => Uint8Array.from(inner, (row) => row[x]));
  const [left, right] = barPair(byColumn);
  if (top + bottom + left + right === 0) return poster;

  // Two scanned rows more than the bar, since shrinking blends its edge into the rows around it.
  const scale = width / columns;
  const cut = (count: number) => (count ? Math.ceil((count + 2) * scale) : 0);
  return toPixels(fromPixels(poster).extract({ left: cut(left), top: cut(top), width: width - cut(left) - cut(right), height: height - cut(top) - cut(bottom) }));
}

/** A poster's file ready to be laid on artwork: upright, on white, without a video frame's bars; in greys when its event is cancelled. */
export async function preparePoster(bytes: Uint8Array, cancelled: boolean): Promise<Pixels> {
  const upright = sharp(bytes)
    .autoOrient()
    .resize({ width: POSTER_MOST, height: POSTER_MOST, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .toColourspace("srgb");
  return trimBars(await toPixels(cancelled ? upright.modulate({ saturation: 0 }) : upright));
}

/** How a print's shadow falls: straight down from the print, soft, and turned with it. */
const SHADOW = { drop: 22, blur: 30, strength: 0.34 };
/** Shadows and blurred posters are made this much smaller, which looks the same and takes a fraction of the work. */
const SOFT_SCALE = 6;

/** The whole poster as a white-edged print, turned, on a ground of one colour. */
export async function pinPrint(poster: Pixels, place: PrintPlace, picture: Size, ground: string): Promise<Pixels> {
  const { x, y, width, height, degrees, scale } = place;
  const border = Math.round(place.border);
  const turn = (degrees * Math.PI) / 180;
  const small = 1 / SOFT_SCALE;
  const shaded = svgOf({ width: picture.width * small, height: picture.height * small }, `<rect width="100%" height="100%" fill="${ground}"/><g transform="scale(${small}) translate(${x} ${y}) rotate(${degrees})"><rect x="${-width / 2}" y="${-height / 2 + SHADOW.drop * scale}" width="${width}" height="${height}" fill="#000" fill-opacity="${SHADOW.strength}"/></g>`);
  const [shadow, print] = await Promise.all([
    toPixels(sharp(shaded).blur((SHADOW.blur * scale) / SOFT_SCALE).removeAlpha()),
    toPixels(fromPixels(poster)
      .resize({ width: Math.round(width) - border * 2, height: Math.round(height) - border * 2, fit: "fill" })
      .extend({ top: border, bottom: border, left: border, right: border, background: "#ffffff" })),
  ]);
  const turned = await toPixels(fromPixels(print)
    .ensureAlpha()
    .affine([Math.cos(turn), -Math.sin(turn), Math.sin(turn), Math.cos(turn)], { background: { r: 255, g: 255, b: 255, alpha: 0 }, interpolator: "bicubic" }));
  return toPixels(fromPixels(shadow)
    .resize({ ...picture, fit: "fill", kernel: "cubic" })
    .composite([layer(turned, Math.round(x - turned.info.width / 2), Math.round(y - turned.info.height / 2))])
    .removeAlpha());
}

/** Where the blurred copy behind a poster reaches past the picture, so its own edges never show. */
const WASH = { beyond: 160, below: 100, blur: 70, saturation: 1.25 };
/** How far up from its lower end a poster starts to give way to the ground. */
const FADE = 330;

/** CSS's `saturate()`. */
function saturate(amount: number): Matrix3x3 {
  const [red, green, blue] = [0.213, 0.715, 0.072].map((weight) => weight * (1 - amount));
  return [[red + amount, green, blue], [red, green + amount, blue], [red, green, blue + amount]];
}

/** The whole poster at the top of the picture, over a soft wash of itself that runs out into the ground below. */
export async function hangWall(poster: Pixels, { top, width, height }: WallPlace, picture: Size, ground: string): Promise<Pixels> {
  const end = top + height;
  const beyond = Math.round(WASH.beyond / SOFT_SCALE);
  const wash = { width: picture.width / SOFT_SCALE + beyond * 2, height: Math.round((WASH.beyond + end + WASH.below) / SOFT_SCALE) };
  const seen = { width: picture.width / SOFT_SCALE, height: Math.min(wash.height - beyond, picture.height / SOFT_SCALE) };
  const soft = await toPixels(fromPixels(poster).resize({ ...wash, fit: "cover" }).recomb(saturate(WASH.saturation)));
  const blurred = await toPixels(fromPixels(soft).blur(WASH.blur / SOFT_SCALE));
  const washed = await toPixels(fromPixels(blurred)
    .extract({ left: beyond, top: beyond, ...seen })
    .resize({ width: picture.width, height: seen.height * SOFT_SCALE, fit: "fill", kernel: "cubic" }));

  const size = { width: Math.round(width), height: Math.round(height) };
  // A poster as wide as the picture melts into the wash above and below it; a narrower one has soft corners.
  const shape = width > picture.width - 40
    ? '<defs><linearGradient id="m" x2="0" y2="1"><stop offset="0" stop-opacity="0"/><stop offset=".05"/><stop offset=".93"/><stop offset="1" stop-opacity="0"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#m)"/>'
    : '<rect width="100%" height="100%" rx="22"/>';
  const whole = await toPixels(fromPixels(poster).resize({ ...size, fit: "fill" }).ensureAlpha().composite([{ input: svgOf(size, shape), blend: "dest-in" }]));
  const start = end - FADE;
  const fade = svgOf(picture, `<defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${start}" y2="${end}"><stop offset="0" stop-color="${ground}" stop-opacity="0"/><stop offset="1" stop-color="${ground}"/></linearGradient></defs><rect y="${start}" width="100%" height="${picture.height - start}" fill="url(#g)"/>`);
  return toPixels(sharp({ create: { ...picture, channels: 3, background: ground } })
    .composite([layer(washed, 0, 0), { input: fade, left: 0, top: 0 }, layer(whole, Math.round((picture.width - size.width) / 2), top)])
    .removeAlpha());
}
