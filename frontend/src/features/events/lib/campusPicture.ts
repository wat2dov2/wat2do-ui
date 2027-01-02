/**
 * A campus as a flat picture of its 3D world, drawn by
 * `scripts/campus-worlds/build-campus-pictures.mjs`, which imports this too. No
 * imports: Node runs it as is.
 */

/** The size it is drawn in, a CSS pixel to a unit: larger than any place that shows it. */
export const CAMPUS_PICTURE = { width: 1600, height: 900 } as const;

/** The part of it the card that opens the map shows, around where the map's camera starts. */
export const CAMPUS_CARD = { x: 530, y: 351, width: 540, height: 198 } as const;

/** What a shape is, which the theme gives its colour (`campusWorldKits`). */
export type CampusPictureFill = "park" | "parking" | "water" | "shadow" | "wallA" | "wallB" | "roof";

export type CampusPictureShape =
  /** A filled shape. One with a `place` is that building's, lit while something is on there. */
  | { fill: CampusPictureFill; place?: string; d: string }
  /** Roads, by their width. */
  | { line: number; d: string }
  /** Trees, by their width. */
  | { tree: number; d: string };

export interface CampusPictureAsset {
  /** From back to front. */
  shapes: CampusPictureShape[];
  /** The buildings events are placed at, by the id the building table gives them: the map's short name for each, and its roof's middle. */
  places: Record<string, { name: string; at: readonly [x: number, y: number] }>;
  /** The places a card lights, as if something is on there. */
  card: string[];
}

/** A building's events, by its id in the building table. */
export interface PlaceCount {
  id: string;
  count: number;
}

/** A building's name and its events as the map writes them, and where. */
export interface PlaceLabel {
  id: string;
  text: string;
  at: readonly [x: number, y: number];
}

/** The size of a label's letters, and about how wide and tall a label is. */
export const LABEL_SIZE = 13;
const LABEL_LETTER = 8;
const LABEL_LINE = 20;

/** The open part of the picture that labels fit in, between whatever lies over the rest of it. */
const OPEN = { width: 300, height: 104 } as const;
/** How far from the picture's edges the middle of the open part stays, so the picture fills its frame on every side. */
const MARGIN = { x: 540, top: 100, bottom: 340 } as const;

/** The labels that fit in the open part around `middle`, the busiest first, none over another. */
function labelsAround([x, y]: readonly [number, number], labels: readonly PlaceLabel[]): PlaceLabel[] {
  const shown: PlaceLabel[] = [];
  const width = (label: PlaceLabel) => label.text.length * LABEL_LETTER;
  for (const label of labels) {
    const fits = Math.abs(label.at[0] - x) + width(label) / 2 <= OPEN.width / 2 && Math.abs(label.at[1] - y) + LABEL_LINE / 2 <= OPEN.height / 2;
    const free = shown.every((other) =>
      Math.abs(label.at[0] - other.at[0]) > (width(label) + width(other)) / 2 || Math.abs(label.at[1] - other.at[1]) > LABEL_LINE);
    if (fits && free) shown.push(label);
  }
  return shown;
}

/**
 * The part of a campus with the most on: its middle, and the labels of the
 * buildings there. The middle of the picture, without labels, when nothing is
 * on near it.
 */
export function busiestPart(places: CampusPictureAsset["places"], counts: readonly PlaceCount[]): { middle: readonly [x: number, y: number]; labels: PlaceLabel[] } {
  const labels = counts
    .filter(({ id }) => places[id])
    .toSorted((a, b) => b.count - a.count)
    .map(({ id, count }) => ({ id, count, text: `${places[id].name} (${count})`, at: places[id].at }));
  const within = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);
  const inPicture = ([x, y]: readonly [number, number]) => [
    within(x, MARGIN.x, CAMPUS_PICTURE.width - MARGIN.x),
    within(y, MARGIN.top, CAMPUS_PICTURE.height - MARGIN.bottom),
  ] as const;
  // Around each building, and around each two of them.
  const middles = labels.flatMap((one, index) => labels.slice(index)
    .map((other) => inPicture([(one.at[0] + other.at[0]) / 2, (one.at[1] + other.at[1]) / 2])));
  let best: { middle: readonly [number, number]; labels: PlaceLabel[]; events: number } = {
    middle: [CAMPUS_PICTURE.width / 2, CAMPUS_PICTURE.height / 2], labels: [], events: 0,
  };
  for (const middle of middles) {
    const shown = labelsAround(middle, labels);
    const events = labels.reduce((sum, label) => sum + (shown.includes(label) ? label.count : 0), 0);
    if (events > best.events) best = { middle, labels: shown, events };
  }
  return { middle: best.middle, labels: best.labels };
}
