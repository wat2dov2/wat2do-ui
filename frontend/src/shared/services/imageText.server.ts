import { randomUUID } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { loadDisplayFace, loadImageFace, type ImageFontWeight } from "@/shared/services/imageFonts.server";
import { plainText } from "@/shared/utils/string";

/**
 * Text for pictures drawn as SVG: measured, broken into even lines and sized to
 * fit, in our own faces, with a matching one of Google's for a script they lack
 * (a Hindi, Arabic or Korean title).
 *
 * sharp draws SVG text with Pango, which joins, orders and stacks the letters
 * of every script. It finds fonts only through fontconfig, which must be told
 * where ours are, on a Mac too, before the first text is drawn.
 */
process.env.PANGOCAIRO_BACKEND = "fontconfig";
process.env.FONTCONFIG_FILE = path.join(process.cwd(), "public", "fonts", "slides", "fonts.conf");

type Face = Awaited<ReturnType<typeof loadImageFace>>;

/** A face text is set in, and the weight of the one that stands in for it in other scripts. */
export interface ImageTextFace {
  family: string;
  weight: number;
  scriptWeight: number;
  /** In ems, as in CSS. */
  letterSpacing: number;
  load: () => Promise<Face>;
}

/** The narrow, heavy face of a shared picture's title and date. */
export const DISPLAY_FACE: ImageTextFace = { family: "Bricolage Grotesque", weight: 800, scriptWeight: 900, letterSpacing: -0.008, load: loadDisplayFace };

export function satoshiFace(weight: ImageFontWeight): ImageTextFace {
  return { family: "Satoshi", weight, scriptWeight: weight, letterSpacing: 0, load: () => loadImageFace(weight) };
}

/** The scripts whose Google font is "Noto Sans" and their name, read whole: their letters change shape beside each other. */
const JOINED_SCRIPTS = ["Arabic", "Hebrew", "Devanagari", "Bengali", "Gurmukhi", "Gujarati", "Tamil", "Telugu", "Kannada", "Malayalam", "Sinhala", "Thai", "Armenian", "Georgian", "Ethiopic"];
interface ScriptFont {
  script: RegExp;
  family: string;
  /** Too large to read whole, so only the text's own characters are. */
  subset?: boolean;
  /** The least line height its letters need, in ems. */
  lineHeight: number;
}
const SCRIPT_FONTS: readonly ScriptFont[] = [
  { script: /[\p{Script=Hiragana}\p{Script=Katakana}]/u, family: "Noto Sans JP", subset: true, lineHeight: 1.04 },
  { script: /\p{Script=Hangul}/u, family: "Noto Sans KR", subset: true, lineHeight: 1.04 },
  { script: /\p{Script=Han}/u, family: "Noto Sans SC", subset: true, lineHeight: 1.04 },
  ...JOINED_SCRIPTS.map((name) => ({ script: new RegExp(`\\p{Script=${name}}`, "u"), family: `Noto Sans ${name}`, lineHeight: 1.24 })),
  { script: /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}]/u, family: "Noto Sans", lineHeight: 0 },
];
const RIGHT_TO_LEFT = /[\p{Script=Arabic}\p{Script=Hebrew}]/u;
/** Written without spaces, so a line may break between any two words of it. */
const UNSPACED = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}\p{Script=Thai}]/u;
const ELLIPSIS = "…";
/** The size text is measured at. */
const EM = 100;

const segments = (text: string, granularity: "grapheme" | "word") => [...new Intl.Segmenter(undefined, { granularity }).segment(text)].map(({ segment }) => segment);
const escapeXml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");

