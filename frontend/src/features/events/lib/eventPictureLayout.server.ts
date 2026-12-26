import type { PicturePalette } from "@/features/events/lib/posterPalette.server";
import type { EventStoryLook } from "@/features/events/lib/eventShareCard";
import { controlBox } from "@/shared/config/controlBox";
import {
  cutLine,
  imageTextSvg,
  setImageText,
  stackImageText,
  wholeLine,
  type ImageText,
} from "@/shared/services/imageText.server";

/**
 * Where everything stands on an event's shared pictures. Each has three things
 * to read: the poster, as large as it goes; the day, in the heaviest type; and
 * the name. All of it is worked out from the poster's shape and the words'
 * real widths, so nothing is cropped, touches or runs off the edge.
 */

interface Size {
  width: number;
  height: number;
}

const { width: linkWidth, height: linkHeight, eventStory } = controlBox.socialPreviews;
export const LINK_SIZE: Size = { width: linkWidth, height: linkHeight };
export const STORY_SIZE: Size = { width: eventStory.width, height: eventStory.height };

/** What a picture says, measured. */
export interface PictureWords {
  title: ImageText | null;
  /** The day in large type, and the lines beside it. */
  day: ImageText | null;
  beside: ImageText[];
  /** What the foot of a story says: where it is, over who runs it. */
  foot: ImageText[];
  /** "Cancelled", when it is. */
  cancelled: ImageText | null;
}

/** A poster as a print lying on the ground: around its centre, turned. */
export interface PrintPlace extends Size {
  x: number;
  y: number;
  degrees: number;
  /** Its white edge, inside its size. */
  border: number;
  /** How much larger than drawn it is, which its shadow follows. */
  scale: number;
}

/** A poster that fills the top of the picture, from edge to edge or nearly. */
export interface WallPlace extends Size {
  top: number;
}

export interface PictureLayout {
  words: string;
  print?: PrintPlace;
  wall?: WallPlace;
}

/** The Wat2Do mark's own shape. */
const MARK_RATIO = 713 / 509;
/** The height of the display face's figures and capitals, in ems. */
const FIGURE_HEIGHT = 0.685;
const CAPITAL_HEIGHT = 0.7;
const TITLE_LINE_HEIGHT = 0.95;
/** Set solid, for a title whose every line is another size. */
const STACK_LINE_HEIGHT = 0.8;
/** The margin beside a story's words. */
const EDGE = 64;
const COLUMN = STORY_SIZE.width - EDGE * 2;

/** The largest `ratio` goes inside `width` by `height`. */
function contain(ratio: number, width: number, height: number): Size {
  return width / ratio <= height ? { width, height: width / ratio } : { width: height * ratio, height };
}

const centred = (left: number, top: number, { width, height }: Size) => ({ x: left + width / 2, y: top + height / 2, width, height });

/** A line's own start: its left edge, or the right one of the column it ends flush with when it reads from there. */
const startOf = (text: ImageText, left: number, width: number) => (text.rightToLeft ? left + width : left);

interface DateBlock extends Size {
  svg: string;
}

/** The day in large type, and its month, weekday and time one above the other beside it, just as tall. */
function dateBlock({ day, beside }: PictureWords, height: number, color: string): DateBlock {
  if (!day) return { svg: "", width: 0, height: 0 };
  const size = Math.round(height / FIGURE_HEIGHT);
  const spacing = 0.006;
  const line = wholeLine(day);
  const left = -Math.round(size * 0.03);
  const besideLeft = left + (line.width + [...line.text].length * (spacing - day.letterSpacing)) * size + Math.round(height * 0.09);
  const row = height / beside.length;
  const besideSize = Math.round((row / CAPITAL_HEIGHT) * 0.86);
  const lines = beside.map((text) => ({ text, line: wholeLine(text) }));
  return {
    svg: imageTextSvg(day, line.text, { x: left, top: 0, lineHeight: height, size, color, letterSpacing: spacing })
      + lines.map(({ text, line: { text: words } }, index) => imageTextSvg(text, words, { x: besideLeft, top: index * row, lineHeight: row, size: besideSize, color })).join(""),
    width: besideLeft + Math.max(0, ...lines.map(({ line: { width } }) => width)) * besideSize,
    height,
  };
}

