/**
 * A campus as a small flat picture of its 3D world, drawn by
 * `scripts/campus-worlds/build-campus-pictures.mjs`, which imports this too. No
 * imports: Node runs it as is.
 */

/** The size it is drawn in: the shape of the card's picture on a phone. */
export const CAMPUS_PICTURE = { width: 360, height: 132 } as const;

/** What a shape is, which the theme gives its colour (`campusWorldKits`); `lit` ones are as if something is on there. */
export type CampusPictureFill =
  | "park" | "parking" | "water"
  | "wallA" | "wallB" | "roof"
  | "litWallA" | "litWallB" | "litRoof";

export interface CampusPictureAsset {
  /** From back to front: filled shapes, and roads by their width. */
  shapes: ({ fill: CampusPictureFill; d: string } | { line: number; d: string })[];
  /** Where a pin stands, over each lit building. */
  pins: [x: number, y: number][];
}