/** `text` as a picture can carry it: plain letters for styled ones ("𝗙𝗿𝗲𝗲"), no emoji, and nothing no font here can draw. */
function drawableText(text: string, face: Face, withScripts: boolean): { text: string; scripts: ScriptFont[] } {
  const scripts = new Set<ScriptFont>();
  let drawable = "";
  const plain = plainText(text).normalize("NFKC");
  for (const grapheme of segments(plain, "grapheme")) {
    if ([...grapheme].every((character) => /\s/u.test(character) || face.charToGlyphIndex(character) > 0)) {
      drawable += grapheme;
      continue;
    }
    const font = withScripts ? SCRIPT_FONTS.find(({ script }) => script.test(grapheme)) : undefined;
    if (font) scripts.add(font);
    drawable += font ? grapheme : " ";
  }
  const left = drawable.replace(/\s+/gu, " ").trim();
  // What is left of an address or name that lost most of its letters ("1 (37 42 B1)") says nothing by itself.
  const letters = (value: string) => value.match(/\p{L}/gu)?.length ?? 0;
  return { text: letters(left) < letters(plain) / 2 ? "" : left, scripts: [...scripts] };
}

/** How wide the ink of `text` comes out with Pango, in ems. */
async function inkWidth(text: string, families: readonly string[], weight: number): Promise<number> {
  const markup = `<span font_family="${families.join(", ")}" font_weight="${weight}" size="${EM * 1024}">${escapeXml(text)}</span>`;
  const { info } = await sharp({ text: { text: markup, dpi: 72, rgba: true } }).raw().toBuffer({ resolveWithObject: true });
  return info.width / EM;
}

const PROOF = "Wat2Do";
const facesFound = new Map<string, Promise<void>>();
/**
 * Fails unless Pango draws with `face` itself. Where it finds no font it draws
 * nothing, or another face, and says so nowhere: a picture without its words
 * would be stored as a good one.
 */
function requireFace(face: ImageTextFace, font: Face): Promise<void> {
  const name = `${face.family} ${face.weight}`;
  let found = facesFound.get(name);
  if (!found) {
    found = inkWidth(PROOF, [face.family], face.weight).then((width) => {
      const expected = font.getAdvanceWidth(PROOF, 1);
      if (Math.abs(width - expected) > expected * 0.05) throw new Error(`Image text is not drawn in ${name}: ${width} ems wide, not ${expected}`);
    }).catch((error: unknown) => {
      facesFound.delete(name);
      throw error;
    });
    facesFound.set(name, found);
  }
  return found;
}

let fontFolder: Promise<string> | null = null;
const scriptFonts = new Map<string, Promise<void>>();

/** Gives Pango `font` as TrueType, which Google Fonts serves to a client that names no newer format. */
function provideScriptFont(font: ScriptFont, weight: number, text: string, timeoutMs: number): Promise<void> {
  const characters = font.subset ? `&text=${encodeURIComponent([...new Set(text)].sort().join(""))}` : "";
  const url = `https://fonts.googleapis.com/css2?family=${font.family.replaceAll(" ", "+")}:wght@${weight}${characters}`;
  let provided = scriptFonts.get(url);
  if (!provided) {
    provided = (async () => {
      const signal = AbortSignal.timeout(timeoutMs);
      const stylesheet = await fetch(url, { signal });
      const source = /src: url\(([^)]+)\) format\('truetype'\)/.exec(await stylesheet.text())?.[1];
      if (!source) throw new Error(`${font.family} is not available for image text: HTTP ${stylesheet.status}`);
      const file = await fetch(source, { signal });
      if (!file.ok) throw new Error(`${font.family} could not be read for image text: HTTP ${file.status}`);
      fontFolder ??= mkdtemp(path.join(tmpdir(), "image-fonts-"));
      const fontfile = path.join(await fontFolder, `${randomUUID()}.ttf`);
      await writeFile(fontfile, Buffer.from(await file.arrayBuffer()));
      // Drawing anything with a font file adds it to the fonts all later text may use.
      await sharp({ text: { text: "a", fontfile, rgba: true } }).png().toBuffer();
    })().catch((error: unknown) => {
      scriptFonts.delete(url);
      throw error;
    });
    scriptFonts.set(url, provided);
  }
  return provided;
}

/** A piece of text that is never broken; a `spaced` one follows a space. */
interface Piece {
  text: string;
  spaced: boolean;
  /** In ems. */
  width: number;
}

/** A line of text, and its width in ems. */
export interface ImageTextLine {
  text: string;
  width: number;
}

