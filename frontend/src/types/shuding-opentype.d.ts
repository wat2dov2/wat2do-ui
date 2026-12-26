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
    getAdvanceWidth(text: string, fontSize: number, options?: { kerning?: boolean; letterSpacing?: number }): number;
  }
  export function parse(buffer: ArrayBufferLike, options?: { lowMemory?: boolean }): Font;
}
