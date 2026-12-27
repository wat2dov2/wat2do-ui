import { fromPixels, toPixels, type Pixels } from "@/features/events/lib/posterArtwork.server";
import { contrastRatio, getSchoolInk, type SchoolColors } from "@/shared/lib/schoolBranding";

/**
 * The colours of a shared picture, read from the event's own poster: its
 * strongest colour makes the ground, and another of its colours the date.
 *
 * Colours are worked out in OKLab, where moving only the lightness keeps the
 * poster's own colour, so words always read on the ground without looking like
 * they came from somewhere else.
 */
export interface PicturePalette {
  /** What the words and the poster stand on. */
  ground: string;
  /** The date. */
  accent: string;
  /** Every other word, and the mark. */
  ink: string;
  /** Whether light words stand on it. */
  dark: boolean;
}

/** Lightness, colour strength and hue. */
interface Tone {
  lightness: number;
  chroma: number;
  hue: number;
}
type Triple = [number, number, number];

const TO_CONES = [[0.4122214708, 0.5363325363, 0.0514459929], [0.2119034982, 0.6806995451, 0.1073969566], [0.0883024619, 0.2817188376, 0.6299787005]];
const CONES_TO_LAB = [[0.2104542553, 0.7936177850, -0.0040720468], [1.9779984951, -2.4285922050, 0.4505937099], [0.0259040371, 0.7827717662, -0.8086757660]];
const LAB_TO_CONES = [[1, 0.3963377774, 0.2158037573], [1, -0.1055613458, -0.0638541728], [1, -0.0894841775, -1.2914855480]];
const FROM_CONES = [[4.0767416621, -3.3077115913, 0.2309699292], [-1.2684380046, 2.6097574011, -0.3413193965], [-0.0041960863, -0.7034186147, 1.7076147010]];

const times = (matrix: number[][], [x, y, z]: Triple) => matrix.map(([a, b, c]) => a * x + b * y + c * z) as Triple;
const linear = (channel: number) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
const gamma = (channel: number) => (channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055);

/** A pixel's 0-255 channels in OKLab. */
const toLab = (pixel: Triple) => times(CONES_TO_LAB, times(TO_CONES, pixel.map((value) => linear(value / 255)) as Triple).map(Math.cbrt) as Triple);
const toTone = ([lightness, a, b]: Triple): Tone => ({ lightness, chroma: Math.hypot(a, b), hue: Math.atan2(b, a) });
const hexTone = (hex: string) => toTone(toLab([1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16)) as Triple));

/** `tone` as "#rrggbb", weakened only as far as a screen can show it. */
function toHex({ lightness, chroma, hue }: Tone): string {
  let channels: Triple = [0, 0, 0];
  for (let step = 0, strength = chroma; step < 40; step += 1, strength *= 0.94) {
    const cones = times(LAB_TO_CONES, [lightness, strength * Math.cos(hue), strength * Math.sin(hue)]).map((value) => value ** 3) as Triple;
    channels = times(FROM_CONES, cones);
    if (Math.min(...channels) > -0.002 && Math.max(...channels) < 1.002) break;
  }
  return `#${channels.map((value) => Math.round(gamma(Math.min(1, Math.max(0, value))) * 255).toString(16).padStart(2, "0")).join("")}`;
}

/** `tone`, made only as much lighter or darker as it takes to stand out from `ground` by `contrast`. */
function readableOn(ground: string, tone: Tone, contrast: number, lighter: boolean): string {
  for (let lightness = tone.lightness; lightness > 0.12 && lightness < 0.98; lightness += lighter ? 0.012 : -0.012) {
    const hex = toHex({ ...tone, lightness });
    if (contrastRatio(hex, ground) >= contrast) return hex;
  }
  return toHex({ lightness: lighter ? 0.97 : 0.2, chroma: 0.02, hue: tone.hue });
}

/** `poster` shrunk to `size` squared, as OKLab colours from its top left. */
async function sampleOf(poster: Pixels, size: number): Promise<Triple[]> {
  const { data } = await toPixels(fromPixels(poster).resize({ width: size, height: size, fit: "fill", kernel: "cubic" }));
  return Array.from({ length: size * size }, (_, index) => toLab([data[index * 3], data[index * 3 + 1], data[index * 3 + 2]]));
}

const SAMPLE_SIZE = 64;
/** Where on the 64 by 64 sample the search for its main colours starts: anywhere scattered will do, but always the same, so a poster keeps its colours. */
const STARTING_PIXELS = [1934, 3884, 3888, 590, 142, 2092, 1020, 3369, 3088];
const SEARCH_ROUNDS = 16;

const distance = (first: Triple, second: Triple) => (first[0] - second[0]) ** 2 + (first[1] - second[1]) ** 2 + (first[2] - second[2]) ** 2;

