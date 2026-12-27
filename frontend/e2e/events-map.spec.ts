import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Locator, type Page } from "@playwright/test";
import type { NextFixture } from "next/experimental/testmode/playwright.js";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { EVENTS, Gate, VIEWPORTS, installMocks, makeEvent, settle } from "./campus-fixture";

/*
 * The events page's maps in the built site: a school whose map is its 3D
 * campus, and one with the flat map. Each opens on campus, goes out to every
 * pin and comes back, and says how many events have no place to show, with and
 * without a filter. The pictures it takes are kept with the run.
 */

type Place = [location: string, point: [longitude: number, latitude: number] | null];

/**
 * Sixteen events: eight on campus, five beyond it and three with no point. The
 * fixture's categories repeat every ten events, so Business holds one event on
 * campus and one beyond, and Community Service one on campus and one with no point.
 */
const CAMPUSES = {
  york: {
    slug: "yorku", name: "York University", timezone: "America/Toronto", places: [
      ["Vari Hall A", [-79.503383, 43.772668]], ["Vari Hall 1005", [-79.503383, 43.772668]],
      ["Accolade East 102", [-79.49986, 43.772853]], ["Curtis Lecture Halls I", [-79.505191, 43.773167]],
      ["Vanier College 010", [-79.502228, 43.775527]], ["Life Sciences Building 103", [-79.507899, 43.774133]],
      ["Second Student Centre, 2nd floor", [-79.503499, 43.771453]], ["Schulich Building W141", [-79.498487, 43.773412]],
      ["Glendon Theatre, 2275 Bayview Ave", [-79.37798, 43.72764]], ["44 Toronto, 627 King St W", [-79.40161, 43.64398]],
      ["BMO Centre, London, ON", [-81.2239, 42.98536]], ["Mount St. Louis Moonstone, Coldwater", [-79.6667, 44.62365]],
      ["Montreal, QC", [-73.56981, 45.50318]],
      ["Zoom", null], ["Online", null], ["TBA", null],
    ],
  },
  sfu: {
    slug: "sfu", name: "Simon Fraser University", timezone: "America/Vancouver", places: [
      ["Convocation Mall", [-122.9177, 49.2789]], ["Convocation Mall", [-122.9177, 49.2789]],
      ["W.A.C. Bennett Library", [-122.9181, 49.2801]], ["Academic Quadrangle 3150", [-122.9157, 49.2787]],
      ["Student Union Building", [-122.9196, 49.2788]], ["Lorne Davies Complex", [-122.9216, 49.2794]],
      ["Blusson Hall 10081", [-122.9128, 49.2795]], ["West Mall Centre", [-122.9222, 49.2802]],
      ["SFU Harbour Centre, Vancouver", [-123.1119, 49.2845]], ["Whistler Blackcomb", [-122.9574, 50.1163]],
      ["Victoria Conference Centre", [-123.3694, 48.4209]], ["Kelowna, BC", [-119.496, 49.888]],
      ["Seattle Center", [-122.3517, 47.622]],
      ["Zoom", null], ["Online", null], ["TBA", null],
    ],
  },
} satisfies Record<string, { slug: string; name: string; timezone: string; places: Place[] }>;
type Campus = (typeof CAMPUSES)[keyof typeof CAMPUSES];

const eventsOf = (campus: Campus) => campus.places.map(([location, point], index) =>
  ({ ...makeEvent(index), school: campus.slug, location, map_coordinates: point }));
/** The titles of a campus's events from the first to the last given, as the map's pins name them. */
const titles = (from: number, to: number) => EVENTS.slice(from, to).map(event => event.title).sort();
const ON_CAMPUS = titles(0, 8);
const WITH_A_POINT = titles(0, 13);

/** An iPhone's page between Safari's bars, and a laptop. */
const SIZES = { phone: { width: 390, height: 664 }, desktop: VIEWPORTS.desktop };

const FLAT_MAP = ".maplibregl-canvas";
const CAMPUS_MAP = ".campus-world-canvas";
const FLAT_PINS = ".event-map-marker";
const CAMPUS_PINS = ".campus-world-pin";

const seeAll = (page: Page) => page.getByRole("button", { name: /^See all on the map/ });
const backToCampus = (page: Page) => page.getByRole("button", { name: "Back to campus", exact: true });
const notOnMap = (page: Page) => page.getByText(/^Not on the map:/);
const category = (page: Page, name: string) => page.locator("[data-skeleton-key=filter-bar]:visible").getByRole("button", { name, exact: true });

let tilesLoading = 0;
let lastTileAt = 0;

