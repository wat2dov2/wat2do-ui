import { loadImageFace, loadImageFonts, type ImageFontWeight } from "@/shared/services/imageFonts.server";
import { measureSvg, outlineSvg } from "@/shared/services/imageRenderer.server";
import { plainText } from "@/shared/utils/string";

/**
 * Text set for server-drawn images: broken into even lines, sized to fit, and
 * in a script Satoshi lacks (a Chinese or Arabic title) drawn with a face that
 * has it.
 *
 * satori measures text without the kerning it draws it with, and cannot draw
 * Arabic at all (it throws), so each line is shaped by resvg, which kerns,
 * joins and orders its letters, and placed in the template as its outlines.
 */

/** One line's outlines, as wide as their ink and `ImageTextBlock.bleed` taller than the line at each end. */
export interface ImageTextLine {
  text: string;
  src: string;
  width: number;
}

export interface ImageTextBlock {
  lines: ImageTextLine[];
  /** The height of each line, in pixels. */
  lineHeight: number;
  /** How far each line's picture reaches above and below its line, for the tails of its letters. */
  bleed: number;
  /** Whether the text reads from right to left, so its lines end flush right. */
  rightToLeft: boolean;
}

export interface ImageTextOptions {
  maxWidth: number;
  maxLines: number;
  /** The block's most height, when its lines share a fixed space. */
  maxHeight?: number;
  /** From the size it would like to the smallest it may shrink to; past that it is cut with "…". */
  fontSizes: readonly number[];
  /** As a share of the font size, as in CSS. */
  lineHeight: number;
  fontWeight: ImageFontWeight;
  /** In ems, as in CSS. */
  letterSpacing?: number;
  color: string;
  struckThrough?: boolean;
  /** How long to wait for a script's font; without it, only what Satoshi can write is set. */
  fontTimeoutMs: number;
  /** Told that a script's font could not be read, so its letters are missing. */
  onFontError: (error: unknown) => void;
}

/** The scripts resvg draws faithfully, and the Google font for each. It drops the vowel signs of Indic scripts, so those are left out. */
const SCRIPT_FONTS: readonly { script: RegExp; family: string }[] = [
  { script: /[\p{Script=Hiragana}\p{Script=Katakana}]/u, family: "Noto Sans JP" },
  { script: /\p{Script=Hangul}/u, family: "Noto Sans KR" },
  { script: /\p{Script=Han}/u, family: "Noto Sans SC" },
  { script: /\p{Script=Arabic}/u, family: "Noto Sans Arabic" },
  { script: /\p{Script=Hebrew}/u, family: "Noto Sans Hebrew" },
  { script: /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}]/u, family: "Noto Sans" },
];
const RIGHT_TO_LEFT = /[\p{Script=Arabic}\p{Script=Hebrew}]/u;
/** The least line height of those scripts; Arabic letters differ by the dots over and under them. */
const SCRIPT_LINE_HEIGHT = { arabic: 1.5, other: 1.2 };
/** Characters a line may break after without a space. */
const BREAKS_ANYWHERE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
/** Marks a line as reading from right to left, which resvg otherwise takes every line's punctuation and order not to. */
const asRightToLeft = (line: string) => `\u202b${line}\u202c`;
const ELLIPSIS = "…";
/** The dot between two facts, which a line break replaces. */
const SEPARATOR_AT_BREAK = /^· | ·$/gu;
/** How far a letter may reach past its line, in ems. */
const BLEED = 0.4;

