import path from "node:path";
import sharp from "sharp";
import { loadDisplayFace, loadImageFace, parseFace, type ImageFontWeight } from "@/shared/services/imageFonts.server";
import { plainText } from "@/shared/utils/string";

/**
 * Text for pictures drawn as SVG: measured, broken into even lines and sized to
 * fit, in our own faces, and in Google's Noto Sans for a script they lack.
 *
 * Letters are drawn as the outlines their font gives, so they need no font
 * where the picture is drawn. Only a script whose letters change shape, order
 * or place beside each other (Arabic, Hindi, Thai) is written as SVG text,
 * which sharp draws with Pango. Pango looks for fonts once in each thread that
 * draws and never learns of a later one, so all of its fonts are packaged and
 * fontconfig is told where they are, on a Mac too, before the first is drawn.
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

interface ScriptFont {
  script: RegExp;
  family: string;
  /** Whether its letters change beside each other, so that Pango draws them, in the packaged font. */
  joined: boolean;
  /** The least line height its letters need, in ems. */
  lineHeight: number;
}
/** The scripts packaged beside our own faces, as `NotoSans<script>-900.ttf`. */
export const JOINED_SCRIPTS = ["Arabic", "Hebrew", "Devanagari", "Bengali", "Gurmukhi", "Gujarati", "Tamil", "Telugu", "Kannada", "Malayalam", "Sinhala", "Thai"] as const;
const SCRIPT_FONTS: readonly ScriptFont[] = [
  ...JOINED_SCRIPTS.map((name) => ({ script: new RegExp(`\\p{Script=${name}}`, "u"), family: `Noto Sans ${name}`, joined: true, lineHeight: 1.24 })),
  { script: /[\p{Script=Hiragana}\p{Script=Katakana}]/u, family: "Noto Sans JP", joined: false, lineHeight: 1.04 },
  { script: /\p{Script=Hangul}/u, family: "Noto Sans KR", joined: false, lineHeight: 1.04 },
  { script: /\p{Script=Han}/u, family: "Noto Sans SC", joined: false, lineHeight: 1.04 },
  ...["Armenian", "Georgian", "Ethiopic"].map((name) => ({ script: new RegExp(`\\p{Script=${name}}`, "u"), family: `Noto Sans ${name}`, joined: false, lineHeight: 1.24 })),
  { script: /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}]/u, family: "Noto Sans", joined: false, lineHeight: 0 },
];
const PACKAGED_FONTS = SCRIPT_FONTS.filter(({ joined }) => joined);
const RIGHT_TO_LEFT = /[\p{Script=Arabic}\p{Script=Hebrew}]/u;
/** Written without spaces, so a line may break between any two words of it. */
const UNSPACED = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}\p{Script=Thai}]/u;
const ELLIPSIS = "…";
/** The size text is measured at. */
const EM = 100;

const segments = (text: string, granularity: "grapheme" | "word") => [...new Intl.Segmenter(undefined, { granularity }).segment(text)].map(({ segment }) => segment);
const escapeXml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
const has = (face: Face, grapheme: string) => [...grapheme].every((character) => face.charToGlyphIndex(character) > 0);

/** `text` as a picture can carry it: plain letters for styled ones ("𝗙𝗿𝗲𝗲"), no emoji, and nothing that neither `face` nor one of `fonts` can draw. */
function drawableText(text: string, face: Face, fonts: readonly ScriptFont[]): { text: string; scripts: ScriptFont[] } {
  const scripts = new Set<ScriptFont>();
  let drawable = "";
  const plain = plainText(text).normalize("NFKC");
  for (const grapheme of segments(plain, "grapheme")) {
    if (/^\s+$/u.test(grapheme) || has(face, grapheme)) {
      drawable += grapheme;
      continue;
    }
    const font = fonts.find(({ script }) => script.test(grapheme));
    if (font) scripts.add(font);
    drawable += font ? grapheme : " ";
  }
  const left = drawable.replace(/\s+/gu, " ").trim();
  // What is left of an address or name that lost most of its letters ("1 (37 42 B1)") says nothing by itself.
  const letters = (value: string) => value.match(/\p{L}/gu)?.length ?? 0;
  return { text: letters(left) < letters(plain) / 2 ? "" : left, scripts: [...scripts] };
}