/** The real flat map while its server answers, so the pictures show what readers see; a plain one when it does not. */
async function serveMapTiles(page: Page) {
  await page.route("https://tiles.openfreemap.org/**", async (route) => {
    tilesLoading += 1;
    const response = await route.fetch({ timeout: 5_000 }).catch(() => null);
    if (response?.ok()) await route.fulfill({ response });
    else if (route.request().url().includes("/styles/")) {
      await route.fulfill({ json: { version: 8, sources: {}, layers: [{ id: "background", type: "background", paint: { "background-color": "#1b1b1f" } }] } });
    } else await route.fulfill({ status: 503 });
    tilesLoading -= 1;
    lastTileAt = Date.now();
  });
}

async function openMap(page: Page, next: NextFixture, campus: Campus) {
  const base = `http://${campus.slug}.wat2do.localhost:3000`;
  const gates = { data: new Gate(), late: new Gate() };
  gates.data.open();
  gates.late.open();
  tilesLoading = 0;
  // Camera flights land at once; the site's default look, dark.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.context().addCookies([{ name: STORAGE_KEYS.THEME, value: "dark", url: base }]);
  const { slug, name, timezone } = campus;
  await installMocks(page, next, gates, () => false, { campus: { slug, name, timezone, events: eventsOf(campus) } });
  await serveMapTiles(page);
  await page.goto(`${base}/events`);
  await page.getByRole("combobox", { name: "Event view" }).click();
  await page.getByRole("option", { name: "Map", exact: true }).click();
}