const graphemes = (text: string) => [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map(({ segment }) => segment);

/** `text` as a picture can carry it: plain letters for styled ones ("𝗙𝗿𝗲𝗲"), no emoji, and nothing no face here can draw. */
async function drawableText(text: string, withScripts: boolean): Promise<{ text: string; scriptFamilies: string[] }> {
  const face = await loadImageFace(400);
  const families = new Set<string>();
  let drawable = "";
  const plain = plainText(text).normalize("NFKC");
  for (const grapheme of graphemes(plain)) {
    if ([...grapheme].every((character) => /\s/u.test(character) || face.charToGlyphIndex(character) > 0)) {
      drawable += grapheme;
      continue;
    }
    const font = withScripts ? SCRIPT_FONTS.find(({ script }) => script.test(grapheme)) : undefined;
    if (font) families.add(font.family);
    drawable += font ? grapheme : " ";
  }
  const left = drawable.replace(/\s+/gu, " ").trim();
  // What is left of an address or name that lost most of its letters ("1 (37 42 B1)") says nothing by itself.
  const letters = (value: string) => value.match(/\p{L}/gu)?.length ?? 0;
  return { text: letters(left) < letters(plain) / 2 ? "" : left, scriptFamilies: [...families] };
}

const scriptFonts = new Map<string, Promise<Buffer>>();

/** `family`'s glyphs for `text`, as TrueType, which Google Fonts serves to a client that names no newer format. */
function loadScriptFont(family: string, weight: ImageFontWeight, text: string, timeoutMs: number): Promise<Buffer> {
  const url = `https://fonts.googleapis.com/css2?family=${family.replaceAll(" ", "+")}:wght@${weight}&text=${encodeURIComponent([...new Set(text)].sort().join(""))}`;
  let font = scriptFonts.get(url);
  if (!font) {
    font = (async () => {
      const signal = AbortSignal.timeout(timeoutMs);
      const stylesheet = await fetch(url, { signal });
      const source = /src: url\(([^)]+)\) format\('truetype'\)/.exec(await stylesheet.text())?.[1];
      if (!source) throw new Error(`${family} is not available for image text: HTTP ${stylesheet.status}`);
      const file = await fetch(source, { signal });
      if (!file.ok) throw new Error(`${family} could not be read for image text: HTTP ${file.status}`);
      return Buffer.from(await file.arrayBuffer());
    })().catch((error: unknown) => {
      scriptFonts.delete(url);
      throw error;
    });
    scriptFonts.set(url, font);
  }
  return font;
}

/** A piece of a line that is never broken; a `spaced` one follows a space. */
interface Piece {
  text: string;
  spaced: boolean;
}

function breakable(text: string): Piece[] {
  return text.split(" ").flatMap((word) => {
    const pieces: string[] = [];
    let previous = "";
    for (const grapheme of graphemes(word)) {
      // Letters stay with the word before them, and closing punctuation never starts a line.
      const joins = pieces.length > 0 && ((!BREAKS_ANYWHERE.test(grapheme) && !BREAKS_ANYWHERE.test(previous)) || /^\p{P}/u.test(grapheme));
      if (joins) pieces[pieces.length - 1] += grapheme;
      else pieces.push(grapheme);
      previous = grapheme;
    }
    return pieces.map((piece, index) => ({ text: piece, spaced: index === 0 }));
  });
}

type Measure = (text: string) => number;

function wrap(pieces: readonly Piece[], room: number, widthOf: Measure): string[] {
  const lines: string[] = [];
  for (const piece of pieces) {
    const last = lines.at(-1);
    const joined = last === undefined ? null : `${last}${piece.spaced ? " " : ""}${piece.text}`;
    if (joined !== null && widthOf(joined) <= room) lines[lines.length - 1] = joined;
    else lines.push(piece.text);
  }
  return lines;
}

/** As few lines as `room` allows, broken where they come out evenest, so none is left with one short word. */
function wrapEvenly(pieces: readonly Piece[], room: number, widthOf: Measure): string[] {
  const count = wrap(pieces, room, widthOf).length;
  let narrow = 0;
  let wide = room;
  for (let step = 0; step < 12; step += 1) {
    const middle = (narrow + wide) / 2;
    if (wrap(pieces, middle, widthOf).length <= count && pieces.every((piece) => widthOf(piece.text) <= middle)) wide = middle;
    else narrow = middle;
  }
  return wrap(pieces, wide, widthOf);
}

/** At most `count` lines, a word wider than the line broken where it must be, the last ending in "…" when more is left. */
function wrapAndCut(pieces: readonly Piece[], room: number, count: number, widthOf: Measure): string[] {
  const lines = wrap(pieces.flatMap((piece) => widthOf(piece.text) <= room ? [piece]
    : graphemes(piece.text).map((grapheme, index) => ({ text: grapheme, spaced: piece.spaced && index === 0 }))), room, widthOf);
  if (lines.length <= count) return lines;
  const last = graphemes(lines[count - 1]);
  while (last.length > 1 && widthOf(`${last.join("")}${ELLIPSIS}`) > room) last.pop();
  return [...lines.slice(0, count - 1), `${last.join("").replace(/[\s,.;:!?&-]+$/u, "")}${ELLIPSIS}`];
}