/** Text ready to be set. */
export interface ImageText {
  face: ImageTextFace;
  pieces: Piece[];
  space: number;
  ellipsis: number;
  /** The least line height its letters need, in ems; 0 for our own faces, which each layout knows. */
  lineHeight: number;
  /** How far below a line's middle its baseline stands, in ems, where CSS puts it. */
  baseline: number;
  rightToLeft: boolean;
  /** The faces it is drawn with and their weight. */
  families: string;
  weight: number;
  letterSpacing: number;
}

function unbroken(text: string): Omit<Piece, "width">[] {
  return text.split(" ").flatMap((word) => {
    if (!UNSPACED.test(word)) return [{ text: word, spaced: true }];
    const pieces: string[] = [];
    for (const segment of segments(word, "word")) {
      const last = pieces.at(-1);
      // Letters of other scripts stay together, opening punctuation with what it opens and closing with what it closes.
      const joins = last !== undefined && (/^[\p{Pe}\p{Pf}\p{Po}]/u.test(segment) || /[\p{Ps}\p{Pi}]$/u.test(last) || (!UNSPACED.test(segment) && !UNSPACED.test(last)));
      if (joins) pieces[pieces.length - 1] += segment;
      else pieces.push(segment);
    }
    return pieces.map((piece, index) => ({ text: piece, spaced: index === 0 }));
  });
}

export interface ImageTextSource {
  /** How long to wait for a script's font; without it, only what our own face can write is set. */
  fontTimeoutMs: number;
  /** Told that a script's font could not be read, so its letters are missing. */
  onFontError: (error: unknown) => void;
}

/** `text` measured in `face`, or null when nothing of it can be drawn. */
export async function prepareImageText(text: string, face: ImageTextFace, { fontTimeoutMs, onFontError }: ImageTextSource): Promise<ImageText | null> {
  const font = await face.load();
  await requireFace(face, font);
  let drawable = drawableText(text, font, true);
  try {
    await Promise.all(drawable.scripts.map((script) => provideScriptFont(script, face.scriptWeight, `${drawable.text}${ELLIPSIS}`, fontTimeoutMs)));
  } catch (error) {
    onFontError(error);
    drawable = drawableText(text, font, false);
  }
  if (!drawable.text) return null;

  const scripted = drawable.scripts.length > 0;
  const letterSpacing = scripted ? 0 : face.letterSpacing;
  const weight = scripted ? face.scriptWeight : face.weight;
  const families = [face.family, ...drawable.scripts.map(({ family }) => family)];
  const advance = (value: string) => font.getAdvanceWidth(value, EM) / EM + [...value].length * letterSpacing;
  // Only Pango knows how wide joined letters come out; it gives the width of their ink, a little less than their advance.
  const widthOf = async (value: string) => (scripted ? await inkWidth(value, families, weight) + 0.05 : advance(value));
  return {
    face,
    pieces: await Promise.all(unbroken(drawable.text).map(async (piece) => ({ ...piece, width: await widthOf(piece.text) }))),
    space: advance(" "),
    ellipsis: advance(ELLIPSIS),
    lineHeight: Math.max(0, ...drawable.scripts.map(({ lineHeight }) => lineHeight)),
    baseline: (font.ascender + font.descender) / 2 / font.unitsPerEm,
    rightToLeft: RIGHT_TO_LEFT.test(/\p{L}/u.exec(drawable.text)?.[0] ?? ""),
    families: families.map((family) => `'${family}'`).join(", "),
    weight,
    letterSpacing,
  };
}

function toLine({ space }: ImageText, pieces: readonly Piece[]): ImageTextLine {
  return pieces.reduce((line, piece, index) => {
    const gap = index > 0 && piece.spaced;
    return { text: `${line.text}${gap ? " " : ""}${piece.text}`, width: line.width + (gap ? space : 0) + piece.width };
  }, { text: "", width: 0 });
}

/** All of `text` on one line. */
export const wholeLine = (text: ImageText) => toLine(text, text.pieces);