async function picture(page: Page, name: string) {
  // No tile on its way, nor one asked for since.
  await expect.poll(() => tilesLoading === 0 && Date.now() - lastTileAt > 700, { timeout: 15_000 }).toBe(true);
  await settle(page);
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

/** On screen in full where the page stands: the reader scrolls nothing to reach it. */
async function expectInReach(control: Locator) {
  await expect.soft(control).toBeInViewport({ ratio: 1 });
}

/** The flat map's pins, each inside the map, hold exactly these events. */
async function expectPins(page: Page, expected: string[]) {
  await expect.poll(async () => {
    const labels = await page.locator(FLAT_PINS).evaluateAll(pins => pins.map(pin => pin.getAttribute("aria-label") ?? ""));
    return labels.flatMap(label => label.split(", ")).sort();
  }).toEqual(expected);
  const map = (await page.locator(FLAT_MAP).boundingBox())!;
  for (const pin of await page.locator(FLAT_PINS).all()) {
    const box = (await pin.boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    expect.soft(x > map.x && x < map.x + map.width && y > map.y && y < map.y + map.height, `${await pin.getAttribute("aria-label")} is inside the map`).toBe(true);
  }
}

/** Out to every pin means just that: all of them on screen at once, none below the fold. */
async function expectEveryPinInReach(page: Page, expected: string[]) {
  await expectPins(page, expected);
  for (const pin of await page.locator(FLAT_PINS).all()) await expectInReach(pin);
}

for (const [size, viewport] of Object.entries(SIZES)) {
  test.describe(`events map (${size})`, () => {
    test.use({ viewport });
    test.slow();

    test("a 3D campus leads out to every pin and back", async ({ page, next }) => {
      await openMap(page, next, CAMPUSES.york);
      await expect(page.locator(CAMPUS_MAP)).toBeVisible();
      // Eight events at seven buildings.
      await expect(page.locator(CAMPUS_PINS)).toHaveCount(7);
      await expect(page.locator(`${CAMPUS_PINS}:visible`).first()).toBeVisible();
      await picture(page, "york-1-campus");
      await expect(notOnMap(page)).toHaveText("Not on the map: 3 events (online or no exact place yet)");
      await expect(seeAll(page)).toHaveText("See all on the map (13)");
      await expectInReach(seeAll(page));

      // DIAG
      const vari = page.locator("[data-campus-anchor=VH]");
      console.log("DIAG trial click", await vari.click({ trial: true, timeout: 3000 }).then(() => "ok", error => String(error).slice(0, 700)));
      console.log("DIAG at the pin", JSON.stringify(await vari.evaluate(pin => {
        const box = pin.getBoundingClientRect();
        const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return { box, top: top?.outerHTML.slice(0, 120) };
      })));
      // END DIAG
      const box = (await page.locator("[data-campus-anchor=VH]").boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(page.locator(".campus-place-card")).toBeVisible();
      await picture(page, "york-2-building");
      await page.locator(".campus-place-card").getByRole("button", { name: "Close", exact: true }).click();
      await expect(page.locator(".campus-place-card")).toHaveCount(0);

      // One event at a building and one beyond the campus: the button counts what the filter leaves.
      await category(page, "Business").click();
      await expect(seeAll(page)).toHaveText("See all on the map (2)");
      await expect(page.locator(CAMPUS_PINS)).toHaveCount(1);
      await expect(notOnMap(page)).toHaveCount(0);
      await picture(page, "york-3-campus-filtered");
      await expectInReach(seeAll(page));
      // One at a building and one with no point: nothing lies beyond.
      await category(page, "Business").click();
      await category(page, "Community Service").click();
      await expect(notOnMap(page)).toHaveText("Not on the map: 1 event (online or no exact place yet)");
      await expect(seeAll(page)).toHaveCount(0);
      await category(page, "Community Service").click();

      await seeAll(page).click();
      await expect(page.locator(FLAT_MAP)).toBeVisible();
      await expectEveryPinInReach(page, WITH_A_POINT);
      await picture(page, "york-4-every-pin");
      await expect(notOnMap(page)).toHaveText("Not on the map: 3 events (online or no exact place yet)");
      await expect(seeAll(page)).toHaveCount(0);
      await expectInReach(backToCampus(page));

      await backToCampus(page).click();
      await expect(page.locator(CAMPUS_MAP)).toBeVisible();
      await expect(page.locator(CAMPUS_PINS)).toHaveCount(7);
      await expect(page.locator(`${CAMPUS_PINS}:visible`).first()).toBeVisible();
      await picture(page, "york-5-back-on-campus");
      await expectInReach(seeAll(page));

      await page.reload();
      await expect(page.locator(CAMPUS_MAP)).toBeVisible();
      await picture(page, "york-6-opened-again");
      await notOnMap(page).scrollIntoViewIfNeeded();
      await picture(page, "york-7-line-below");
    });

    test("a flat map goes out to every pin and back", async ({ page, next }) => {
      await openMap(page, next, CAMPUSES.sfu);
      await expect(page.locator(FLAT_MAP)).toBeVisible();
      await expectPins(page, ON_CAMPUS);
      await picture(page, "sfu-1-campus");
      await expect(notOnMap(page)).toHaveText("Not on the map: 3 events (online or no exact place yet)");
      await expect(seeAll(page)).toHaveText("See all on the map (13)");
      await expectInReach(seeAll(page));
      await expectInReach(backToCampus(page));

      await category(page, "Business").click();
      await expect(seeAll(page)).toHaveText("See all on the map (2)");
      await expect(notOnMap(page)).toHaveCount(0);
      await seeAll(page).click();
      await expectEveryPinInReach(page, [EVENTS[2]!.title, EVENTS[12]!.title].sort());
      await picture(page, "sfu-2-every-pin-filtered");
      await category(page, "Business").click();

      await seeAll(page).click();
      await expectEveryPinInReach(page, WITH_A_POINT);
      await picture(page, "sfu-3-every-pin");

      await backToCampus(page).click();
      await expectPins(page, ON_CAMPUS);
      await picture(page, "sfu-4-back-on-campus");

      await page.reload();
      await expect(page.locator(FLAT_MAP)).toBeVisible();
      await picture(page, "sfu-5-opened-again");
      await notOnMap(page).scrollIntoViewIfNeeded();
      await picture(page, "sfu-6-line-below");
    });

    // DIAG
    for (const keep of [false, true]) test(`diag band, buffer kept ${keep}`, async ({ page, next }) => {
      if (keep) await page.addInitScript(() => {
        const getContext = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, options?: object) {
          return getContext.call(this, type as "webgl2", { ...options, preserveDrawingBuffer: true });
        } as typeof getContext;
      });
      await openMap(page, next, CAMPUSES.sfu);
      await expectPins(page, ON_CAMPUS);
      await notOnMap(page).scrollIntoViewIfNeeded();
      await picture(page, `diag-${keep}-line-below`);
      console.log("DIAG canvas", size, keep, JSON.stringify(await page.locator(FLAT_MAP).evaluate((node) => {
        const canvas = node as HTMLCanvasElement;
        const copy = document.createElement("canvas");
        [copy.width, copy.height] = [canvas.width, canvas.height];
        const context = copy.getContext("2d")!;
        context.drawImage(canvas, 0, 0);
        const { data } = context.getImageData(0, 0, copy.width, copy.height);
        // The last row holding more than one colour, and the last holding any.
        let drawn = -1, opaque = -1;
        for (let y = 0; y < copy.height; y += 1) {
          const colours = new Set<number>();
          for (let x = 0; x < copy.width; x += 1) {
            const i = (y * copy.width + x) * 4;
            if (data[i + 3]) opaque = y;
            colours.add(data[i]! * 65536 + data[i + 1]! * 256 + data[i + 2]!);
          }
          if (colours.size > 1) drawn = y;
        }
        const map = canvas.closest(".maplibregl-map")!.getBoundingClientRect();
        return { css: [canvas.clientWidth, canvas.clientHeight], buffer: [canvas.width, canvas.height], top: canvas.getBoundingClientRect().top, map: [map.top, map.height], drawn, opaque, dpr: devicePixelRatio };
      })));
      await page.locator(FLAT_MAP).evaluate(node => (node as HTMLElement).focus({ preventScroll: true }));
      await page.keyboard.press("=");
      await page.waitForTimeout(800);
      await picture(page, `diag-${keep}-after-zoom`);
    });
    // END DIAG
  });
}