const place = ({ svg }: DateBlock, x: number, y: number, scale = 1) => `<g transform="translate(${x} ${y}) scale(${scale})">${svg}</g>`;

interface TitleRoom extends Size {
  left: number;
  top: number;
  most: number;
  least: number;
  spill: number;
}

/** The title at one size, a hair above its place so its capitals line up with the date's figures. */
function plainTitle(title: ImageText, color: string, { left, top, raise = 0, ...room }: TitleRoom & { raise?: number }) {
  const set = setImageText(title, { ...room, lineHeight: TITLE_LINE_HEIGHT });
  return {
    ...set,
    svg: set.lines.map((line, index) => imageTextSvg(title, line.text, {
      x: startOf(title, left, room.width),
      top: top - raise * set.size + index * set.lineHeight,
      lineHeight: set.lineHeight,
      size: set.size,
      color,
    })).join(""),
  };
}

/** The title as wide as its column, every line at its own size; more words than that can be done with stay one size. */
function stackedTitle(title: ImageText, color: string, { left, width, height }: { left: number } & Size): { svg: (top: number) => string; height: number } {
  function plainLines() {
    const { lines, size, lineHeight } = setImageText(title, { width, height, most: 220, least: 44, lineHeight: 0.9, spill: 0.1 });
    return lines.map((line) => ({ ...line, size, lineHeight, gap: 0 }));
  }
  const lines = stackImageText(title, { width, height, lineHeight: STACK_LINE_HEIGHT })?.lines ?? plainLines();
  return {
    height: Math.round(lines.reduce((sum, { lineHeight, gap }) => sum + gap + lineHeight, 0)),
    svg: (top) => {
      let y = top;
      return lines.map((line) => {
        y += line.gap;
        const svg = imageTextSvg(title, line.text, { x: startOf(title, left, width), top: y, lineHeight: line.lineHeight, size: line.size, color });
        y += line.lineHeight;
        return svg;
      }).join("");
    },
  };
}

/** The Wat2Do mark, its right edge `right` from the picture's own. */
function mark(logo: string, color: string, picture: Size, right: number, top: number, height: number): string {
  const width = height * MARK_RATIO;
  return logo.replaceAll('fill="#fff"', `fill="${color}"`)
    .replace('width="713" height="509"', `x="${picture.width - right - width}" y="${top}" width="${width}" height="${height}"`);
}

/** The strip that says an event is cancelled: `width` across, around a point, a little turned. */
const STRIP_DEGREES = -5;
const STRIP_SHAPE = 0.25;
function strip(text: ImageText | null, { accent, ground }: PicturePalette, x: number, y: number, width: number): string {
  if (!text) return "";
  const line = wholeLine(text);
  const height = width * STRIP_SHAPE;
  const size = Math.min(height / 1.25, (width * 0.88) / line.width);
  const left = (line.width * size) / 2;
  return `<g transform="translate(${x} ${y}) rotate(${STRIP_DEGREES})"><rect x="${-width / 2}" y="${-height / 2}" width="${width}" height="${height}" fill="${accent}"/>`
    + `${imageTextSvg(text, line.text, { x: text.rightToLeft ? left : -left, top: -height / 2, lineHeight: height, size, color: ground })}</g>`;
}
/** The strip across a print, its ends hanging over the edges. */
const stripOver = (words: PictureWords, palette: PicturePalette, print: PrintPlace) =>
  strip(words.cancelled, palette, print.x, print.y, Math.min(print.width + 60 * print.scale, COLUMN + EDGE));

const FOOT = { size: 42, lineHeight: 53, width: 780, markHeight: 108 };