/** `text` on one line of at most `room` ems: whole, or cut with "…". */
export function cutLine(text: ImageText, room: number): ImageTextLine {
  const whole = wholeLine(text);
  if (whole.width <= room) return whole;
  let kept = text.pieces.length - 1;
  while (kept > 0 && toLine(text, text.pieces.slice(0, kept)).width + text.ellipsis > room) kept -= 1;
  const before = toLine(text, text.pieces.slice(0, kept));
  const next = text.pieces[kept];
  const letters = segments(next.text, "grapheme");
  // A part of a word is taken to be as wide as its share of the letters.
  const share = (room - before.width - (kept > 0 && next.spaced ? text.space : 0) - text.ellipsis) / next.width;
  const part = letters.slice(0, Math.max(kept > 0 ? 0 : 1, Math.floor(letters.length * share))).join("");
  const words = `${before.text}${part && kept > 0 && next.spaced ? " " : ""}${part}`.replace(/[\s\p{P}]+$/u, "");
  return { text: `${words}${ELLIPSIS}`, width: Math.min(room, before.width + next.width * Math.max(0, share) + text.ellipsis) };
}

/**
 * `text` in as few lines of at most `room` ems as it needs, broken where they
 * come out evenest, as CSS's `text-wrap: balance` breaks it; null when a word
 * is wider than that.
 */
function balancedLines(text: ImageText, room: number): ImageTextLine[] | null {
  const { pieces } = text;
  if (pieces.some((piece) => piece.width > room)) return null;
  let count = 0;
  for (let start = 0; start < pieces.length; count += 1) {
    let end = start + 1;
    while (end < pieces.length && toLine(text, pieces.slice(start, end + 1)).width <= room) end += 1;
    start = end;
  }
  const even = wholeLine(text).width / count;
  // The best way to set the pieces from each one on, in each number of lines.
  const best = new Map<string, { cost: number; lines: ImageTextLine[] } | null>();
  function from(start: number, lines: number): { cost: number; lines: ImageTextLine[] } | null {
    if (start === pieces.length) return lines === 0 ? { cost: 0, lines: [] } : null;
    if (lines === 0) return null;
    const key = `${start} ${lines}`;
    const known = best.get(key);
    if (known !== undefined) return known;
    let winner: { cost: number; lines: ImageTextLine[] } | null = null;
    for (let end = start + 1; end <= pieces.length; end += 1) {
      const line = toLine(text, pieces.slice(start, end));
      if (line.width > room) break;
      const rest = from(end, lines - 1);
      const cost = rest && rest.cost + (line.width - even) ** 2;
      if (rest && cost !== null && (!winner || cost < winner.cost)) winner = { cost, lines: [line, ...rest.lines] };
    }
    best.set(key, winner);
    return winner;
  }
  return from(0, count)?.lines ?? null;
}

/** Text set at one size, in lines of the same height. */
export interface SetImageText {
  lines: ImageTextLine[];
  size: number;
  /** In pixels. */
  lineHeight: number;
  /** Whether words were left out. */
  cut: boolean;
}

interface ImageTextRoom {
  width: number;
  height: number;
  /** The largest and smallest size it may take. */
  most: number;
  least: number;
  /** In ems. */
  lineHeight: number;
  /** How far past `height` it may reach, in ems, where only the tails of its letters do. */
  spill: number;
}
const SIZE_STEP = 2;

/** `text` as large as its room allows, cut with "…" when even its smallest size is too large. */
export function setImageText(text: ImageText, { width, height, most, least, lineHeight, spill }: ImageTextRoom): SetImageText {
  const heightAt = (size: number) => Math.floor(Math.max(lineHeight, text.lineHeight) * size);
  for (let size = most; size >= least; size -= SIZE_STEP) {
    const lines = balancedLines(text, (width + 1) / size);
    if (lines && lines.length * heightAt(size) <= height + spill * size) return { lines, size, lineHeight: heightAt(size), cut: false };
  }
  const count = Math.max(1, Math.floor((height + spill * least) / heightAt(least)));
  const lines: ImageTextLine[] = [];
  let rest = text.pieces;
  while (rest.length > 0 && lines.length < count) {
    let end = lines.length === count - 1 ? rest.length : 1;
    while (end < rest.length && toLine(text, rest.slice(0, end + 1)).width <= width / least) end += 1;
    lines.push(cutLine({ ...text, pieces: rest.slice(0, end) }, width / least));
    rest = rest.slice(end);
  }
  return { lines, size: least, lineHeight: heightAt(least), cut: true };
}

