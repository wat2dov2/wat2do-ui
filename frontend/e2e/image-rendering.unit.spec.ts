import { expect, test } from "@playwright/test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import sharp from "sharp";
import imageDelivery from "../../backend/controlbox/image_delivery.json" with { type: "json" };
import uploads from "../../backend/controlbox/uploads.json" with { type: "json" };
import instagramPublishing from "../../backend/controlbox/instagram_publishing.json" with { type: "json" };
import socialPreviews from "../../backend/controlbox/social_previews.json" with { type: "json" };
import { buildEventShareCard, eventSharePicturePath } from "../src/features/events/lib/eventShareCard";
import { parseFace } from "../src/shared/services/imageFonts.server";
import { cutLine, DISPLAY_FACE, imageTextSvg, JOINED_SCRIPTS, prepareImageText, setImageText, stackImageText, wholeLine, type ImageText } from "../src/shared/services/imageText.server";
import type { Event } from "../src/shared/types";

let renderedSlide: ReactElement<{ model: { imageSrc?: string; avatarSrc?: string; siteName?: string; tiles?: string[]; cards?: { title: string; club: string; when: string; location: string; posterSrc: string }[]; hiddenCount?: number; moreLabel?: string; headline?: string; siteLine?: string; poster: { width: number; height: number } } }> | undefined;
let requestSchool = "uwaterloo";
let slideSchoolLanguage: "en" | "fr" = "en";
const renderedSchool = () => ({ slug: "uwaterloo", name: "University of Waterloo", language: slideSchoolLanguage, timezone: "America/Toronto", primary_color: "#6b238e", secondary_color: "#ffd54f" });
let picturedEvent: Event | null = null;
let schoolReadFails = false;
let goingSelections: { event_id: number }[] = [];
let currentTimeMs: number | null = null;
/** The one host the campus runs; every other is a club. */
const CAMPUS_OFFICE_ID = 900;

// Match the existing server-rendering specs: use React's JSX runtime rather
// than Playwright's browser component-test descriptors. No browser is needed.
const compiledModules = new Map<string, object>();
/** Modules with JSX, and the renderer they share: its WebAssembly may only be set up once. */
const LOADED_HERE = new Set([
  "@/features/admin/components/instagram/slides/SlideTemplates",
  "@/features/events/components/SchoolShareImage",
  "@/features/events/components/ShareArtwork",
  "@/shared/services/imageRenderer.server",
]);
function loadComponent(path: string): Record<string, React.ComponentType<Record<string, unknown>>> {
  const cached = compiledModules.get(path);
  if (cached) return cached as ReturnType<typeof loadComponent>;
  const component = new URL(`../src/${path}.tsx`, import.meta.url);
  const filename = existsSync(component) ? component : new URL(`../src/${path}.ts`, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  });
  const componentModule = { exports: {} as ReturnType<typeof loadComponent> };
  compiledModules.set(path, componentModule.exports);
  const require = createRequire(filename);
  runInNewContext(outputText, {
    exports: componentModule.exports,
    URL,
    Buffer,
    AbortSignal,
    atob,
    btoa,
    Response,
    console,
    process,
    fetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
    require: (id: string) => {
      if (id === "next/image") {
        const image = require(id);
        const { getImgProps } = require("next/dist/shared/lib/get-img-props");
        const { prepareImageConfig } = require("next/dist/shared/lib/image-config");
        const defaultLoader = require("next/dist/shared/lib/image-loader").default;
        return { ...image, __esModule: true, getImageProps: (props: Parameters<typeof import("next/image").getImageProps>[0]) => ({
          props: getImgProps(props, { defaultLoader, imgConf: prepareImageConfig(undefined, imageConfig) }).props,
        }) };
      }
      if (id === "@/app/client-providers") return { useRequestSchool: () => requestSchool };
      if (id === "@/features/events/hooks/useGoingEvents") return { useGoingEvents: () => ({ data: goingSelections }), useCurrentTime: () => currentTimeMs };
      if (id === "@/shared/hooks/useSchoolDirectory") return { useSchoolDirectory: () => ({ getSchoolTimezone: () => "America/Toronto" }) };
      if (id === "@/features/clubs/components/ClubBadgeLink") return { ClubBadgeLink: () => null };
      if (id === "@/features/clubs/hooks/useNonClubHosts") return { useEventHosts: (event: { club_id?: number }) => ({ hosts: event, nonClub: event.club_id === CAMPUS_OFFICE_ID ? "campus" : null }) };
      if (id.endsWith(".png")) return { src: "/logo.png", width: 136, height: 96 };
      if (id.endsWith(".webp")) return { src: `/_next/static/media/${id.split("/").pop()}`, width: 1280, height: 960, blurDataURL: "data:image/webp;base64,UklGRg==" };
      if (id === "react-i18next") return { useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) };
      if (id === "@/shared/layout") return loadComponent("shared/layout/stack");
      // The school link preview counts the feed's upcoming events; slides never read it.
      if (id === "@/features/events/api/eventFeed.server" && path === "app/og-image.png/route") return { getDefaultListEvents: async () => ([{ id: 1, occurrences: [{ dtstart_utc: "2999-01-01T18:00:00Z", dtend_utc: "2999-01-01T20:00:00Z" }] }]) };
      if (id === "@/features/events/api/eventFeed.server" && path === "features/events/lib/eventPictureResponse.server") return { getEventDetailSnapshot: async (eventId: number) => (picturedEvent?.id === eventId ? picturedEvent : null) };
      if (id === "@/features/clubs/api/clubDirectory.server" || id === "@/features/events/api/eventFeed.server") throw new Error("Slide rendering must not request club activity");
      if (id === "@/shared/api/schools.server") return {
        getRequestSchool: async () => requestSchool,
        getSchool: async () => {
          if (schoolReadFails) throw new Error("schools unavailable");
          return renderedSchool();
        },
      };
      if (LOADED_HERE.has(id)) return loadComponent(id.slice(2));
      if (id === "satori") {
        const satori = require(id).default;
        return async (element: typeof renderedSlide, options: object) => {
          renderedSlide = element;
          return satori(element, options);
        };
      }
      if (id.startsWith("@/shared/ui/") && id !== "@/shared/ui/badge-mask-paths") return loadComponent(id.slice(2));
      if (id.startsWith("@/")) return require(new URL(`../src/${id.slice(2)}`, import.meta.url).pathname);
      return require(id);
    },
  });
  return componentModule.exports;
}

/** The wordmark and doodles next.config.ts puts in the build. */
function provideDrawings() {
  const assetsRoot = new URL("../public/", import.meta.url);
  process.env.NEXT_PUBLIC_INSTAGRAM_COVER_LOGO_SVG = readFileSync(new URL("instagram-cover-logo.svg", assetsRoot), "utf8");
  const doodles = new URL("icons/club-categories/", assetsRoot);
  process.env.NEXT_PUBLIC_CLUB_CATEGORY_DOODLE_SVGS = JSON.stringify(Object.fromEntries(
    readdirSync(doodles).filter(name => name.endsWith(".svg")).map(name => [`/icons/club-categories/${name}`, readFileSync(new URL(name, doodles), "utf8")]),
  ));
}

/** Keep a drawn slide with the test's results, to look at. */
async function attachSlide(name: string, response: Response) {
  const artifact = test.info().outputPath(`${name}.jpg`);
  writeFileSync(artifact, Buffer.from(await response.arrayBuffer()));
  await test.info().attach(name, { path: artifact, contentType: "image/jpeg" });
}

const require = createRequire(import.meta.url);
const { NextRequest } = require("next/server");
const { ImageConfigContext } = require("next/dist/shared/lib/image-config-context.shared-runtime");
const { imageConfigDefault } = require("next/dist/shared/lib/image-config");
// Loaded on use: the slide module reads its logo source once the tests have configured it.
const slideLayout = (): typeof import("../src/features/admin/lib/instagramSlides") =>
  require("../src/features/admin/lib/instagramSlides");
// next.config.ts serves every image as stored (images.unoptimized).
const imageConfig = { ...imageConfigDefault, unoptimized: true };
// Public getImageProps captures build configuration at module load. The VM
// loader supplies that configuration to the same Next image pipeline locally.
const { EventImageCutout } = loadComponent("shared/ui/event-image-cutout");
const { LazyImage } = loadComponent("shared/ui/lazy-image");
const { AvatarStack } = loadComponent("shared/ui/avatar-stack");
const { SchoolPhotoCarousel } = loadComponent("features/contact/components/SchoolPhotoCarousel");
const { EventCardImage } = loadComponent("features/events/components/EventCardImage");
const posterUrl = `${imageDelivery.media_origin}/event-images/poster.jpg`;
const posterThumbnailUrl = `${imageDelivery.media_origin}/event-images/poster${uploads.thumbnail_suffix}`;
function render(component: React.ComponentType<Record<string, unknown>>, props: Record<string, unknown>) {
  return renderToStaticMarkup(createElement(ImageConfigContext.Provider, { value: imageConfig }, createElement(component, props)));
}

test("poster frames load the stored thumbnail before hydration, never a resized copy", () => {
  const html = render(EventImageCutout, {
    backgroundColor: "var(--surface-elevated)", imageSrc: posterUrl, imageAlt: "Campus poster",
    imageLoading: "lazy", cutouts: [], box: { width: 0, height: 0, fillet: 8, radius: 12 },
  });
  expect(html).toContain('<img alt="Campus poster"');
  expect(html).toContain('loading="lazy"');
  expect(html).toContain('decoding="async"');
  expect(html).toContain(`src="${posterThumbnailUrl}"`);
  expect(html).not.toContain("/_next/image");
  expect(html).not.toContain("srcSet=");
});

test("measured cutouts mask the HTML image face, and eager posters receive priority and decode with the page", () => {
  const html = render(EventImageCutout, {
    backgroundColor: "var(--surface-elevated)", imageSrc: posterUrl, imageAlt: "Campus poster",
    imageLoading: "eager", cutouts: [{ corner: "bottom-left", width: 112, height: 32 }], box: { width: 240, height: 208, fillet: 8, radius: 12 },
  });
  expect(html).toContain("clip-path:path(&quot;");
  expect(html).toContain('data-slot="event-image-face"');
  expect(html).toContain('loading="eager"');
  expect(html).toContain('fetchpriority="high"');
  expect(html).toContain('decoding="sync"');
  expect(html).toContain(`src="${posterThumbnailUrl}"`);
});

