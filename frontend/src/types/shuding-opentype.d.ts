/**
 * The part of satori's font engine (`@shuding/opentype.js`, which ships no
 * types) that image renderers use to measure text as it is drawn, and to tell
 * which characters a face has.
 */
declare module "@shuding/opentype.js" {
  export interface Font {
    unitsPerEm: number;
    ascender: number;
    /** Below the baseline, so negative. */
    descender: number;
    /** 0 for a character the font lacks. */
    charToGlyphIndex(character: string): number;
    /** `letterSpacing` is in ems. */
    getAdvanceWidth(text: string, fontSize: number, options?: { kerning?: boolean; letterSpacing?: number }): number;
    /** The outlines of `text`, its pen starting at `x` on the baseline `y`. */
    getPath(text: string, x: number, y: number, fontSize: number, options?: { letterSpacing?: number }): {
      toPathData(decimalPlaces: number): string;
      /** Where each stroke ends, `y` downwards as in an SVG; "Z" closes an outline and ends nowhere new. */
      commands: ({ type: "M" | "L" | "C" | "Q"; x: number; y: number } | { type: "Z" })[];
    };
  }
  export function parse(buffer: ArrayBufferLike, options?: { lowMemory?: boolean }): Font;
}