/** Where a letter's ink is, in ems: across from its line's start, and from the baseline down. */
interface Ink {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** How text is measured, in ems, and drawn as SVG with its pen starting at `x` on the baseline. */
interface Hand {
  widthOf: (value: string) => Promise<number> | number;
  /** How far apart `word` and the next one stand. */
  spaceAfter: (word: string) => Promise<number> | number;
  /** The ink of a line's letters; none for a script whose own line height leaves them room. */
  inkOf: (value: string) => Ink[];
  draw: (value: string, place: { x: number; baseline: number; size: number; letterSpacing: number }) => string;
}

/** Draws each letter as the outline the first of `faces` that has it gives. */
function outlineHand(faces: readonly Face[], ownSpacing: number): Hand {
  function runsOf(value: string): { face: Face; text: string }[] {
    const runs: { face: Face; text: string }[] = [];
    for (const grapheme of segments(value, "grapheme")) {
      const face = faces.find((candidate) => has(candidate, grapheme)) ?? faces[0];
      const last = runs.at(-1);
      if (last?.face === face) last.text += grapheme;
      else runs.push({ face, text: grapheme });
    }
    return runs;
  }
  const advance = ({ face, text }: { face: Face; text: string }, letterSpacing: number) => face.getAdvanceWidth(text, EM, { letterSpacing }) / EM;
  const widthOf = (value: string) => runsOf(value).reduce((width, run) => width + advance(run, ownSpacing), 0);
  return {
    widthOf,
    spaceAfter: () => widthOf(" "),
    inkOf(value) {
      let pen = 0;
      return segments(value, "grapheme").map((letter) => {
        const [run] = runsOf(letter);
        // Letters turn at a point of their outline, so its points reach as far as it does.
        const points = run.face.getPath(letter, pen, 0, 1).commands.filter((command) => command.type !== "Z");
        const across = points.map(({ x }) => x);
        const down = points.map(({ y }) => y);
        pen += advance(run, ownSpacing);
        return { left: Math.min(...across), right: Math.max(...across), top: Math.min(...down), bottom: Math.max(...down) };
      });
    },
    draw(value, { x, baseline, size, letterSpacing }) {
      let pen = x;
      const outlines = runsOf(value).map((run) => {
        const outline = run.face.getPath(run.text, pen, baseline, size, { letterSpacing }).toPathData(2);
        pen += advance(run, letterSpacing) * size;
        return outline;
      });
      return `<path d="${outlines.join("")}"/>`;
    },
  };
}

/** How wide the ink of `text` comes out with Pango, in ems. */
async function inkWidth(text: string, families: readonly string[], weight: number): Promise<number> {
  const markup = `<span font_family="${families.join(", ")}" font_weight="${weight}" size="${EM * 1024}">${escapeXml(text)}</span>`;
  const { info } = await sharp({ text: { text: markup, dpi: 72, rgba: true } }).raw().toBuffer({ resolveWithObject: true });
  return info.width / EM;
}

const PROOF = "Wat2Do";
let packagedFontsFound: Promise<void> | null = null;
/**
 * Fails unless Pango draws with the packaged fonts. Where it finds none it
 * draws boxes, or nothing, and says so nowhere: a picture without its words
 * would be stored as a good one.
 */
function requirePackagedFonts(): Promise<void> {
  packagedFontsFound ??= (async () => {
    const { family, weight, load } = DISPLAY_FACE;
    const [width, face] = await Promise.all([inkWidth(PROOF, [family], weight), load()]);
    const expected = face.getAdvanceWidth(PROOF, 1);
    if (Math.abs(width - expected) > expected * 0.05) throw new Error(`Pango does not find the packaged fonts: ${PROOF} is ${width} ems wide, not ${expected}`);
  })().catch((error: unknown) => {
    packagedFontsFound = null;
    throw error;
  });
  return packagedFontsFound;
}

/** Has Pango write `text`, joining, ordering and stacking its letters. */
async function pangoHand(face: ImageTextFace, scripts: readonly ScriptFont[], rightToLeft: boolean): Promise<Hand> {
  await requirePackagedFonts();
  const families = [face.family, ...scripts.map(({ family }) => family)];
  // Only Pango knows how wide joined letters come out; it gives the width of their ink, a little less than their advance.
  const widthOf = async (value: string) => await inkWidth(value, families, face.scriptWeight) + 0.05;
  return {
    widthOf,
    spaceAfter: async (word) => await widthOf(`${word} ${word}`) - 2 * await widthOf(word),
    inkOf: () => [],
    draw: (value, { x, baseline, size, letterSpacing }) =>
      `<text x="${x.toFixed(2)}" y="${baseline.toFixed(2)}"${rightToLeft ? ' direction="rtl"' : ""} font-family="${families.map((family) => `'${family}'`).join(", ")}" font-weight="${face.scriptWeight}" font-size="${size.toFixed(2)}" letter-spacing="${(letterSpacing * size).toFixed(3)}">${escapeXml(value)}</text>`,
  };
}

/** The letters `text` needs of a font too large to package, as TrueType, which Google Fonts serves to a client that names no newer format. */
async function fetchScriptFace({ family }: ScriptFont, weight: number, text: string, timeoutMs: number): Promise<Face> {
  const signal = AbortSignal.timeout(timeoutMs);
  const characters = [...new Set(text)].sort().join("");
  const stylesheet = await fetch(`https://fonts.googleapis.com/css2?family=${family.replaceAll(" ", "+")}:wght@${weight}&text=${encodeURIComponent(characters)}`, { signal });
  const source = /src: url\(([^)]+)\) format\('truetype'\)/.exec(await stylesheet.text())?.[1];
  if (!source) throw new Error(`${family} is not available for image text: HTTP ${stylesheet.status}`);
  const file = await fetch(source, { signal });
  if (!file.ok) throw new Error(`${family} could not be read for image text: HTTP ${file.status}`);
  return parseFace(Buffer.from(await file.arrayBuffer()));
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
  pieces: Piece[];
  space: number;
  ellipsis: number;
  /** The least line height its letters need, in ems; 0 for our own faces, which each layout knows. */
  lineHeight: number;
  /** How far below a line's middle its baseline stands, in ems, where CSS puts it. */
  baseline: number;
  rightToLeft: boolean;
  letterSpacing: number;
  inkOf: Hand["inkOf"];
  draw: Hand["draw"];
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
  let drawable = drawableText(text, font, SCRIPT_FONTS);
  const joined = drawable.scripts.some((script) => script.joined);
  // One hand writes a text, and only Pango can write a joined script: next to one, the letters of a font it lacks are left out.
  if (joined) drawable = drawableText(text, font, PACKAGED_FONTS);
  let scriptFaces: Face[] = [];
  if (!joined && drawable.scripts.length > 0) {
    try {
      scriptFaces = await Promise.all(drawable.scripts.map((script) => fetchScriptFace(script, face.scriptWeight, drawable.text, fontTimeoutMs)));
    } catch (error) {
      onFontError(error);
      drawable = drawableText(text, font, []);
    }
  }
  if (!drawable.text) return null;