test("direct clipping pixels remove each measured corner while preserving the image face", async () => {
  // The event card's notch, and the display size the landing hero scales it to.
  const corners = ["top-left", "top-right", "bottom-left", "bottom-right"];
  for (const [notch, corner] of [{ fillet: 8, radius: 12 }, { fillet: 12, radius: 16 }].flatMap((notch) => corners.map((corner) => [notch, corner] as const))) {
    for (const badgeWidth of [72, 160]) {
      const html = render(EventImageCutout, {
        backgroundColor: "white", cutouts: [{ corner, width: badgeWidth, height: 32 }],
        box: { width: 240, height: 208, ...notch },
      });
      const path = html.match(/clip-path:path\(&quot;([^&]+)&quot;\)/)?.[1];
      expect(path).toBeDefined();
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="208"><path d="${path}" fill="white"/></svg>`;
      const { data, info } = await sharp(Buffer.from(svg))
        .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const alpha = (x: number, y: number) => data[(y * info.width + x) * info.channels + 3];
      const x = corner.endsWith("left") ? badgeWidth - 20 : 240 - badgeWidth + 20;
      const y = corner.startsWith("top") ? 8 : 200;
      expect(alpha(x, y)).toBe(0);
      expect(alpha(120, 104)).toBe(255);
      const outsideX = corner.endsWith("left") ? badgeWidth + 12 : 240 - badgeWidth - 12;
      expect(alpha(outsideX, y)).toBe(255);
    }
  }
});

test("custom carousel photos stay inside the measured transparent face", () => {
  const html = render(EventImageCutout, {
    backgroundColor: "var(--muted)",
    imageContent: createElement("img", { src: "/_next/static/media/campus.webp", alt: "Campus" }),
    cutouts: [{ corner: "bottom-left", width: 240, height: 48 }],
    box: { width: 640, height: 480, fillet: 8, radius: 12 },
  });
  expect(html.match(/<img /g)).toHaveLength(1);
  expect(html).toMatch(/<div[^>]*data-slot="event-image-face"[^>]*clip-path:[^>]*><img /);
  expect(html).toContain("clip-path:path(&quot;");
  expect(html).not.toContain('data-slot="lazy-image"');
});

test("an image of a fixed size fills its box whatever its own shape", () => {
  const image = (props: Record<string, unknown>) => render(LazyImage, { src: posterUrl, alt: "", className: "size-14", ...props }).match(/<img [^>]*>/)![0];
  expect(image({ width: 56, height: 56 })).toMatch(/class="relative size-full object-cover"/);
  expect(image({ width: 56, height: 56, fit: "contain" })).toMatch(/class="relative size-full object-contain"/);
  // Without a size it is positioned over its whole box already.
  expect(image({})).toMatch(/class="relative object-cover" style="position:absolute;height:100%;width:100%/);
});

test("attendee avatars are discoverable before hydration and load the stored file", () => {
  const avatar = `${imageDelivery.media_origin}/avatars/student.jpg`;
  const html = render(AvatarStack, {
    avatars: [{ src: avatar, name: "Taylor Q." }],
    overflowCount: 2,
    overflowLabel: "2 more attendees",
  });
  expect(html).toContain('data-slot="avatar-stack"');
  expect(html).toContain('<img alt="Taylor Q."');
  expect(html).toContain('loading="lazy"');
  expect(html).toContain('width="32" height="32"');
  expect(html).toContain(`src="${avatar}"`);
  expect(html).not.toContain("/_next/image");
  expect(html).toContain('aria-label="2 more attendees"');
});

test("who's going shows photos and a plain silhouette, and never a name or an initial", () => {
  const avatar = `${imageDelivery.media_origin}/avatars/student.jpg`;
  const html = render(AvatarStack, {
    avatars: [{ src: avatar }, { src: null }],
    decorative: true,
    fallback: "silhouette",
  });
  expect(html).toContain(`src="${avatar}"`);
  expect(html).toContain('<img alt=""');
  expect(html).toContain("silhouette");
  expect(html).not.toContain("title=");
  expect(html).not.toContain('role="img"');
});

test("small club logos load their stored thumbnail and keep the original as its fallback", () => {
  const logos = `${imageDelivery.media_origin}/organization-logos`;
  const html = render(AvatarStack, {
    size: "lg",
    avatars: [
      { src: `${logos}/chess.png`, name: "Chess Club" },
      { src: `${logos}/vector.svg`, name: "Vector Club" },
      { src: "https://elsewhere.example/organization-logos/club.png", name: "Elsewhere Club" },
      { src: `${imageDelivery.media_origin}/avatars/student.jpg`, name: "Taylor Q." },
    ],
  });
  expect(html).toContain(`src="${logos}/chess${uploads.thumbnail_suffix}"`);
  expect(html).not.toContain(`src="${logos}/chess.png"`);
  // SVG logos are small already, and anything that is not one of our logos loads as given.
  expect(html).toContain(`src="${logos}/vector.svg"`);
  expect(html).toContain('src="https://elsewhere.example/organization-logos/club.png"');
  expect(html).toContain(`src="${imageDelivery.media_origin}/avatars/student.jpg"`);

  const media = require("../src/shared/utils/media") as typeof import("../src/shared/utils/media");
  for (const src of [
    `${logos}/chess${uploads.thumbnail_suffix}`,
    `${logos}/nested/chess.png`,
    `${logos}/LOUD.SVG`,
    `${imageDelivery.media_origin}/event-images/poster.jpg`,
    "",
  ]) {
    expect(media.logoThumbnailUrl(src)).toBe(src);
  }
  expect(media.logoThumbnailUrl(`${logos}/photo.webp`)).toBe(`${logos}/photo${uploads.thumbnail_suffix}`);
  // Poster frames never shrink a logo: they draw it larger than its thumbnail.
  expect(media.posterThumbnailUrl(`${logos}/chess.png`)).toBe(`${logos}/chess.png`);
});

test("an image whose stored thumbnail is missing loads its original, then shows its placeholder", () => {
  interface Node { type: unknown; props: { children?: Node | Node[]; [key: string]: unknown } }
  const filename = new URL("../src/shared/ui/lazy-image.tsx", import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  });
  const states: unknown[] = [];
  let stateIndex = 0;
  const lazyImage = {} as { LazyImage: (props: object) => Node };
  runInNewContext(outputText, {
    exports: lazyImage,
    require: (id: string) => {
      if (id === "react") return {
        useState: (initial: unknown) => {
          const index = stateIndex++;
          if (!(index in states)) states[index] = initial;
          return [states[index], (value: unknown) => { states[index] = value; }];
        },
      };
      if (id === "react/jsx-runtime") return require(id);
      if (id === "next/image") return { __esModule: true, default: "Image" };
      if (id === "@/shared/lib/utils") return { cn: (...names: unknown[]) => names.filter(Boolean).join(" ") };
      return new Proxy({}, { get: (_, key) => String(key) });
    },
  });
  const find = (node: Node, predicate: (node: Node) => boolean): Node | undefined => {
    if (!node?.props) return undefined;
    if (predicate(node)) return node;
    if (typeof node.type === "function") return find(node.type(node.props), predicate);
    return [node.props.children].flat(2).flatMap(child => child ? [find(child, predicate)] : []).find(Boolean);
  };
  const logo = `${imageDelivery.media_origin}/organization-logos/chess.png`;
  const thumbnail = `${imageDelivery.media_origin}/organization-logos/chess${uploads.thumbnail_suffix}`;
  const render = (props: object) => {
    stateIndex = 0;
    return lazyImage.LazyImage({ alt: "Chess Club", width: 48, height: 48, ...props });
  };
  const image = (props: object) => find(render(props), node => node.type === "Image");

  const withFallback = { src: thumbnail, fallbackSrc: logo };
  expect(image(withFallback)?.props.src).toBe(thumbnail);
  (image(withFallback)!.props.onError as () => void)();
  expect(image(withFallback)?.props.src).toBe(logo);
  (image(withFallback)!.props.onError as () => void)();
  expect(image(withFallback)).toBeUndefined();
  expect(find(render(withFallback), node => node.props.role === "img")?.props["aria-label"]).toBe("Chess Club");

  // An image without another source shows its placeholder on the first failure.
  states.length = 0;
  (image({ src: logo, fallbackSrc: logo })!.props.onError as () => void)();
  expect(image({ src: logo, fallbackSrc: logo })).toBeUndefined();
});

test("images outside poster frames load exactly the source they were given", () => {
  for (const src of ["/poster-templates/campus-colour-v1.png", posterUrl, "https://external.example/poster.jpg", "https://legacy-storage.example/event-images/poster.jpg", "blob:http://localhost/preview", "data:image/png;base64,AA=="]) {
    const html = render(LazyImage, { src, alt: "Preview" });
    expect(html).toContain(`src="${src}"`);
    expect(html).not.toContain("/_next/image");
  }
});

test("missing posters render an accessible fallback without an empty network request", () => {
  const html = render(LazyImage, { src: null, alt: "Campus poster" });
  expect(html).toContain('data-image-state="missing"');
  expect(html).toContain('role="img" aria-label="Campus poster"');
  expect(html).not.toContain("<img ");
});

test("video details show the poster thumbnail and defer video bytes until playback", () => {
  const videoUrl = `${imageDelivery.media_origin}/event-videos/reel.mp4`;
  const html = render(EventImageCutout, {
    backgroundColor: "var(--surface-elevated)", imageSrc: posterUrl, imageAlt: "Campus reel",
    videoSrc: videoUrl, cutouts: [], box: { width: 320, height: 320, fillet: 8, radius: 12 },
  });
  expect(html).toContain(`<video src="${videoUrl}"`);
  expect(html).toContain(`poster="${posterThumbnailUrl}"`);
  expect(html).toContain('preload="none"');
  expect(html).toContain('controls=""');
  expect(html).toContain('playsinline=""');
  expect(html).toContain('data-vaul-no-drag="true"');
  expect(html).not.toContain("autoplay");
  expect(html).not.toContain('<img alt="Campus reel"');
  expect(html).not.toContain('data-slot="event-image-overlay"');
});

test("poster zoom overlays remain interactive only when the caller supplies a control", () => {
  const html = render(EventImageCutout, {
    backgroundColor: "var(--surface-elevated)", imageSrc: posterUrl, imageAlt: "Campus poster",
    cutouts: [], box: { width: 320, height: 320, fillet: 8, radius: 12 },
    children: createElement("button", { type: "button", "aria-label": "View poster" }),
  });
  expect(html).toContain('data-slot="event-image-overlay"');
  expect(html).toContain('<button type="button" aria-label="View poster"');
});

test.describe("Instagram raster preparation", () => {
  const originalFetch = globalThis.fetch;
  const originalStorageBase = process.env.STORAGE_PUBLIC_BASE_URL;
  const originalLogo = process.env.NEXT_PUBLIC_INSTAGRAM_COVER_LOGO_SVG;
  const originalDoodles = process.env.NEXT_PUBLIC_CLUB_CATEGORY_DOODLE_SVGS;
  const originalMapKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
  let POST: typeof import("../src/app/api/render-instagram-slide/route").POST;

  test.beforeAll(() => {
    provideDrawings();
    POST = loadComponent("app/api/render-instagram-slide/route").POST as unknown as typeof POST;
  });
  test.afterAll(() => {
    if (originalLogo === undefined) delete process.env.NEXT_PUBLIC_INSTAGRAM_COVER_LOGO_SVG;
    else process.env.NEXT_PUBLIC_INSTAGRAM_COVER_LOGO_SVG = originalLogo;
    if (originalDoodles === undefined) delete process.env.NEXT_PUBLIC_CLUB_CATEGORY_DOODLE_SVGS;
    else process.env.NEXT_PUBLIC_CLUB_CATEGORY_DOODLE_SVGS = originalDoodles;
  });
  test.beforeEach(() => {
    process.env.STORAGE_PUBLIC_BASE_URL = "https://media.wat2do.io";
    delete process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
  });
  test.afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalStorageBase === undefined) delete process.env.STORAGE_PUBLIC_BASE_URL;
    else process.env.STORAGE_PUBLIC_BASE_URL = originalStorageBase;
    if (originalMapKey === undefined) delete process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
    else process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY = originalMapKey;
  });

  // Published slides are JPEG, so a channel can land a few levels off its source colour.
  function expectColor(actual: Iterable<number>, expected: readonly number[]) {
    const channels = [...actual];
    expect(channels).toHaveLength(expected.length);
    for (const [channel, value] of expected.entries()) expect(Math.abs(channels[channel] - value)).toBeLessThanOrEqual(6);
  }

  function request(body: object) {
    const secret = process.env.INSTAGRAM_SLIDE_RENDER_SECRET?.trim();
    return new NextRequest("http://localhost/api/render-instagram-slide", {
      method: "POST", body: JSON.stringify(body),
      headers: { "content-type": "application/json", ...(secret ? { authorization: `Bearer ${secret}` } : {}) },
    });
  }

  for (const format of ["webp", "png", "jpeg"] as const) {
    test(`resizes ${format} posters without dropping their pixels from the published slide`, async () => {
      const poster = await sharp({ create: { width: 1600, height: 2000, channels: 3, background: { r: 240, g: 80, b: 20 } } }).toFormat(format).toBuffer();
      globalThis.fetch = async () => new Response(poster, { headers: { "content-type": `image/${format}` } });
      const response = await POST(request({
        kind: "event", school: "uwaterloo",
        event: { id: 1, tz: "America/Toronto", category: "Arts & Culture", title: "Poster regression", source_image_url: posterUrl },
      }));
      expect(response.status).toBe(200);
      const prepared = Buffer.from(renderedSlide!.props.model.imageSrc!.split(",")[1], "base64");
      const metadata = await sharp(prepared).metadata();
      expect(metadata.format).toBe("png");
      expect([metadata.width, metadata.height]).toEqual([768, 960]);
      const output = Buffer.from(await response.arrayBuffer());
      const pixels = await sharp(output).extract({ left: 540, top: 400, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
      for (const [channel, expected] of [240, 80, 20].entries()) expect(Math.abs(pixels[channel] - expected)).toBeLessThanOrEqual(3);
      expect(renderedSlide!.props.model.avatarSrc).toBe("");
      const final = await sharp(output).metadata();
      expect([final.width, final.height]).toEqual([1080, 1350]);
    });
  }

  for (const { kind, width, height } of [
    { kind: "portrait", width: 1600, height: 2000 },
    { kind: "tall-portrait", width: 900, height: 1600 },
    { kind: "landscape", width: 1800, height: 1200 },
  ]) {
    test(`${kind} event artwork preserves all corners and proportions inside a mock with a fixed footer`, async () => {
      const corners = [
        { right: false, bottom: false, color: [220, 20, 30] },
        { right: true, bottom: false, color: [20, 160, 40] },
        { right: false, bottom: true, color: [30, 70, 210] },
        { right: true, bottom: true, color: [170, 30, 190] },
      ];
      const quadrants = corners.map(({ right, bottom, color }) => `<rect x="${right ? width / 2 : 0}" y="${bottom ? height / 2 : 0}" width="${width / 2}" height="${height / 2}" fill="rgb(${color.join(",")})"/>`).join("");
      const poster = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${quadrants}</svg>`)).png().toBuffer();
      globalThis.fetch = async () => new Response(poster, { headers: { "content-type": "image/png" } });
      const response = await POST(request({
        kind: "event", school: "uwaterloo",
        event: { id: 42, tz: "America/Toronto", category: "Arts & Culture", title: "Edge-to-edge poster", source_image_url: posterUrl },
      }));
      expect(response.status).toBe(200);
      const prepared = Buffer.from(renderedSlide!.props.model.imageSrc!.split(",")[1], "base64");
      const metadata = await sharp(prepared).metadata();
      const output = Buffer.from(await response.arrayBuffer());
      const fitted = renderedSlide!.props.model.poster;
      expect(fitted.width).toBeLessThanOrEqual(888);
      expect(fitted.height).toBeLessThanOrEqual(960);
      expect(fitted.width / fitted.height).toBeCloseTo(width / height, 2);
      const leftEdge = Math.round((1080 - fitted.width) / 2);
      const cardTop = (1350 - (132 + fitted.height + 130)) / 2;
      const topEdge = Math.round(cardTop + 132);
      for (const { right, bottom, color } of corners) {
        const pixel = await sharp(output).extract({ left: leftEdge + (right ? fitted.width - 3 : 2), top: topEdge + (bottom ? fitted.height - 3 : 2), width: 1, height: 1 }).removeAlpha().raw().toBuffer();
        expectColor(pixel, color);
      }
      const firstPosterPixel = await sharp(output).extract({ left: leftEdge + 2, top: Math.ceil(cardTop + 132) + 1, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
      expectColor(firstPosterPixel, corners[0].color);
      const firstFooterPixel = await sharp(output).extract({ left: 540, top: Math.ceil(cardTop + 132 + fitted.height) + 1, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
      expectColor(firstFooterPixel, [255, 255, 255]);
      expect(metadata.width! / metadata.height!).toBeCloseTo(width / height, 2);
      const artifact = test.info().outputPath(`${kind}-full-poster.png`);
      writeFileSync(artifact, output);
      await test.info().attach(`${kind}-full-poster`, { path: artifact, contentType: "image/png" });
    });
  }

  test("club avatars survive the actual published PNG render", async () => {
    const avatarUrl = "https://media.wat2do.io/club-logos/film-club.webp";
    const poster = await sharp({ create: { width: 1600, height: 2000, channels: 3, background: "#ef5014" } }).webp().toBuffer();
    const avatar = await sharp({ create: { width: 320, height: 320, channels: 3, background: "#2e5ac8" } }).webp().toBuffer();
    const fetched: string[] = [];
    globalThis.fetch = async (url, options) => {
      fetched.push(String(url));
      expect(options?.redirect).toBe("error");
      return new Response(String(url) === avatarUrl ? avatar : poster, { headers: { "content-type": "image/webp" } });
    };
    const description = "Join the campus film club for an evening of short films and conversation.";
    const response = await POST(request({
      kind: "event", school: "uwaterloo",
      event: {
        id: 42, tz: "America/Toronto", category: "Arts & Culture", title: "Campus Film Night",
        club: "Campus Film Club", club_ig: "campusfilm", description,
        source_image_url: posterUrl, club_logo_url: avatarUrl, location: "Student Life Centre",
        dtstart_utc: "2026-10-02T23:00:00Z", dtend_utc: "2026-10-03T01:00:00Z",
      },
    }));
    expect(response.status).toBe(200);
    expect(fetched.sort()).toEqual([posterUrl, avatarUrl].sort());
    const model = renderedSlide!.props.model;
    expect(model).not.toHaveProperty("description");
    expect(model.siteName).toContain("uwaterloo.wat2do.io");
    const prepared = Buffer.from(model.avatarSrc!.split(",")[1], "base64");
    const metadata = await sharp(prepared).metadata();
    expect(metadata.format).toBe("png");
    expect([metadata.width, metadata.height]).toEqual([88, 88]);
    const output = Buffer.from(await response.arrayBuffer());
    const artifact = test.info().outputPath("published-event-slide.png");
    writeFileSync(artifact, output);
    await test.info().attach("published-event-slide", { path: artifact, contentType: "image/png" });
    const header = await sharp(output).extract({ left: 0, top: 0, width: 1080, height: 160 }).removeAlpha().raw().toBuffer();
    let avatarPixels = 0;
    for (let index = 0; index < header.length; index += 3) {
      if ([46, 90, 200].every((value, channel) => Math.abs(header[index + channel] - value) <= 3)) avatarPixels++;
    }
    expect(avatarPixels).toBeGreaterThan(1000);
    expect(renderToStaticMarkup(renderedSlide!)).not.toContain(description);
  });

  test("a claimed club's handle ends in the website's blue check, cut right before it when long", async () => {
    // A tall poster gives the narrowest header, where a 29-character handle cannot fit.
    const poster = await sharp({ create: { width: 720, height: 1280, channels: 3, background: "#ecc2f0" } }).png().toBuffer();
    globalThis.fetch = async () => new Response(poster, { headers: { "content-type": "image/png" } });
    const handle = "uwaterloo.engineering.society";
    const slide = async (verified: boolean) => {
      const response = await POST(request({ kind: "event", school: "uwaterloo", event: {
        id: 43, tz: "America/Toronto", category: "Arts & Culture", title: "Hack the Night",
        club: "Engineering Society", ig_handle: handle, verified, source_image_url: posterUrl,
      } }));
      expect(response.status).toBe(200);
      return { output: Buffer.from(await response.arrayBuffer()), model: renderedSlide!.props.model as { author: string; verifiedLabel: string }, markup: renderToStaticMarkup(renderedSlide!) };
    };
    // With no place or time, the author line sits centred in the 604px card's header, right of the avatar.
    const authorLine = async (output: Buffer) => {
      const left = 380, top = 100, width = 842 - left, height = 60;
      const pixels = await sharp(output).extract({ left, top, width, height }).removeAlpha().raw().toBuffer();
      let textRight = -1, checkLeft = Infinity, checkPixels = 0;
      for (let index = 0; index < pixels.length; index += 3) {
        const x = left + (index / 3) % width;
        const [r, g, b] = [pixels[index], pixels[index + 1], pixels[index + 2]];
        if ([29, 155, 240].every((value, channel) => Math.abs([r, g, b][channel] - value) <= 40)) { checkPixels++; checkLeft = Math.min(checkLeft, x); }
        else if (r < 80 && g < 80 && b < 80) textRight = Math.max(textRight, x);
      }
      return { textRight, checkLeft, checkPixels };
    };

    const verified = await slide(true);
    const artifact = test.info().outputPath("verified-event-slide.png");
    writeFileSync(artifact, verified.output);
    await test.info().attach("verified-event-slide", { path: artifact, contentType: "image/png" });
    const tokens = readFileSync(new URL("../src/styles/decorative-tokens.css", import.meta.url), "utf8");
    const websiteBlue = tokens.match(/--badge-verified:\s*(#[0-9a-f]{6})/i)![1];
    expect(verified.model.verifiedLabel).toBe("Verified");
    expect(verified.markup).toContain('aria-label="Verified"');
    expect(verified.markup).toContain(`fill="${websiteBlue}"`);
    expect(verified.model.author).toMatch(/^uwaterloo\.engineering\.s.*…$/);
    const line = await authorLine(verified.output);
    expect(line.checkPixels).toBeGreaterThan(300);
    // The check follows the "…" by the 8px gap (plus the glyphs' own side bearings), as
    // Instagram places its own, instead of waiting at the end of the line (about 30px).
    expect(line.checkLeft - line.textRight).toBeGreaterThanOrEqual(8);
    expect(line.checkLeft - line.textRight).toBeLessThanOrEqual(20);

    const unclaimed = await slide(false);
    expect(unclaimed.model.verifiedLabel).toBe("");
    expect(unclaimed.markup).not.toContain("aria-label=");
    expect(unclaimed.model.author).toMatch(/^uwaterloo\.engineering\.soc.*…$/);
    expect((await authorLine(unclaimed.output)).checkPixels).toBe(0);
  });

  test("a claimed club's check reads in the school's language", async () => {
    const { buildEventSlideModel } = slideLayout();
    const event = { id: 44, tz: "America/Toronto", category: "Arts & Culture", title: "Soirée ciné", ig_handle: "cineclub.udem", school: "udem" };
    expect((await buildEventSlideModel({ ...event, verified: true }, "fr")).verifiedLabel).toBe("Vérifié");
    expect((await buildEventSlideModel({ ...event, verified: null }, "fr")).verifiedLabel).toBe("");
  });

  test("published artwork has a branded inset, blank white footer and stable stickers", async () => {
    const poster = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: "#ef5014" } }).png().toBuffer();
    const fetched: string[] = [];
    globalThis.fetch = async url => { fetched.push(String(url)); return new Response(poster, { headers: { "content-type": "image/png" } }); };
    const payload = { kind: "event", school: "uwaterloo", event: {
      id: 42, club_id: 7, tz: "America/Toronto", category: "Arts & Culture", title: "Campus Film Night",
      club: "Film Club", source_image_url: posterUrl, description: "REMOVED FOOTER TEXT",
      sticker_labels: ["Free Pizza", "Reg. Required", "Meet Friends", "Cash Prizes"],
    } };
    const response = await POST(request(payload));
    expect(response.status).toBe(200);
    const output = Buffer.from(await response.arrayBuffer());
    const again = await POST(request(payload));
    expect(Buffer.from(await again.arrayBuffer()).equals(output)).toBe(true);
    expect(fetched).toEqual([posterUrl, posterUrl]);
    const markup = renderToStaticMarkup(renderedSlide!);
    expect(markup).toContain("Reg.");
    expect(markup).toContain("Required");
    expect(markup).not.toContain("REMOVED FOOTER TEXT");
    const stickerMarkup = [...markup.matchAll(/left:([\d.]+)px;top:([\d.]+)px;width:208px;height:90px/g)];
    expect(stickerMarkup).toHaveLength(4);
    for (const position of stickerMarkup) {
      const left = Math.round(Number(position[1]) + 24);
      const top = Math.round(Number(position[2]) + 20);
      const label = await sharp(output).extract({ left, top, width: 160, height: 54 }).removeAlpha().raw().toBuffer();
      let textPixels = 0;
      for (let index = 0; index < label.length; index += 3) {
        if ([0, 1, 2].every(channel => Math.abs(label[index + channel] - 23) <= 10)) textPixels++;
      }
      expect(textPixels).toBeGreaterThan(80);
    }
    const pixel = async (left: number, top: number) => [...await sharp(output).extract({ left, top, width: 1, height: 1 }).removeAlpha().raw().toBuffer()];
    expectColor(await pixel(540, 600), [239, 80, 20]);
    expectColor(await pixel(540, 1160), [255, 255, 255]);
    for (const [left, top] of [[10, 10], [1070, 600], [10, 600], [540, 1340]]) {
      expect(await pixel(left, top)).not.toEqual([255, 255, 255]);
    }
    const artifact = test.info().outputPath("sticker-event-slide.png");
    writeFileSync(artifact, output);
    await test.info().attach("sticker-event-slide", { path: artifact, contentType: "image/png" });
  });

  for (const avatarUrl of [
    "https://outside.example/avatar.png",
    "http://127.0.0.1/avatar.png",
    "https://wat2do.io/private/avatar.png",
  ]) {
    test(`avatar preparation falls back without fetching outside storage: ${avatarUrl}`, async () => {
      const fetched: string[] = [];
      globalThis.fetch = async url => {
        fetched.push(String(url));
        throw new Error("Unexpected network request");
      };
      const response = await POST(request({
        kind: "event", school: "uwaterloo",
        event: { id: 42, tz: "America/Toronto", category: "Arts & Culture", club_ig: "campusfilm", club_logo_url: avatarUrl },
      }));
      expect(response.status).toBe(200);
      expect(renderedSlide!.props.model.avatarSrc).toBe("");
      expect(renderToStaticMarkup(renderedSlide!)).toContain("CA</div>");
      expect(fetched).toEqual([]);
    });
  }

  for (const failure of ["404", "non-image"] as const) {
    test(`an optional avatar ${failure} preserves the event poster`, async () => {
      const avatarUrl = "https://media.wat2do.io/club-logos/missing.png";
      const poster = await sharp({ create: { width: 1080, height: 840, channels: 3, background: "#ef5014" } }).png().toBuffer();
      const fetched: string[] = [];
      globalThis.fetch = async url => {
        fetched.push(String(url));
        if (String(url) === avatarUrl) {
          return failure === "404"
            ? new Response(null, { status: 404 })
            : new Response("Not an image", { headers: { "content-type": "text/html" } });
        }
        return new Response(poster, { headers: { "content-type": "image/png" } });
      };
      const response = await POST(request({
        kind: "event", school: "uwaterloo",
        event: { id: 42, tz: "America/Toronto", category: "Arts & Culture", club_ig: "campusfilm", club_logo_url: avatarUrl, source_image_url: posterUrl },
      }));
      expect(response.status).toBe(200);
      expect(fetched.sort()).toEqual([posterUrl, avatarUrl].sort());
      expect(renderedSlide!.props.model.avatarSrc).toBe("");
      expect(renderToStaticMarkup(renderedSlide!)).toContain("CA</div>");
      const output = Buffer.from(await response.arrayBuffer());
      const pixels = await sharp(output).extract({ left: 540, top: 400, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
      expectColor(pixels, [239, 80, 20]);
    });
  }

  test("a failed event poster still rejects slide rendering", async () => {
    globalThis.fetch = async () => new Response(null, { status: 404 });
    await expect(POST(request({
      kind: "event", school: "uwaterloo",
      event: { id: 42, tz: "America/Toronto", category: "Arts & Culture", source_image_url: posterUrl },
    }))).rejects.toThrow("Slide image download failed: HTTP 404");
  });

  for (const body of ["Fresh campus plans worth a swipe.", "Find a new campus activity, meet other students and take a break from your usual routine."]) {
    test(`cover preparation preserves ${body.length > 75 ? "long" : "short"} copy and downloads repeated posters once`, async () => {
      const poster = await sharp({ create: { width: 1600, height: 2000, channels: 3, background: "#ef5014" } }).webp().toBuffer();
      const fetched: string[] = [];
      globalThis.fetch = async url => {
        fetched.push(String(url));
        return new Response(poster, { headers: { "content-type": "image/webp" } });
      };
      const events = Array.from({ length: instagramPublishing.maximum_event_slides }, (_, index) => ({ id: index + 1, source_image_url: posterUrl }));
      const response = await POST(request({ kind: "cover", school: "uwaterloo", local_date: "2026-09-26", body, events: [...events, { id: 99, source_image_url: "https://outside.example/unused.jpg" }] }));
      expect(response.status).toBe(200);
      expect(fetched).toEqual([posterUrl]);
      expect(renderedSlide!.props.model.tiles).toHaveLength(instagramPublishing.maximum_event_slides);
      const prepared = Buffer.from(renderedSlide!.props.model.tiles![0].split(",")[1], "base64");
      const metadata = await sharp(prepared).metadata();
      expect([metadata.width, metadata.height]).toEqual([280, 392]);
      const markup = renderToStaticMarkup(renderedSlide!);
      expect(markup).toContain(body);
      const output = Buffer.from(await response.arrayBuffer());
      const artifact = test.info().outputPath("cover-slide.png");
      writeFileSync(artifact, output);
      await test.info().attach("cover-slide", { path: artifact, contentType: "image/png" });
    });
  }

  test("the outro shows every other event as a miniature card when they all fit", async () => {
    const poster = await sharp({ create: { width: 1600, height: 2000, channels: 3, background: "#ef5014" } }).webp().toBuffer();
    globalThis.fetch = async () => new Response(poster, { headers: { "content-type": "image/webp" } });
    const { OUTRO_GRID_COLUMNS, OUTRO_GRID_ROWS, SLIDE_POSTER_REGIONS } = slideLayout();
    const events = Array.from({ length: OUTRO_GRID_COLUMNS * OUTRO_GRID_ROWS }, (_, index) => ({
      id: index + 1, tz: "America/Toronto", title: `Other event ${index + 1}`, ig_handle: "uwclub",
      location: "SLC Great Hall", dtstart_utc: "2026-10-23T02:00:00Z", source_image_url: posterUrl,
    }));
    const response = await POST(request({ kind: "outro", school: "uwaterloo", events }));
    expect(response.status).toBe(200);
    const model = renderedSlide!.props.model;
    expect(model.cards).toHaveLength(events.length);
    expect(model.hiddenCount).toBe(0);
    expect(model.cards![0]).toMatchObject({
      title: "Other event 1", club: "@uwclub", when: "Thu, Oct 22 · 10:00 PM", location: "SLC Great Hall",
    });
    const prepared = await sharp(Buffer.from(model.cards![0].posterSrc.split(",")[1], "base64")).metadata();
    expect([prepared.width, prepared.height]).toEqual([SLIDE_POSTER_REGIONS.outro.width, SLIDE_POSTER_REGIONS.outro.height]);
    const output = Buffer.from(await response.arrayBuffer());
    expect(await sharp(output).metadata()).toMatchObject({ width: 1080, height: 1350 });
    const artifact = test.info().outputPath("outro-slide.png");
    writeFileSync(artifact, output);
    await test.info().attach("outro-slide", { path: artifact, contentType: "image/png" });
  });

  test("outro cards grow as there are fewer events, ending at the densest two-column grid", async () => {
    const { outroGridLayout }: typeof import("../src/features/admin/components/instagram/slides/SlideTemplates") =
      require("../src/features/admin/components/instagram/slides/SlideTemplates");
    const { OUTRO_GRID_COLUMNS, OUTRO_GRID_ROWS, OUTRO_CARD_MAX_SCALE } = slideLayout();
    const layouts = Array.from({ length: OUTRO_GRID_COLUMNS * OUTRO_GRID_ROWS }, (_, index) => outroGridLayout(index + 1));
    expect(layouts[0]).toMatchObject({ columns: 1, scale: OUTRO_CARD_MAX_SCALE });
    for (let index = 1; index < layouts.length; index += 1) expect(layouts[index].scale).toBeLessThanOrEqual(layouts[index - 1].scale);
    expect(layouts.at(-1)).toMatchObject({ columns: OUTRO_GRID_COLUMNS, scale: 1 });

    globalThis.fetch = async () => new Response(null, { status: 404 });
    for (const count of [1, 3, 6]) {
      const events = Array.from({ length: count }, (_, index) => ({
        id: index + 1, tz: "America/Toronto", title: `Other event ${index + 1}`, ig_handle: "uwclub",
        location: "SLC Great Hall", dtstart_utc: "2026-10-23T02:00:00Z",
      }));
      const response = await POST(request({ kind: "outro", school: "uwaterloo", events }));
      expect(response.status).toBe(200);
      const artifact = test.info().outputPath(`outro-${count}-slide.png`);
      writeFileSync(artifact, Buffer.from(await response.arrayBuffer()));
      await test.info().attach(`outro-${count}-slide`, { path: artifact, contentType: "image/png" });
    }
  });

  test("an overfull outro gives its last cell to counting the rest, and a missing poster becomes a monogram", async () => {
    globalThis.fetch = async () => new Response(null, { status: 404 });
    const { OUTRO_GRID_COLUMNS, OUTRO_GRID_ROWS } = slideLayout();
    const cells = OUTRO_GRID_COLUMNS * OUTRO_GRID_ROWS;
    const events = Array.from({ length: cells + 3 }, (_, index) => ({
      id: index + 1, tz: "America/Toronto", title: `Other event ${index + 1}`, club: "UW Club",
      dtstart_utc: "2026-10-23T02:00:00Z", source_image_url: posterUrl,
    }));
    const response = await POST(request({ kind: "outro", school: "uwaterloo", events }));
    expect(response.status).toBe(200);
    const model = renderedSlide!.props.model;
    expect(model.cards).toHaveLength(cells - 1);
    expect(model.cards!.every(card => card.posterSrc === "")).toBe(true);
    expect(model.hiddenCount).toBe(4);
    const markup = renderToStaticMarkup(renderedSlide!);
    expect(markup).toContain("+4 more");
    // Poster-less cards print the club's monogram instead of an empty well.
    expect(markup).toContain(">UW</div>");
    expect(markup).toContain(model.siteName!);
    const artifact = test.info().outputPath("outro-overfull-slide.png");
    writeFileSync(artifact, Buffer.from(await response.arrayBuffer()));
    await test.info().attach("outro-overfull-slide", { path: artifact, contentType: "image/png" });
  });

  test("an outro and cover never name the window their events were added in", async () => {
    // TMU 2026-12-04: two drafts never posted, so the window was 71.8 hours,
    // which "today" and "24 hours" got wrong. The outro says only that there are
    // more new events (Tony, 2026-12-24).
    const poster = await sharp({ create: { width: 1600, height: 2000, channels: 3, background: "#ef5014" } }).webp().toBuffer();
    globalThis.fetch = async () => new Response(poster, { headers: { "content-type": "image/webp" } });
    const others = Array.from({ length: 10 }, (_, index) => ({
      id: index + 10, tz: "America/Toronto", title: `Other event ${index + 1}`, ig_handle: "tmuclub",
      location: "Student Learning Centre", dtstart_utc: "2026-12-05T23:00:00Z", source_image_url: posterUrl,
    }));
    const headline = { en: "MORE NEW EVENTS", fr: "PLUS DE NOUVEAUX ÉVÉNEMENTS" } as const;
    try {
      for (const language of ["en", "fr"] as const) {
        slideSchoolLanguage = language;
        const outro = await POST(request({ kind: "outro", school: "uwaterloo", events: others }));
        expect(outro.status).toBe(200);
        expect(renderedSlide!.props.model.headline).toBe(headline[language]);
        expect(renderToStaticMarkup(renderedSlide!)).not.toMatch(/24 H|TODAY|AUJOURD/i);
        await attachSlide(`outro-${language}`, outro);
        const events = Array.from({ length: 4 }, (_, index) => ({ id: index + 1, source_image_url: posterUrl }));
        const cover = await POST(request({ kind: "cover", school: "uwaterloo", local_date: "2026-12-04", new_event_count: 29, events }));
        expect(cover.status).toBe(200);
        expect(renderToStaticMarkup(renderedSlide!)).not.toMatch(/24 H|TODAY|AUJOURD/i);
        await attachSlide(`cover-${language}-29`, cover);
      }
    } finally {
      slideSchoolLanguage = "en";
    }
  });

  test("a cover with one new event names it in the singular", async () => {
    const poster = await sharp({ create: { width: 1600, height: 2000, channels: 3, background: "#ef5014" } }).webp().toBuffer();
    globalThis.fetch = async () => new Response(poster, { headers: { "content-type": "image/webp" } });
    const copy = {
      en: { headline: "NEW EVENT TO EXPLORE", body: "Here is one you should know about", swipeLine: "Swipe to see the event" },
      fr: { headline: "NOUVEL ÉVÉNEMENT À DÉCOUVRIR", body: "Un événement sur le campus à découvrir", swipeLine: "Voir l’événement" },
    } as const;
    try {
      for (const language of ["en", "fr"] as const) {
        slideSchoolLanguage = language;
        const cover = await POST(request({ kind: "cover", school: "uwaterloo", local_date: "2026-12-24", new_event_count: 1, events: [{ id: 1, source_image_url: posterUrl }] }));
        expect(cover.status).toBe(200);
        expect(renderedSlide!.props.model).toMatchObject(copy[language]);
        await attachSlide(`cover-${language}-1`, cover);
      }
    } finally {
      slideSchoolLanguage = "en";
    }
  });

  /** Recruiting posts as the backend sends them, one per club. */
  const recruitingPosts = (count: number) => Array.from({ length: count }, (_, index) => ({
    club: `Club ${index + 1}`, ig_handle: `club${index + 1}`, roles: ["Treasurer"], deadline: "2027-01-05", source_image_url: posterUrl,
  }));

  test("the positions slide shows one card per recruiting post with its first roles and last day to apply", async () => {
    const poster = await sharp({ create: { width: 1600, height: 2000, channels: 3, background: "#ef5014" } }).webp().toBuffer();
    globalThis.fetch = async () => new Response(poster, { headers: { "content-type": "image/webp" } });
    const posts = [
      { club: "UW Robotics", ig_handle: "@uwrobotics", roles: ["VP Finance", "VP Marketing", "Events Director", "Webmaster", "First Year Rep"], deadline: "2027-01-05", source_image_url: posterUrl },
      { club: "Debate Society", ig_handle: null, roles: ["A role whose name alone is longer than a card's two title lines can hold", "Judge"], deadline: null, source_image_url: null },
      ...recruitingPosts(8),
    ];
    const expected = {
      en: {
        headline: "NEW CLUB POSITIONS", siteLine: "See all positions on uwaterloo.wat2do.io/positions",
        first: { club: "@uwrobotics", title: "VP Finance, VP Marketing", when: "Apply by Tue, Jan 5", location: "+3 more roles" }, more: "+1 more role",
      },
      fr: {
        headline: "NOUVEAUX POSTES DANS LES CLUBS", siteLine: "Voir tous les postes sur uwaterloo.wat2do.io/positions",
        first: { club: "@uwrobotics", title: "VP Finance, VP Marketing", when: "Avant le mar. 5 janv.", location: "+3 autres postes" }, more: "+1 autre poste",
      },
    } as const;
    try {
      for (const language of ["en", "fr"] as const) {
        slideSchoolLanguage = language;
        const response = await POST(request({ kind: "positions", school: "uwaterloo", posts }));
        expect(response.status).toBe(200);
        const model = renderedSlide!.props.model;
        const { first, more, ...copy } = expected[language];
        expect(model).toMatchObject({ ...copy, hiddenCount: 0 });
        expect(model.cards).toHaveLength(posts.length);
        expect(model.cards![0]).toMatchObject(first);
        // No handle, deadline or poster: the club's name, no date line and its monogram.
        expect(model.cards![1]).toMatchObject({ club: "Debate Society", title: posts[1].roles[0], when: "", location: more, posterSrc: "" });
        expect(renderToStaticMarkup(renderedSlide!)).toContain(copy.siteLine);
        await attachSlide(`positions-${language}`, response);
      }
    } finally {
      slideSchoolLanguage = "en";
    }
  });

  test("more recruiting posts than cards leave the last cell to counting their clubs once each", async () => {
    globalThis.fetch = async () => new Response(null, { status: 404 });
    const { OUTRO_GRID_COLUMNS, OUTRO_GRID_ROWS } = slideLayout();
    const cells = OUTRO_GRID_COLUMNS * OUTRO_GRID_ROWS;
    const posts = recruitingPosts(cells + 2);
    const response = await POST(request({ kind: "positions", school: "uwaterloo", posts }));
    expect(response.status).toBe(200);
    expect(renderedSlide!.props.model.cards).toHaveLength(cells - 1);
    expect(renderedSlide!.props.model).toMatchObject({ hiddenCount: 3, moreLabel: "+3 clubs" });
    await attachSlide("positions-overfull", response);

    // Two posts of one club are one club more to see.
    const repeated = [...posts.slice(0, cells), { ...posts[cells - 1], roles: ["Secretary"] }];
    await POST(request({ kind: "positions", school: "uwaterloo", posts: repeated }));
    expect(renderedSlide!.props.model).toMatchObject({ hiddenCount: 2, moreLabel: "+1 club" });
  });

  test("both grids start right under the headline, each card's text level with its poster", async () => {
    // Tony, 2026-12-24: "for the grid card make them top aligned".
    const poster = await sharp({ create: { width: 1600, height: 2000, channels: 3, background: "#ef5014" } }).webp().toBuffer();
    globalThis.fetch = async () => new Response(poster, { headers: { "content-type": "image/webp" } });
    const event = { id: 1, tz: "America/Toronto", title: "Chess", ig_handle: "club1", dtstart_utc: "2027-01-05T23:00:00Z", source_image_url: posterUrl };
    for (const count of [1, 3, 6, 10]) {
      for (const body of [
        { kind: "outro", events: Array.from({ length: count }, (_, index) => ({ ...event, id: index + 1 })) },
        { kind: "positions", posts: recruitingPosts(count) },
      ]) {
        const response = await POST(request({ ...body, school: "uwaterloo" }));
        expect(response.status).toBe(200);
        const { data, info } = await sharp(Buffer.from(await response.arrayBuffer())).removeAlpha().raw().toBuffer({ resolveWithObject: true });
        /** The first row at or under `from` with a pixel of `matches` between two columns. */
        const firstRow = (from: number, left: number, right: number, matches: (red: number, green: number, blue: number) => boolean) => {
          for (let row = from; row < info.height; row += 1) {
            for (let column = left; column < right; column += 1) {
              const at = (row * info.width + column) * 3;
              if (matches(data[at], data[at + 1], data[at + 2])) return row;
            }
          }
          throw new Error("no such pixel");
        };
        const label = `${body.kind} with ${count}`;
        const card = firstRow(200, 120, 140, (red, green, blue) => red > 245 && green > 245 && blue > 245);
        expect(card, label).toBeLessThanOrEqual(236);
        const posterTop = firstRow(card, 120, 140, (red, green, blue) => red > 220 && green < 110 && blue < 60);
        // The handle is grey: its letters start a few pixels into its line, which grows with the card.
        const textTop = firstRow(card, count > 5 ? 230 : 330, 500, (red, green, blue) => red < 140 && Math.abs(red - green) < 12 && Math.abs(green - blue) < 12);
        expect(textTop - posterTop, label).toBeGreaterThanOrEqual(0);
        expect(textTop - posterTop, label).toBeLessThanOrEqual(14);
      }
    }
  });

  test("a positions slide with no posts is refused", async () => {
    expect((await POST(request({ kind: "positions", school: "uwaterloo", posts: [] }))).status).toBe(400);
    expect((await POST(request({ kind: "positions", school: "uwaterloo" }))).status).toBe(400);
  });

  test("an outro with no other events points to the school's site", async () => {
    const response = await POST(request({ kind: "outro", school: "uwaterloo", events: [] }));
    expect(response.status).toBe(200);
    const model = renderedSlide!.props.model;
    expect(model.cards).toEqual([]);
    expect(renderToStaticMarkup(renderedSlide!)).toContain(model.siteName!);
    const artifact = test.info().outputPath("outro-empty-slide.png");
    writeFileSync(artifact, Buffer.from(await response.arrayBuffer()));
    await test.info().attach("outro-empty-slide", { path: artifact, contentType: "image/png" });
  });
});


test("school carousel loads the cached static photo directly with accessible navigation", () => {
  const html = render(SchoolPhotoCarousel, {});
  expect(html.match(/<img /g)).toHaveLength(1);
  expect(html).toMatch(/src="\/_next\/static\/media\/uwaterloo-convocation-portrait[^"]*"/);
  expect(html).not.toContain("/_next/image?");
  expect(html).not.toContain('loading="lazy"');
  expect(html).toContain('aria-label="contact.photos.previous"');
  expect(html).toContain('aria-label="contact.photos.next"');
  expect(html).toContain('aria-live="polite"');
  expect(html).toContain('object-contain');
  expect(html.match(/<h1 /g)).toHaveLength(1);
  expect(html).toMatch(/<h1[^>]*>contact\.hero<\/h1>/);
  // The greeting uses the measured transparent face, not painted corner glyphs.
  expect(html).toContain('data-slot="event-image-face"');
});

test("school carousel prioritizes matching campus photos without a data request", () => {
  for (const [school, photo] of Object.entries({
    utsg: "utsg-university-college", yorku: "york-stadium-selfie", ocadu: "ocad-sharp-centre",
    tmu: "tmu-reflection", utsc: "utsc-welcome-sign", uwaterloo: "uwaterloo-convocation-portrait",
  })) {
    requestSchool = school;
    try {
      const html = render(SchoolPhotoCarousel, {});
      expect(html).toContain(`src="/_next/static/media/${photo}.webp"`);
      expect(html.match(/<img /g)).toHaveLength(1);
    } finally {
      requestSchool = "uwaterloo";
    }
  }
});

test("Going uses the top-left badge without obscuring posters or detail videos", () => {
  goingSelections = [{ event_id: 42 }];
  try {
    for (const variant of ["card", "detail"]) {
      const html = render(EventCardImage, { event: {
        id: 42, title: "Campus event", occurrences: [], source_image_url: posterUrl,
        source_video_url: variant === "detail" ? "https://media.wat2do.io/event.mp4" : undefined,
        announced_at: new Date().toISOString(),
      }, variant });
      expect(html).toContain("events.going");
      expect(html).toContain("absolute top-0 left-0");
      expect(html).not.toContain("events.new");
      expect(html).toContain('data-slot="event-image-face"');
    }
  } finally {
    goingSelections = [];
  }
  const fresh = render(EventCardImage, { event: {
    id: 42, title: "Campus event", occurrences: [], source_image_url: posterUrl,
    announced_at: new Date().toISOString(),
  }, variant: "card" });
  expect(fresh).toContain("events.new");
  expect(fresh).not.toContain("events.going");
});

test("a featured event's picture shows a named gold star in the top-left corner in place of New, and Going in place of both", () => {
  const { TooltipProvider } = loadComponent("shared/ui/tooltip");
  const picture = (props: Record<string, unknown>) => render(TooltipProvider, { children: createElement(EventCardImage, { event: {
    id: 42, title: "Campus event", occurrences: [], source_image_url: posterUrl, featured: true, announced_at: new Date().toISOString(),
  }, ...props }) });
  for (const variant of ["card", "detail"]) {
    const html = picture({ variant });
    expect(html).toContain("absolute top-0 left-0");
    // A button, so a hover, focus or tap opens its tooltip; the star itself says nothing.
    const star = html.match(/<button[^>]*aria-label="events\.featured"[^>]*>(.*?)<\/button>/);
    expect(star?.[0]).toContain("bg-badge-featured");
    expect(star?.[1]).toMatch(/^<svg[^>]*lucide-star[^>]*aria-hidden="true"/);
    expect(star?.[1]).not.toMatch(/>[^<]+</);
    expect(html).not.toContain("events.new");
  }
  // A preview card is inert: the star keeps its name and is no button.
  const inert = picture({ variant: "card", interactive: false });
  expect(inert).toMatch(/<div[^>]*role="img"[^>]*aria-label="events\.featured"/);
  expect(inert).not.toContain("<button");

  goingSelections = [{ event_id: 42 }];
  try {
    const going = picture({ variant: "card" });
    expect(going).toContain("events.going");
    expect(going).not.toContain("events.featured");
  } finally {
    goingSelections = [];
  }
});

test("a start within 6 hours shows its countdown only once the page has a clock, never in server HTML", () => {
  const nowMs = Date.parse("2026-12-07T18:10:00Z");
  const props = { variant: "card", event: {
    id: 43, title: "Tonight", source_image_url: posterUrl, added_at: "2026-12-01T00:00:00Z",
    occurrences: [{ dtstart_utc: "2026-12-07T21:00:00Z", dtend_utc: null }],
  } };
  // Server render and hydration: the clock is null, so cached HTML never carries a stale countdown.
  expect(render(EventCardImage, props)).not.toContain("events.startsIn");
  currentTimeMs = nowMs;
  try {
    const html = render(EventCardImage, props);
    expect(html).toContain("events.startsIn");
    expect(html).toContain("bg-badge-starts");
    expect(html).toContain("absolute top-0 right-0");
    // A start over 6 hours away gets no countdown; an event on now shows Live instead.
    const later = { ...props, event: { ...props.event, occurrences: [{ dtstart_utc: "2026-12-08T00:11:00Z", dtend_utc: null }] } };
    expect(render(EventCardImage, later)).not.toContain("events.startsIn");
    const live = { ...props, event: { ...props.event, occurrences: [{ dtstart_utc: "2026-12-07T18:00:00Z", dtend_utc: "2026-12-07T20:00:00Z" }] } };
    const liveHtml = render(EventCardImage, live);
    expect(liveHtml).toContain("common.live");
    expect(liveHtml).not.toContain("events.startsIn");
  } finally {
    currentTimeMs = null;
  }
});

test("school photos are compact, correctly oriented WebP assets without embedded metadata", async () => {
  const directory = new URL("../src/assets/", import.meta.url);
  const files = readdirSync(directory).filter((file) => /^(ocad|tmu|utsc|utsg|york)-.*\.webp$/.test(file));
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    const bytes = readFileSync(new URL(file, directory));
    const metadata = await sharp(bytes).metadata();
    expect(metadata.format).toBe("webp");
    expect(Math.max(metadata.width!, metadata.height!)).toBeLessThanOrEqual(1280);
    expect(bytes.length).toBeLessThan(350 * 1024);
    expect(metadata.exif).toBeUndefined();
    expect(metadata.orientation).toBeUndefined();
  }
});


test("About loading preserves the carousel frame, greeting, caption and controls", () => {
  const html = render(SchoolPhotoCarousel, { isLoading: true });
  expect(html).toContain('aria-busy="true"');
  expect(html).toContain('aspect-[4/3]');
  expect(html).toContain('data-slot="skeleton"');
  expect(html).not.toContain('<img ');
  // The loading state streams ahead of the page, so its greeting is no heading: the page's HTML holds one h1.
  expect(html).not.toContain("<h1");
  expect(html.match(/<p aria-hidden="true" class="min-w-0 break-words/g)).toHaveLength(1);
  expect(render(SchoolPhotoCarousel, {}).match(/<h1 /g)).toHaveLength(1);
  expect(html).toContain('University of Waterloo');
  expect(html.match(/disabled=""/g)).toHaveLength(2);
});


for (const variant of ["card", "detail"]) {
  test(`directory ${variant} uses a compact club profile picture`, () => {
    const logo = "https://media.wat2do.io/organization-logos/laurier.jpg";
    const html = render(EventCardImage, { variant, event: {
      id: 42, title: "Laurier event", occurrences: [], added_at: "2026-09-01T00:00:00Z",
      is_directory_event: true, source_image_url: null, club_logo_url: logo,
    }});
    expect(html).toContain(`src="${logo}"`);
    expect(html).toContain("object-contain");
    expect(html).toContain("size-32");
    expect(html).not.toContain("cursor-zoom-in");
  });

  test(`directory ${variant} without a profile picture uses the title fallback`, () => {
    const html = render(EventCardImage, { variant, event: {
      id: 42, title: "Laurier event", occurrences: [], added_at: "2026-09-01T00:00:00Z",
      is_directory_event: true, source_image_url: null, club_logo_url: null,
    }});
    expect(html).toContain('data-slot="event-poster-fallback"');
    expect(html).toContain("Laurier event");
    expect(html).not.toContain('cursor-zoom-in');
  });
}

test("a campus event shows its poster, or its host's own picture when it has none, never a drawn one", () => {
  const event = {
    id: 2, title: "Women's Hockey vs Laurier", occurrences: [], added_at: "2026-12-23T00:00:00Z", is_directory_event: false, sports_game: true,
    category: "Games & Recreation", club: "Athletics", club_id: CAMPUS_OFFICE_ID, club_logo_url: "https://media.wat2do.io/organization-logos/team.jpg",
  };
  const hosted = render(EventCardImage, { variant: "card", event: { ...event, source_image_url: null } });
  expect(hosted).toContain('src="https://media.wat2do.io/organization-logos/team.jpg"');
  expect(hosted).toContain("object-contain");
  const poster = render(EventCardImage, { variant: "card", event: { ...event, source_image_url: posterUrl } });
  expect(poster).toContain(`src="${posterThumbnailUrl}"`);
  expect(poster).not.toContain("organization-logos");
  const plain = render(EventCardImage, { variant: "card", event: { ...event, club_logo_url: null, source_image_url: null } });
  expect(plain).toContain('data-slot="event-poster-fallback"');
});

test("a host that is not a club is marked by its own picture, and by an icon only without one", () => {
  const { NonClubHostIcon } = loadComponent("features/clubs/components/NonClubHostIcon");
  const { TooltipProvider } = loadComponent("shared/ui/tooltip");
  const mark = (src: string) => render(TooltipProvider, { children: createElement(NonClubHostIcon, { avatars: [{ name: "Athletics", src }], badgeFocused: false }) });
  const pictured = mark("https://media.wat2do.io/organization-logos/team.jpg");
  expect(pictured).toContain("organization-logos/");
  expect(pictured).not.toContain("lucide-landmark");
  expect(pictured).toContain('aria-label="clubs.campusHostTooltip"');
  const bare = mark("");
  expect(bare).toContain("lucide-landmark");
  expect(bare).not.toContain("<img");
});

test("ordinary events retain their event poster even with a club profile picture", () => {
  const logo = "https://media.wat2do.io/organization-logos/club.jpg";
  const html = render(EventCardImage, { variant: "card", event: {
    id: 42, title: "Real event poster", occurrences: [], added_at: "2026-09-01T00:00:00Z",
    is_directory_event: false, source_image_url: posterUrl, club_logo_url: logo,
  }});
  expect(html).toContain(`src="${posterThumbnailUrl}"`);
  expect(html).not.toContain(logo);
});

for (const variant of ["card", "detail"]) {
  test(`directory ${variant} prefers event artwork over the club profile picture`, () => {
    const logo = "https://media.wat2do.io/organization-logos/club.jpg";
    const html = render(EventCardImage, { variant, event: {
      id: 19199, title: "Sidewalk Sale", occurrences: [], added_at: "2026-09-01T00:00:00Z",
      is_directory_event: true, source_image_url: posterUrl, club_logo_url: logo,
    }});
    expect(html).toContain(`src="${posterThumbnailUrl}"`);
    expect(html).not.toContain(logo);
    expect(html.includes("cursor-zoom-in")).toBe(variant === "detail");
  });
}


test("a published carousel shows the song the emulator added and links the live post", () => {
  const { InstagramMusicStatus } = loadComponent("features/admin/components/instagram/InstagramMusicStatus");
  const html = render(InstagramMusicStatus, { batch: {
    status: "published", permalink: "https://www.instagram.com/p/ABC123/",
    music_status: "added", music_track: "After Hours by The Weeknd,6:01", music_error: null,
  } });
  expect(html).toContain("admin.instagramPublishing.music.added");
  expect(html).toContain('href="https://www.instagram.com/p/ABC123/"');
  expect(html).not.toMatch(/<(input|select|textarea|button)\b/);
});

test("a draft explains that music is added after it publishes", () => {
  const { InstagramMusicStatus } = loadComponent("features/admin/components/instagram/InstagramMusicStatus");
  const html = render(InstagramMusicStatus, { batch: {
    status: "ready_for_review", permalink: null, music_status: null, music_track: null, music_error: null,
  } });
  expect(html).toContain("admin.instagramPublishing.music.afterPublish");
  expect(html).not.toContain("href=");
});

test("the cover fan draws its cards right to left so the first event sits on top", () => {
  const { CoverSlideTemplate } = loadComponent("features/admin/components/instagram/slides/SlideTemplates");
  const tiles = ["https://a/first.png", "https://a/second.png", "https://a/third.png"];
  const html = render(CoverSlideTemplate, { model: {
    colors: { primary: "#000000", secondary: "#ffd54f" }, logoSrc: "https://a/logo.svg", doodleIcons: [],
    dateLine: "Wednesday, October 21st", newEventCount: 3, headline: "New events", body: "",
    swipeLine: "Swipe", siteLine: "uwaterloo.wat2do.io", tiles,
  } });
  const drawn = tiles.map((tile) => html.indexOf(tile));
  expect(drawn.every((position) => position >= 0)).toBe(true);
  // satori paints in document order, so the last card drawn covers the others.
  expect(drawn[2]).toBeLessThan(drawn[1]);
  expect(drawn[1]).toBeLessThan(drawn[0]);
});

test.describe("School link preview", () => {
  const originalLogo = process.env.NEXT_PUBLIC_INSTAGRAM_COVER_LOGO_SVG;
  test.beforeAll(() => {
    process.env.NEXT_PUBLIC_INSTAGRAM_COVER_LOGO_SVG = readFileSync(new URL("../public/instagram-cover-logo.svg", import.meta.url), "utf8");
  });
  test.afterAll(() => {
    if (originalLogo === undefined) delete process.env.NEXT_PUBLIC_INSTAGRAM_COVER_LOGO_SVG;
    else process.env.NEXT_PUBLIC_INSTAGRAM_COVER_LOGO_SVG = originalLogo;
  });

  test("draws the requesting school's card in its colours and lets the CDN keep it", async () => {
    const { GET } = loadComponent("app/og-image.png/route") as unknown as typeof import("../src/app/og-image.png/route");
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe(`public, max-age=${socialPreviews.cache_max_age_seconds}`);

    const png = Buffer.from(await response.arrayBuffer());
    expect(await sharp(png).metadata()).toMatchObject({ format: "png", width: socialPreviews.width, height: socialPreviews.height });
    const { data } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number) => [...data.subarray((y * socialPreviews.width + x) * 3, (y * socialPreviews.width + x) * 3 + 3)];
    // The school's primary colour fills the card, including behind the wordmark's square.
    expect(pixel(2, 2)).toEqual([0x6b, 0x23, 0x8e]);
    expect(pixel(socialPreviews.width - 3, socialPreviews.height - 3)).toEqual([0x6b, 0x23, 0x8e]);
    // The name, the events line with its date, the address and the wordmark are drawn in the secondary colour.
    let secondary = 0;
    for (let offset = 0; offset < data.length; offset += 3) {
      if (Math.abs(data[offset] - 0xff) + Math.abs(data[offset + 1] - 0xd5) + Math.abs(data[offset + 2] - 0x4f) < 12) secondary += 1;
    }
    expect(secondary).toBeGreaterThan(20_000);
  });
});

test.describe("Event link previews and story pictures", () => {
  const { width, height, event_story_width: storyWidth, event_story_height: storyHeight } = socialPreviews;
  const originals = { fetch: globalThis.fetch, storage: process.env.STORAGE_PUBLIC_BASE_URL };
  const concert = {
    id: 41,
    school: "uwaterloo",
    title: "Winter Concert",
    location: "Humanities Theatre",
    club: "Concert Band",
    club_logo_url: null,
    source_image_url: "https://media.wat2do.io/event-images/concert.png",
    cancelled: false,
    occurrences: [{ dtstart_utc: "2999-12-08T23:00:00Z", dtend_utc: "2999-12-09T01:00:00Z" }],
  } as unknown as Event;
  type Picture = Parameters<typeof eventSharePicturePath>[2];
  const poster = [0x00, 0xaa, 0x55];
  const versionedUrl = (picture: Picture) => `https://uwaterloo.wat2do.io${eventSharePicturePath(41, buildEventShareCard(picturedEvent!, renderedSchool()), picture)}`;

  async function serve(picture: Picture, url = versionedUrl(picture), id = "41"): Promise<Response> {
    const { serveEventPicture } = loadComponent("features/events/lib/eventPictureResponse.server") as unknown as typeof import("../src/features/events/lib/eventPictureResponse.server");
    return serveEventPicture(new Request(url), id, picture);
  }
  /** A served picture, and whether its colour at a point is `colour`, by default within a JPEG's rounding. */
  async function decode(response: Response) {
    const jpeg = Buffer.from(await response.arrayBuffer());
    const { data, info } = await sharp(jpeg).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];
    const near = (x: number, y: number, colour: number[], within = 6) => at(x, y).every((channel, index) => Math.abs(channel - colour[index]) <= within);
    /** How many of the points in an area are another colour than the picture's lower right corner, which every ground runs into. */
    const inked = (left: number, top: number, right: number, bottom: number) => {
      const ground = at(info.width - 4, info.height - 4);
      let found = 0;
      for (let y = top; y < bottom; y += 4) for (let x = left; x < right; x += 4) if (!near(x, y, ground, 40)) found += 1;
      return found;
    };
    return { bytes: jpeg.length, info, near, inked };
  }

  test.beforeEach(async () => {
    process.env.STORAGE_PUBLIC_BASE_URL = "https://media.wat2do.io";
    slideSchoolLanguage = "en";
    schoolReadFails = false;
    picturedEvent = concert;
    const file = await sharp({ create: { width: 800, height: 1000, channels: 3, background: "#00aa55" } }).png().toBuffer();
    globalThis.fetch = async (url) => String(url) === concert.source_image_url
      ? new Response(new Uint8Array(file), { headers: { "Content-Type": "image/png" } })
      : Promise.reject(new Error(`Unexpected request: ${url}`));
  });
  test.afterEach(() => {
    globalThis.fetch = originals.fetch;
    if (originals.storage === undefined) delete process.env.STORAGE_PUBLIC_BASE_URL;
    else process.env.STORAGE_PUBLIC_BASE_URL = originals.storage;
  });

  test("a link preview shows the date and title beside the poster, and is kept while its version is current", async () => {
    const response = await serve("link");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(response.headers.get("cache-control")).toBe(`public, max-age=${socialPreviews.event_image_current_max_age_seconds}`);
    const { bytes, info, near, inked } = await decode(response);
    expect(info).toMatchObject({ width, height });
    expect(bytes).toBeLessThan(socialPreviews.event_image_max_bytes);
    expect(near(920, 315, poster)).toBe(true);
    // The date over the title, both well inside their half.
    expect(inked(40, 56, 600, 324)).toBeGreaterThan(2000);
    expect(inked(40, 362, 660, 580)).toBeGreaterThan(800);
    expect(inked(0, 0, 36, height)).toBe(0);

    // A link to an older version shows the event as it is now, and is asked for again soon.
    const outdated = await serve("link", "https://uwaterloo.wat2do.io/events/41/share.jpg?v=000000000000");
    expect(outdated.status).toBe(200);
    expect(outdated.headers.get("cache-control")).toBe(`public, max-age=${socialPreviews.event_image_stale_max_age_seconds}`);
  });

  test("a story comes in three looks, each with the poster, the words and the mark, clear of the parts Instagram covers", async () => {
    for (const [look, x, y] of [["print", 540, 700], ["poster", 540, 700], ["title", 860, 1400]] as const) {
      const { bytes, info, near, inked } = await decode(await serve(look));
      expect(info).toMatchObject({ width: storyWidth, height: storyHeight });
      expect(bytes).toBeLessThan(socialPreviews.event_story_max_bytes);
      expect(near(x, y, poster), look).toBe(true);
      // Where it is and who runs it, beside the mark.
      expect(inked(60, 1676, 700, 1790), look).toBeGreaterThan(150);
      expect(inked(860, 1676, 1020, 1830), look).toBeGreaterThan(200);
      expect(inked(0, 1840, storyWidth, storyHeight), look).toBe(0);
    }
  });

  test("a poster that cannot be read leaves the title and date, and is tried again soon", async () => {
    globalThis.fetch = async () => { throw new Error("storage is down"); };
    for (const picture of ["link", "print", "poster", "title"] as const) {
      const response = await serve(picture);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe(`public, max-age=${socialPreviews.event_image_stale_max_age_seconds}`);
      const { near, inked, info } = await decode(response);
      expect(near(3, 3, [0x6b, 0x23, 0x8e])).toBe(true);
      expect(inked(40, 40, info.width - 40, info.height - 40)).toBeGreaterThan(5000);
    }
  });

  test("an event that is not there has no picture, and one that cannot be read shows Wat2Do's own", async () => {
    expect((await serve("link", "https://uwaterloo.wat2do.io/events/42/share.jpg", "42")).status).toBe(404);
    expect((await serve("link", "https://uwaterloo.wat2do.io/events/abc/share.jpg", "abc")).status).toBe(404);
    schoolReadFails = true;
    const response = await serve("link");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toMatch(/^https:\/\/.+\.(png|jpg)$/);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

test.describe("Text in shared pictures", () => {
  const originalFetch = globalThis.fetch;
  const missingFonts: unknown[] = [];
  const prepare = async (text: string) => prepareImageText(text, DISPLAY_FACE, { fontTimeoutMs: 1000, onFontError: (error) => missingFonts.push(error) });
  const drawn = (text: ImageText | null) => text && wholeLine(text).text;
  test.beforeEach(() => {
    missingFonts.length = 0;
    globalThis.fetch = async () => { throw new Error("Google Fonts is out of reach"); };
  });
  test.afterEach(() => { globalThis.fetch = originalFetch; });

  test("is set in its largest size that fits, broken where its lines come out even", async () => {
    const room = { width: 400, height: 130, most: 60, least: 30, lineHeight: 1, spill: 0 };
    const set = async (text: string, changes = {}) => {
      const { lines, ...rest } = setImageText((await prepare(text))!, { ...room, ...changes });
      return { ...rest, lines: lines.map((line) => line.text) };
    };
    expect(await set("Winter Concert")).toEqual({ lines: ["Winter Concert"], size: 60, lineHeight: 60, cut: false });
    expect((await set("The Winter Concert at Humanities")).lines).toEqual(["The Winter Concert", "at Humanities"]);
    expect((await set("One word")).size).toBe(60);
    const long = await set("A very long name that goes on and on without ever coming to its end, however small it is set, and then goes on a little more, and on, and on, until nobody reads it any longer, not even the club");
    expect(long).toMatchObject({ size: 30, cut: true });
    expect(long.lines).toHaveLength(4);
    expect(long.lines[3]).toMatch(/…$/);
  });

  test("leaves out the brackets a name ends in before it is cut", async () => {
    const name = (await prepare("Tamil Students' Association (UTSG TSA)"))!;
    const short = (await prepare("Tamil Students' Association"))!;
    expect(cutLine(name, wholeLine(name).width).text).toBe("Tamil Students' Association (UTSG TSA)");
    expect(cutLine(name, wholeLine(name).width - 0.1).text).toBe("Tamil Students' Association");
    expect(cutLine(name, wholeLine(short).width - 0.1).text).toMatch(/^Tamil Students' Associ\p{L}*…$/u);
  });

  test("stacks a title as a poster does, no small word shouting", async () => {
    const { lines, height } = stackImageText((await prepare("Salon de la SAAC"))!, { width: 640, height: 480, lineHeight: 0.8 })!;
    expect(lines.map((line) => line.text)).toEqual(["Salon", "de la SAAC"]);
    expect(lines[0].size).toBeGreaterThan(lines[1].size);
    expect(height).toBeLessThanOrEqual(480);
    expect(stackImageText((await prepare("one two three four five six seven eight nine ten eleven twelve thirteen"))!, { width: 640, height: 480, lineHeight: 0.8 })).toBeNull();
  });

  test("a stacked title keeps one word from outgrowing the rest, and its tails clear of the line below", async () => {
    const stack = async (title: string) => stackImageText((await prepare(title))!, { width: 940, height: 640, lineHeight: 0.8 })!.lines;
    const workshop = await stack("AI Entrepreneurship & AI Agent Winter Workshop");
    const sizes = workshop.map((line) => line.size);
    expect(Math.max(...sizes) / Math.min(...sizes)).toBeLessThan(5.5);
    // Nor does the largest line only go on from the one before.
    expect(workshop[sizes.indexOf(Math.max(...sizes))].text).not.toMatch(/^&/);
    const [lounge, lizards] = await stack("Lounge of Lizards");
    expect(lounge.text).toBe("Lounge");
    expect(lizards.gap).toBeGreaterThan(0);
    expect((await stack("Salon de la SAAC"))[1].gap).toBe(0);
  });

  test("says only what can be drawn", async () => {
    expect(drawn(await prepare("🎉 𝗙𝗿𝗲𝗲 Pizza 🍕"))).toBe("Free Pizza");
    expect(missingFonts).toEqual([]);
    // The script's font cannot be fetched here: what our own face writes stays, unless little of it is left.
    expect(drawn(await prepare("UofT x UBC 대항전"))).toBe("UofT x UBC");
    expect(missingFonts).toHaveLength(1);
    expect(await prepare("春节联欢晚会 2026")).toBeNull();
  });

  const SAMPLES: Record<(typeof JOINED_SCRIPTS)[number], string> = {
    Arabic: "أمسية الشعر گپ ٹھیک", Hebrew: "ערב שירה", Devanagari: "होली मिलन", Bengali: "নববর্ষ উৎসব", Gurmukhi: "ਵਿਸਾਖੀ ਮੇਲਾ", Gujarati: "નવરાત્રી ગરબા",
    Tamil: "பொங்கல் விழா", Telugu: "ఉగాది వేడుక", Kannada: "ರಾಜ್ಯೋತ್ಸವ", Malayalam: "ഓണാഘോഷം", Sinhala: "අලුත් අවුරුද්ද", Thai: "งานสงกรานต์",
  };

  test("writes a script whose letters join with the font packaged for it", async () => {
    for (const script of JOINED_SCRIPTS) {
      const face = parseFace(readFileSync(join(process.cwd(), "public/fonts/slides", `NotoSans${script}-900.ttf`)));
      for (const letter of SAMPLES[script].replaceAll(" ", "")) expect(face.charToGlyphIndex(letter), `${script} ${letter}`).toBeGreaterThan(0);
      expect(drawn(await prepare(SAMPLES[script]))).toBe(SAMPLES[script]);
    }
    expect(missingFonts).toEqual([]);
  });

  test("looks the same however many pictures were drawn before it", async () => {
    // Pango keeps the fonts a thread first found: a font added later came out as boxes on the threads that had drawn.
    const render = async (title: string) => {
      const text = (await prepare(title))!;
      const line = imageTextSvg(text, wholeLine(text).text, { x: text.rightToLeft ? 980 : 20, top: 20, lineHeight: 120, size: 90, color: "#fff" });
      return (await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="160">${line}</svg>`)).raw().toBuffer()).toString("base64");
    };
    await Promise.all(Array.from({ length: 12 }, (_, index) => render(`Winter Concert ${index}`)));
    for (const script of ["Arabic", "Devanagari", "Thai"] as const) {
      const pictures = await Promise.all(Array.from({ length: 12 }, () => render(SAMPLES[script])));
      expect(new Set(pictures).size, script).toBe(1);
    }
  });
});