/**
 * Set `text` in the largest of `fontSizes` whose lines fit, cut at the smallest
 * when even that does not, or null when nothing of it can be drawn.
 */
export async function setImageText(text: string, options: ImageTextOptions): Promise<ImageTextBlock | null> {
  const { maxWidth, maxLines, maxHeight = Infinity, fontSizes, fontWeight, color } = options;
  let { text: drawable, scriptFamilies } = await drawableText(text, true);
  let scriptFontData: Buffer[] = [];
  try {
    scriptFontData = await Promise.all(scriptFamilies.map((family) => loadScriptFont(family, fontWeight, `${drawable}${ELLIPSIS}`, options.fontTimeoutMs)));
  } catch (error) {
    options.onFontError(error);
    ({ text: drawable, scriptFamilies } = await drawableText(text, false));
  }
  if (!drawable) return null;
  const scripted = scriptFamilies.length > 0;
  const lineHeight = !scripted ? options.lineHeight
    : Math.max(options.lineHeight, scriptFamilies.includes("Noto Sans Arabic") ? SCRIPT_LINE_HEIGHT.arabic : SCRIPT_LINE_HEIGHT.other);
  const letterSpacing = scripted ? 0 : options.letterSpacing ?? 0;

  // Widths in ems. A script's own letters are estimated here and measured once drawn.
  const face = await loadImageFace(fontWeight);
  const widthOf: Measure = (value) => graphemes(value).reduce((sum, grapheme) => sum + (
    !scripted ? face.getAdvanceWidth(grapheme, 100) / 100 + letterSpacing
      : /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}\p{Script=Hangul}]/u.test(grapheme) ? 1
        : grapheme === " " ? 0.26 : 0.64), 0);

  const pieces = breakable(drawable);
  const fits = (size: number) => pieces.every((piece) => widthOf(piece.text) * size <= maxWidth)
    && wrap(pieces, maxWidth / size, widthOf).length <= Math.min(maxLines, Math.floor(maxHeight / (size * lineHeight)));
  const chosen = fontSizes.find(fits);
  const wanted = chosen ?? fontSizes[fontSizes.length - 1];
  const lines = (chosen
    ? wrapEvenly(pieces, maxWidth / wanted, widthOf)
    : wrapAndCut(pieces, maxWidth / wanted, Math.max(1, Math.min(maxLines, Math.floor(maxHeight / (wanted * lineHeight)))), widthOf)
  ).map((line) => line.replace(SEPARATOR_AT_BREAK, ""));

  const rightToLeft = RIGHT_TO_LEFT.test(graphemes(drawable).find((grapheme) => /\p{L}/u.test(grapheme)) ?? "");
  const fonts = scripted ? scriptFontData : (await loadImageFonts()).map((font) => font.data);
  const family = (scripted ? scriptFamilies : ["Satoshi"]).map((name) => `'${name}'`).join(", ");
  const frame = (line: string, size: number, x: number, y: number, width: number, height: number) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><text x="${x}" y="${y}" font-family="${family}" font-size="${size}" font-weight="${fontWeight}" letter-spacing="${letterSpacing * size}" fill="${color}"${options.struckThrough ? ' text-decoration="line-through"' : ""}>${(rightToLeft ? asRightToLeft(line) : line).replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</text></svg>`;

  const inks = await Promise.all(lines.map(async (line) => await measureSvg(frame(line, wanted, 0, wanted, maxWidth, wanted * 2), fonts) ?? { x: 0, width: maxWidth }));
  // Where the estimate fell short of the real letters, the block shrinks to its width.
  const scale = Math.min(1, ...inks.map((ink) => maxWidth / ink.width));
  const size = wanted * scale;
  const bleed = Math.ceil(size * BLEED);
  const height = Math.round(size * lineHeight);
  // Where CSS puts the baseline for faces with these ascents and descents.
  const baseline = bleed + size * (lineHeight / 2 + 0.385);
  return {
    lineHeight: height,
    bleed,
    rightToLeft,
    lines: await Promise.all(lines.map(async (line, index) => {
      const width = Math.ceil(inks[index].width * scale);
      const outlines = await outlineSvg(frame(line, size, -inks[index].x * scale, baseline, width, height + bleed * 2), fonts);
      return { text: line, width, src: `data:image/svg+xml;base64,${Buffer.from(outlines).toString("base64")}` };
    })),
  };
}
