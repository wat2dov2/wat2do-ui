import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ReactElement } from "react";
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import satori from "satori";
import sharp, { type ResizeOptions } from "sharp";
import { loadImageFonts } from "@/shared/services/imageFonts.server";

const MAX_SOURCE_IMAGE_BYTES = 15 * 1024 * 1024;
// Next hot reloads a route while retaining the WASM package instance.
// Keep its one-time initialization promise alive across route reloads too.
const rendererState = globalThis as typeof globalThis & {
  imageRenderer?: Promise<void>;
};

function loadRenderer() {
  rendererState.imageRenderer ??= readFile(
    path.join(process.cwd(), "node_modules", "@resvg", "resvg-wasm", "index_bg.wasm"),
  ).then((wasm) => initWasm(wasm));
  return rendererState.imageRenderer;
}

/** An SVG with its <text>, set in `fonts`, turned into outlines. */
export async function outlineSvg(svg: string, fonts: Uint8Array[]): Promise<string> {
  await loadRenderer();
  return new Resvg(svg, { font: { fontBuffers: fonts } }).toString();
}

/** Where an SVG's ink begins and how wide it is, in its own units, or null when it draws nothing. */
export async function measureSvg(svg: string, fonts: Uint8Array[]): Promise<{ x: number; width: number } | null> {
  await loadRenderer();
  const box = new Resvg(svg, { font: { fontBuffers: fonts } }).getBBox();
  return box ? { x: box.x, width: box.width } : null;
}

interface JpegArtwork {
  quality: number;
  /** A finished picture laid over the top left corner, which is quicker and sharper than drawing it as part of the template. */
  corner?: Buffer;
  /** The JPEG is compressed harder only while it weighs more than this. */
  maxBytes?: number;
}

/** Draw an opaque satori template as a JPEG, about a sixth of the PNG's weight. */
export async function renderImageJpeg(
  element: ReactElement,
  size: { width: number; height: number },
  { quality, corner, maxBytes = Infinity }: JpegArtwork,
): Promise<Uint8Array<ArrayBuffer>> {
  const svg = await satori(element, { ...size, fonts: await loadImageFonts() });
  await loadRenderer();
  const pixels = Buffer.from(new Resvg(svg).render().pixels);
  const artwork = sharp(pixels, { raw: { ...size, channels: 4 } }).composite(corner ? [{ input: corner, left: 0, top: 0 }] : []);
  for (let allowed = quality; ; allowed -= 10) {
    const bytes = await artwork.clone().jpeg({ mozjpeg: true, chromaSubsampling: "4:4:4", quality: allowed }).toBuffer();
    if (bytes.byteLength <= maxBytes || allowed <= 40) return new Uint8Array(bytes);
  }
}

/**
 * One of our own media files, for artwork to draw.
 *
 * Artwork images are only ever our own media files (STORAGE_PUBLIC_BASE_URL);
 * anything else is rejected rather than fetched, so an image route can never
 * be pointed at an internal host.
 */
export async function fetchMediaImage(sourceUrl: string, { timeoutMs }: { timeoutMs?: number } = {}): Promise<Buffer> {
  const storageBase = (() => {
    try {
      return new URL(process.env.STORAGE_PUBLIC_BASE_URL ?? "");
    } catch {
      return null;
    }
  })();
  if (!storageBase) throw new Error("STORAGE_PUBLIC_BASE_URL is not configured for slide rendering");

  let parsed: URL;
  try {
    parsed = new URL(sourceUrl);
  } catch {
    throw new Error("Slide image URL is invalid");
  }
  const storagePathPrefix = `${storageBase.pathname.replace(/\/$/, "")}/`;
  if (
    parsed.protocol !== "https:" ||
    parsed.origin !== storageBase.origin ||
    !parsed.pathname.startsWith(storagePathPrefix)
  ) {
    throw new Error("Slide image URL is outside the configured storage origin");
  }

  const response = await fetch(parsed, { redirect: "error", ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}) });
  if (!response.ok) throw new Error(`Slide image download failed: HTTP ${response.status}`);
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.startsWith("image/")) throw new Error("Slide image download did not return an image");

  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_SOURCE_IMAGE_BYTES) {
    throw new Error("Slide image download is empty or exceeds the image size limit");
  }
  return bytes;
}

/**
 * An image as a PNG data URI at the size artwork draws it. Resvg's WASM
 * rasterizer silently omits WebP images, so every image is decoded before it
 * is embedded and an unsupported format cannot come out as a blank.
 */
export async function inlineArtworkImage(bytes: Uint8Array, resize: ResizeOptions): Promise<string> {
  const png = await sharp(bytes).autoOrient().resize({ withoutEnlargement: true, ...resize }).png().toBuffer();
  return `data:image/png;base64,${png.toString("base64")}`;
}
