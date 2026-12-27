/**
 * Traces public/wat2do-logo.svg into src/assets/wat2do-logo-mask.json, the
 * colour mask the event mosaics spell the Wat2Do logo from. Run it again only
 * when the logo changes:
 *
 *   npm run build-logo-mask
 */
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const LOGO = fileURLToPath(new URL("../public/wat2do-logo.svg", import.meta.url));
const OUTPUT = fileURLToPath(new URL("../src/assets/wat2do-logo-mask.json", import.meta.url));
/** The mask's width in samples; its height follows the logo's shape. */
const MASK_WIDTH = 240;
/** Pixels sampled per mask cell side, so each cell takes the colour most of it is. */
const SUPERSAMPLE = 4;
/**
 * The logo's own colours (its strokes), by the letter the mask uses for each.
 * The beak's grey reads as the head's black.
 */
const COLOURS = { b: "#0056D6", k: "#1E1E1E", n: "#835B40" };
const PALETTE = [
  ["b", [0x00, 0x56, 0xd6]],
  ["k", [0x1e, 0x1e, 0x1e]],
  ["k", [0x47, 0x47, 0x47]],
  ["n", [0x83, 0x5b, 0x40]],
  [".", [0xff, 0xff, 0xff]],
];

/**
 * The logo as rows of colour letters, one per sample: "b" blue lettering, "k"
 * the goose's black, "n" its brown, "." paper (the logo's white counters and
 * cheek are paper too).
 */
async function traceLogo() {
  const { width, height } = await sharp(LOGO).metadata();
  const maskHeight = Math.round((MASK_WIDTH * height) / width);
  const sampleWidth = MASK_WIDTH * SUPERSAMPLE;
  const pixels = await sharp(LOGO, { density: 216 })
    .flatten({ background: "#ffffff" })
    .resize(sampleWidth, maskHeight * SUPERSAMPLE, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer();
  const nearest = (offset) => {
    let best = ".";
    let distance = Infinity;
    for (const [letter, [r, g, b]] of PALETTE) {
      const d = (pixels[offset] - r) ** 2 + (pixels[offset + 1] - g) ** 2 + (pixels[offset + 2] - b) ** 2;
      if (d < distance) [best, distance] = [letter, d];
    }
    return best;
  };
  return Array.from({ length: maskHeight }, (_, y) => Array.from({ length: MASK_WIDTH }, (_, x) => {
    const votes = {};
    for (let sy = 0; sy < SUPERSAMPLE; sy += 1) {
      for (let sx = 0; sx < SUPERSAMPLE; sx += 1) {
        const letter = nearest(((y * SUPERSAMPLE + sy) * sampleWidth + x * SUPERSAMPLE + sx) * 3);
        votes[letter] = (votes[letter] ?? 0) + 1;
      }
    }
    return Object.entries(votes).sort((a, b) => b[1] - a[1])[0][0];
  }).join(""));
}

await writeFile(OUTPUT, `${JSON.stringify({ colours: COLOURS, mask: await traceLogo() })}\n`);