/** A story's last lines: where it is and who runs it, beside the mark. */
function foot({ foot: lines }: PictureWords, { ink }: PicturePalette, logo: string, top: number): string {
  return lines.map((text, index) => {
    const line = cutLine(text, FOOT.width / FOOT.size);
    return imageTextSvg(text, line.text, {
      x: startOf(text, EDGE, line.width * FOOT.size),
      top: top + index * FOOT.lineHeight,
      lineHeight: FOOT.lineHeight,
      size: FOOT.size,
      color: ink,
    });
  }).join("") + mark(logo, ink, STORY_SIZE, EDGE, top, FOOT.markHeight);
}

/** A title beside its date gets at least this size, if the date can make room for it. */
const BESIDE_LEAST = 60;
const DATE_SCALES = [1, 0.9, 0.8, 0.7, 0.6];

/** The date, and the title beside it. */
function besideDate(words: PictureWords, { accent, ink }: PicturePalette, top: number, height: number, most: number): string {
  const date = dateBlock(words, height, accent);
  const name = words.title;
  if (!name) return place(date, EDGE, top);
  const tries = DATE_SCALES.map((scale) => {
    const left = EDGE + date.width * scale + (date.width ? height * 0.24 : 0);
    return {
      scale,
      title: plainTitle(name, ink, { left, top, width: EDGE + COLUMN - left, height: height * 1.04, most, least: 44, spill: 0.1, raise: 0.02 }),
    };
  });
  const { scale, title } = tries.find((attempt) => attempt.title.size >= BESIDE_LEAST && !attempt.title.cut) ?? tries[tries.length - 1];
  return place(date, EDGE, top + (height * (1 - scale)) / 2, scale) + title.svg;
}

/** The date, and the title under it down to `bottom`, larger under a poster so wide that it leaves room. */
function underDate(words: PictureWords, { accent, ink }: PicturePalette, top: number, height: number, bottom: number): string {
  const date = dateBlock(words, height, accent);
  const titleTop = date.height ? top + date.height + 44 : top;
  const room = bottom - titleTop;
  return place(date, EDGE, top, Math.min(1, COLUMN / date.width))
    + (words.title ? plainTitle(words.title, ink, { left: EDGE, top: titleTop, width: COLUMN, height: room, most: Math.max(128, Math.round(room * 0.35)), least: 60, spill: 0.12, raise: 0.02 }).svg : "");
}

/** The poster as a print pinned to a wall of its own colour, the date and title under it. */
function printLook(words: PictureWords, palette: PicturePalette, logo: string, ratio: number, leansLeft: boolean): PictureLayout {
  const size = contain(ratio, 904, ratio > 0.65 ? 1090 : 1130);
  const top = 222;
  const end = top + size.height;
  const tall = size.height > 1000;
  const said = size.height < 760
    ? underDate(words, palette, end + 76, Math.min(400, 1640 - (end + 76) - 244), 1630)
    : besideDate(words, palette, end + (tall ? 72 : 96), tall ? 226 : 300, tall ? 124 : 150);
  const print = { ...centred((STORY_SIZE.width - size.width) / 2, top, size), degrees: leansLeft ? -2 : 2, border: 14, scale: 1 };
  return { print, words: said + foot(words, palette, logo, 1676) + stripOver(words, palette, print) };
}

/** The poster as large as the screen, its colours running on under the words. */
function posterLook(words: PictureWords, palette: PicturePalette, logo: string, ratio: number): PictureLayout {
  const size = contain(ratio, STORY_SIZE.width, 1350);
  const tall = size.height > 1090;
  const top = tall ? 118 : 210;
  const end = top + size.height;
  const said = size.height > 760
    ? besideDate(words, palette, end + (tall ? 34 : 60), tall ? 176 : 290, tall ? 92 : 132) + foot(words, palette, logo, tall ? 1716 : 1676)
    : underDate(words, palette, end + 30, Math.min(400, 1650 - (end + 30) - 244), 1640) + foot(words, palette, logo, 1690);
  return { wall: { ...size, top }, words: said + strip(words.cancelled, palette, STORY_SIZE.width / 2, top + size.height / 2, Math.min(size.width, COLUMN)) };
}