  const letterSpacing = drawable.scripts.length > 0 ? 0 : face.letterSpacing;
  const rightToLeft = RIGHT_TO_LEFT.test(/\p{L}/u.exec(drawable.text)?.[0] ?? "");
  const own = outlineHand([font, ...scriptFaces], letterSpacing);
  const hand = joined ? await pangoHand(face, drawable.scripts, rightToLeft) : own;
  const pieces = unbroken(drawable.text);
  // The space has its script's width, not ours.
  const word = pieces.find((piece) => drawable.scripts.some(({ script }) => script.test(piece.text))) ?? pieces[0];
  return {
    pieces: await Promise.all(pieces.map(async (piece) => ({ ...piece, width: await hand.widthOf(piece.text) }))),
    space: await hand.spaceAfter(word.text),
    ellipsis: await own.widthOf(ELLIPSIS),
    lineHeight: Math.max(0, ...drawable.scripts.map(({ lineHeight }) => lineHeight)),
    baseline: (font.ascender + font.descender) / 2 / font.unitsPerEm,
    rightToLeft,
    letterSpacing,
    inkOf: hand.inkOf,
    draw: hand.draw,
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

/** `text` on one line of at most `room` ems: whole, without the brackets it ends in, or cut with "…". */
export function cutLine(text: ImageText, room: number): ImageTextLine {
  const whole = wholeLine(text);
  if (whole.width <= room) return whole;
  // "Robotics Club (URC)" says as much without its initials, and half of them says nothing.
  const bracket = /\p{Pe}$/u.test(whole.text) ? text.pieces.findLastIndex((piece) => /^\p{Ps}/u.test(piece.text)) : -1;
  if (bracket > 0) return cutLine({ ...text, pieces: text.pieces.slice(0, bracket) }, room);
  let kept = text.pieces.length - 1;
  while (kept > 0 && toLine(text, text.pieces.slice(0, kept)).width + text.ellipsis > room) kept -= 1;
  const before = toLine(text, text.pieces.slice(0, kept));
  const next = text.pieces[kept];
  const letters = segments(next.text, "grapheme");
  // A part of a word is taken to be as wide as its share of the letters.
  const share = (room - before.width - (kept > 0 && next.spaced ? text.space : 0) - text.ellipsis) / next.width;
  const part = letters.slice(0, Math.max(kept > 0 ? 0 : 1, Math.floor(letters.length * share))).join("");
  const words = `${before.text}${part && kept > 0 && next.spaced ? " " : ""}${part}`
    // Nor is a bracket opened that the cut would leave open.
    .replace(/(?<=.)\p{Ps}[^\p{Pe}]*$/u, "").replace(/[\s\p{P}]+$/u, "");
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
/** A line that only goes on from the one before, and so must not be the largest. */
const JOINING = /^(?:and|et|&|with|vs\.?) /iu;
/** Every way to break more pieces than this is too many to try. */
const STACKED_PIECES = 12;
const STACKED_MOST = 640;
const STACKED_LEAST = 70;
/** A line more times larger than another than this makes a title of one of its words. */
const STACKED_CONTRAST = 5;

export interface StackedImageText {
  /** Each with the room it needs above it for the tails of the line before. */
  lines: (ImageTextLine & { size: number; lineHeight: number; gap: number })[];
  height: number;
}

/** How deep a letter reaches under its baseline before it counts as having a tail, in ems. */
const TAIL = 0.05;
/** How far a tail stays from the letters under it, in ems of the smaller line. */
const TAIL_ROOM = 0.1;

/** How much further apart than set solid `above` and `below` must stand, in pixels, so that no tail runs into a letter. */
function gapBetween(text: ImageText, above: { text: string; size: number }, below: { text: string; size: number }, leading: number): number {
  const tails = text.inkOf(above.text).filter(({ bottom }) => bottom > TAIL);
  if (tails.length === 0) return 0;
  const baselines = ((above.size + below.size) * leading) / 2 + text.baseline * (below.size - above.size);
  const letters = text.inkOf(below.text);
  return Math.max(0, ...tails.flatMap((tail) => letters
    .filter((letter) => letter.right * below.size > tail.left * above.size && letter.left * below.size < tail.right * above.size)
    .map((letter) => tail.bottom * above.size - letter.top * below.size - baselines + TAIL_ROOM * Math.min(above.size, below.size))));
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
      + Math.max(0, Math.max(...sizes) / Math.min(...sizes) - STACKED_CONTRAST) * 200
      + (JOINING.test(lines[sizes.indexOf(Math.max(...sizes))].text) ? 300 : 0)
      + lines.reduce((sum, line) => sum + (ALONE.test(line.text) ? 600 : HANGING.test(line.text) ? 160 : 0), 0);
    if (!best || flaws < best.flaws) best = { flaws, lines, sizes, height: total };
  }
  if (!best) return null;
  const lines = best.lines.map((line, index) => ({ ...line, size: best.sizes[index] }));
  const gaps = lines.map((line, index) => (index > 0 ? gapBetween(text, lines[index - 1], line, leading) : 0));
  const total = best.height + gaps.reduce((sum, gap) => sum + gap, 0);
  const scale = Math.min(1, height / total);
  return {
    lines: lines.map((line, index) => ({ ...line, size: line.size * scale, lineHeight: line.size * scale * leading, gap: gaps[index] * scale })),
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

/** A Mac's browser, where these pictures are designed, spreads the ink of its letters by a hair, in pixels; sharp does not. */
const INK_SPREAD = 0.9;

/** One line of `text` as an SVG element. */
export function imageTextSvg(text: ImageText, line: string, { x, top, lineHeight, size, color, letterSpacing = text.letterSpacing }: ImageTextPlace): string {
  const baseline = top + lineHeight / 2 + text.baseline * size;
  return `<g fill="${color}" stroke="${color}" stroke-width="${INK_SPREAD}">${text.draw(line, { x, baseline, size, letterSpacing })}</g>`;
}
