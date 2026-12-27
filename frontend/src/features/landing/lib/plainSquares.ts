import type { MosaicSquares } from "@/features/landing/lib/eventMosaicAtlas";
import type { MosaicPoster } from "@/features/landing/lib/eventPixelMosaic";
import type { SchoolColors } from "@/shared/lib/schoolBranding";

type Rgb = readonly number[];

/** How far towards white each square of the school's colour goes: near enough to look calm, the lightest light enough to spell a headline on a dark page. */
const SCHOOL_TINTS = Array.from({ length: 24 }, (_, index) => 0.1 + index * 0.025);
/** The same for the logo's colours: barely, so its shapes stay solid. */
const LOGO_TINTS = [0, 0.05, 0.1, 0.15];
/** A colour whose strongest and weakest channels are closer than this is a black, a grey or a white. */
const MIN_COLOURFULNESS = 24;
const SQUARE_PIXELS = 8;

const rgb = (hex: string): Rgb => [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
const isColourful = (hex: string) => Math.max(...rgb(hex)) - Math.min(...rgb(hex)) >= MIN_COLOURFULNESS;
const tint = (hex: string, share: number) =>
  `#${rgb(hex).map((value) => Math.round(value + (255 - value) * share).toString(16).padStart(2, "0")).join("")}`;

/**
 * A mosaic of plain squares, for a school without enough posters of its own:
 * tints of the school's colour (its second one when the first is black, such
 * as UCF's), and the logo spelled in its own colours.
 */
export function plainSquares(logoColours: Readonly<Record<string, string>>, school: SchoolColors | undefined): MosaicSquares {
  const schoolColour = [school?.primary, school?.secondary].find((colour) => colour && isColourful(colour)) ?? logoColours.k;
  const posters: MosaicPoster[] = [
    ...Object.entries(logoColours).flatMap(([logoLetter, colour]) => LOGO_TINTS.map((share) => ({ colour: tint(colour, share), share: 1, logoLetter }))),
    ...SCHOOL_TINTS.map((share) => ({ colour: tint(schoolColour, share), share: 1 })),
  ];
  const canvas = document.createElement("canvas");
  canvas.width = posters.length * SQUARE_PIXELS;
  canvas.height = SQUARE_PIXELS;
  const context = canvas.getContext("2d")!;
  posters.forEach(({ colour }, index) => {
    context.fillStyle = colour;
    context.fillRect(index * SQUARE_PIXELS, 0, SQUARE_PIXELS, SQUARE_PIXELS);
  });
  return { posters, firstAtlas: { image: canvas, tilePixels: SQUARE_PIXELS, columns: posters.length, count: posters.length } };
}