/** The title filling the screen, the date and a small print under it. */
function titleLook(words: PictureWords, palette: PicturePalette, logo: string, ratio: number | null): PictureLayout {
  const bottom = 1600;
  const dateHeight = ratio ? 300 : 400;
  const print = ratio ? contain(ratio, 400, 480) : null;
  // With no print to lie across, the strip leads.
  const stripWidth = 620;
  const top = words.cancelled && !print ? 236 + stripWidth * STRIP_SHAPE + 90 : 236;
  const title = words.title && stackedTitle(words.title, palette.ink, {
    left: EDGE,
    width: COLUMN,
    height: bottom - (print ? Math.max(print.height, dateHeight) + 90 : dateHeight + 80) - top,
  });
  const titleEnd = top + (title?.height ?? 0);
  // The date grows into what the title leaves, and then the print into what both do.
  const date = dateBlock(words, dateHeight, palette.accent);
  const dateScale = Math.max(0.72, Math.min(
    (bottom - titleEnd - 84) / dateHeight,
    (print ? COLUMN - Math.min(print.width, 430) - 50 : COLUMN) / date.width,
    print ? 1.5 : 1.75,
  ));
  const said = (title?.svg(top) ?? "") + place(date, EDGE, bottom - dateHeight * dateScale, dateScale) + foot(words, palette, logo, 1676);
  if (!print) return { words: said + strip(words.cancelled, palette, EDGE + stripWidth / 2, (236 + top - 90) / 2 + 20, stripWidth) };

  const scale = Math.min((COLUMN - date.width * dateScale - 56) / print.width, (bottom - titleEnd - 50) / print.height);
  const degrees = 4;
  const turn = (degrees * Math.PI) / 180;
  const [width, height] = [print.width * scale, print.height * scale];
  // Turned around its lower right corner, which stands where the column ends.
  const pinned = {
    x: EDGE + COLUMN - (width * Math.cos(turn) - height * Math.sin(turn)) / 2,
    y: bottom - (width * Math.sin(turn) + height * Math.cos(turn)) / 2,
    width,
    height,
    degrees,
    border: 10 * scale,
    scale,
  };
  return { print: pinned, words: said + stripOver(words, palette, pinned) };
}

/** Where a story's words and poster stand in `look`; without a poster, each is the one that needs none. */
export function layOutStory(look: EventStoryLook, words: PictureWords, palette: PicturePalette, logo: string, ratio: number | null, leansLeft: boolean): PictureLayout {
  if (!ratio || look === "title") return titleLook(words, palette, logo, ratio);
  return look === "poster" ? posterLook(words, palette, logo, ratio) : printLook(words, palette, logo, ratio, leansLeft);
}

/** Where a link preview's words and poster stand: the date over the title, beside a print. */
export function layOutLink(words: PictureWords, palette: PicturePalette, logo: string, ratio: number | null): PictureLayout {
  const { accent, ink } = palette;
  const left = 56;
  /** The title alone in a column of its own, half way down. */
  function centredTitle(width: number): string {
    const title = words.title && stackedTitle(words.title, ink, { left, width, height: 480 });
    return title?.svg((LINK_SIZE.height - title.height) / 2 - 14) ?? "";
  }
  if (!ratio) {
    const date = dateBlock(words, 236, accent);
    return {
      words: centredTitle(640)
        + place(date, 760, 72, Math.min(1, 392 / date.width))
        + strip(words.cancelled, palette, 948, 382, 360)
        + mark(logo, ink, LINK_SIZE, left, 452, 120),
    };
  }
  const size = contain(ratio, 560, 556);
  const printLeft = LINK_SIZE.width - size.width - 60;
  const room = printLeft - 100;
  const date = dateBlock(words, 268, accent);
  const print = { ...centred(printLeft, (LINK_SIZE.height - size.height) / 2, size), degrees: 3, border: 10, scale: 1 };
  const said = words.day
    ? place(date, left, left, Math.min(1, (room + 14) / date.width))
      + (words.title ? plainTitle(words.title, ink, { left, top: 362, width: room, height: 214, most: 104, least: 44, spill: 0.12 }).svg : "")
    : centredTitle(room);
  return { print, words: said + stripOver(words, palette, print) };
}