/** Small words that would shout if they had a line of their own, or hang at the end of one. */
const SMALL_WORDS = "the|a|an|of|and|de|la|le|les|du|des|in|for|à|et|with|&|vs\\.?";
const ALONE = new RegExp(`^(?:${SMALL_WORDS})(?: (?:${SMALL_WORDS}))?$`, "iu");
const HANGING = new RegExp(` (?:${SMALL_WORDS})$`, "iu");
/** Every way to break more pieces than this is too many to try. */
const STACKED_PIECES = 12;
const STACKED_MOST = 640;
const STACKED_LEAST = 70;

export interface StackedImageText {
  lines: (ImageTextLine & { size: number; lineHeight: number })[];
  height: number;
}

/**
 * `text` as a poster sets a title: every line is as wide as its room, so short
 * ones come out huge. The breaks are the ones that fill `height` best without
 * a small word shouting. Null for more words than can be tried.
 */
export function stackImageText(text: ImageText, { width, height, lineHeight }: { width: number; height: number; lineHeight: number }): StackedImageText | null {
  const { pieces } = text;
  if (pieces.length > STACKED_PIECES) return null;
  const leading = Math.max(lineHeight, text.lineHeight);
  let best: { flaws: number; lines: ImageTextLine[]; sizes: number[]; height: number } | null = null;
  for (let breaks = 0; breaks < 1 << (pieces.length - 1); breaks += 1) {
    const lines: ImageTextLine[] = [];
    for (let start = 0, end = 1; end <= pieces.length; end += 1) {
      if (end < pieces.length && !((breaks >> (end - 1)) & 1)) continue;
      lines.push(toLine(text, pieces.slice(start, end)));
      start = end;
    }
    const sizes = lines.map((line) => Math.min(STACKED_MOST, width / line.width));
    const total = sizes.reduce((sum, size) => sum + size * leading, 0);
    const flaws = (total > height ? (total - height) * 4 : height - total)
      + Math.max(0, STACKED_LEAST - Math.min(...sizes)) * 20
      + lines.reduce((sum, line) => sum + (ALONE.test(line.text) ? 600 : HANGING.test(line.text) ? 160 : 0), 0);
    if (!best || flaws < best.flaws) best = { flaws, lines, sizes, height: total };
  }
  if (!best) return null;
  const { lines, sizes, height: total } = best;
  const scale = Math.min(1, height / total);
  return {
    lines: lines.map((line, index) => ({ ...line, size: sizes[index] * scale, lineHeight: sizes[index] * scale * leading })),
    height: total * scale,
  };
}

export interface ImageTextPlace {
  /** The line's left edge, or its right one when its text reads from there. */
  x: number;
  top: number;
  lineHeight: number;
  size: number;
  color: string;
  /** In ems, when not the face's own. */
  letterSpacing?: number;
}

/** A Mac's browser, where these pictures are designed, spreads the ink of its letters by a hair, in pixels; Pango does not. */
const INK_SPREAD = 0.9;

/** One line of `text` as an SVG element. */
export function imageTextSvg(text: ImageText, line: string, { x, top, lineHeight, size, color, letterSpacing = text.letterSpacing }: ImageTextPlace): string {
  const baseline = top + lineHeight / 2 + text.baseline * size;
  return `<text x="${x.toFixed(2)}" y="${baseline.toFixed(2)}"${text.rightToLeft ? ' direction="rtl"' : ""} font-family="${text.families}" font-weight="${text.weight}" font-size="${size.toFixed(2)}" letter-spacing="${(letterSpacing * size).toFixed(3)}" fill="${color}" stroke="${color}" stroke-width="${INK_SPREAD}">${escapeXml(line)}</text>`;
}