/** The poster's main colours (k-means), each with the share of it that it covers. */
function mainColours(pixels: Triple[]): (Tone & { share: number })[] {
  let centres = STARTING_PIXELS.map((index) => pixels[index]);
  let counts: number[] = [];
  for (let round = 0; round < SEARCH_ROUNDS; round += 1) {
    const sums = centres.map((): Triple => [0, 0, 0]);
    counts = centres.map(() => 0);
    for (const pixel of pixels) {
      let nearest = 0;
      let least = Infinity;
      for (let index = 0; index < centres.length; index += 1) {
        const far = distance(pixel, centres[index]);
        if (far < least) [nearest, least] = [index, far];
      }
      counts[nearest] += 1;
      for (const axis of [0, 1, 2]) sums[nearest][axis] += pixel[axis];
    }
    centres = centres.map((centre, index) => (counts[index] ? sums[index].map((sum) => sum / counts[index]) as Triple : centre));
  }
  return centres.map((centre, index) => ({ ...toTone(centre), share: counts[index] / pixels.length }));
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const best = <T>(items: T[], score: (item: T) => number) => items.reduce((winner, item) => (score(item) > score(winner) ? item : winner));
const radians = (degrees: number) => (degrees * Math.PI) / 180;
/** How far apart two hues are around the wheel. */
const hueGap = (first: number, second: number) => Math.abs(Math.atan2(Math.sin(first - second), Math.cos(first - second)));

/** The school's own colours, for an event whose poster has none to give. */
export function schoolPalette(colors: SchoolColors): PicturePalette {
  const ink = getSchoolInk(colors);
  return {
    ground: colors.primary,
    accent: contrastRatio(colors.secondary, colors.primary) >= 3 ? colors.secondary : ink,
    ink,
    dark: ink === "#FFFFFF",
  };
}

/** The colours `poster` gives its event's pictures; a poster in greys takes the school's hue. */
export async function posterPalette(poster: Pixels, school: SchoolColors): Promise<PicturePalette> {
  const colours = mainColours(await sampleOf(poster, SAMPLE_SIZE));
  const brightness = colours.reduce((sum, colour) => sum + colour.share * colour.lightness, 0);
  const strength = (colour: (typeof colours)[number]) => colour.share ** 0.6 * clamp(colour.chroma - 0.035, 0, 0.16);
  const strongest = best(colours, strength);
  const colourful = strength(strongest) >= 0.006;
  const { chroma, hue } = colourful ? strongest : hexTone(school.primary);

  // Orange and yellow turn brown when they are darkened, so they stay bright. Otherwise the
  // ground is the opposite of the poster, light under a dark one, and the poster stands out from it.
  const warm = hue > radians(35) && hue < radians(115);
  const tone: Tone = warm ? { lightness: 0.76, chroma: Math.max(chroma, 0.14), hue }
    : brightness < 0.45 ? { lightness: colourful ? 0.74 : 0.8, chroma: clamp(chroma * 1.1, 0.09, 0.14), hue }
      : { lightness: 0.33, chroma: clamp(chroma * 1.15, 0.08, 0.16), hue };
  const ground = toHex(tone);
  const dark = tone.lightness < 0.6;

  const contrasting = (colour: (typeof colours)[number]) => (hueGap(colour.hue, hue) > 0.6 && colour.chroma > 0.07 ? colour.chroma * colour.share ** 0.25 : 0);
  const second = best(colours, contrasting);
  const accent = colourful && contrasting(second) > 0.012 ? readableOn(ground, { ...second, chroma: Math.max(second.chroma, 0.13) }, 3.6, dark)
    : dark ? readableOn(ground, colourful ? { lightness: 0.9, chroma: 0.09, hue } : hexTone(school.secondary), 4.5, true)
      : readableOn(ground, { lightness: 0.42, chroma: 0.16, hue }, 4, false);
  return { ground, accent, ink: toHex(dark ? { lightness: 0.985, chroma: 0.008, hue } : { lightness: 0.19, chroma: 0.035, hue }), dark };
}

const EDGE_SAMPLE = 48;
const EDGE_ROWS = 5;

function median(values: number[]): number {
  const sorted = values.toSorted((first, second) => first - second);
  const middle = sorted.length / 2;
  return (sorted[Math.floor(middle)] + sorted[Math.ceil(middle) - 1]) / 2;
}

/** The colours under a poster that fills the picture: its own lower edge going on, always deep enough for light words. */
export async function posterEdgePalette(poster: Pixels, palette: PicturePalette): Promise<PicturePalette> {
  const edge = (await sampleOf(poster, EDGE_SAMPLE)).slice(-EDGE_ROWS * EDGE_SAMPLE);
  const own = toTone([0, 1, 2].map((axis) => median(edge.map((pixel) => pixel[axis]))) as Triple);
  const walled = hexTone(palette.ground);
  const { chroma, hue } = own.chroma < 0.03 ? { chroma: Math.min(walled.chroma, 0.07), hue: walled.hue } : own;
  const ground = toHex({ lightness: Math.min(own.lightness, 0.27), chroma: Math.min(chroma, 0.12), hue });
  const bright = hexTone(palette.dark ? palette.accent : palette.ground);
  return {
    ground,
    accent: readableOn(ground, { lightness: Math.max(bright.lightness, 0.72), chroma: Math.max(bright.chroma, 0.09), hue: bright.hue }, 5, true),
    ink: "#ffffff",
    dark: true,
  };
}
