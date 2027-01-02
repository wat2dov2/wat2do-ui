import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Page } from "@playwright/test";
import type { NextFixture } from "next/experimental/testmode/playwright.js";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { EVENTS, Gate, VIEWPORTS, installMocks, makeEvent, settle, withFilter } from "./campus-fixture";

/*
 * The events page's map in the built site: a school whose map is its 3D
 * campus with the rest of the world around it, and one with the flat map.
 * Each opens on campus and holds every event that has a place, however far,
 * and says how many have none, with and without a filter. The pictures it
 * takes are kept with the run.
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
/** The titles of the events on campus, as the flat map's pins name them. */
const ON_CAMPUS = EVENTS.slice(0, 8).map(event => event.title).sort();

/** An iPhone's page between Safari's bars, and a laptop. */
const SIZES = { phone: { width: 390, height: 664 }, desktop: VIEWPORTS.desktop };

const FLAT_MAP = ".maplibregl-canvas";
const CAMPUS_MAP = ".campus-world-canvas";
const FLAT_PINS = ".event-map-marker";
const CAMPUS_PINS = ".campus-world-pin";

const backToCampus = (page: Page) => page.getByRole("button", { name: "Back to campus", exact: true });
const notOnMap = (page: Page) => page.getByText(/^Not on the map:/);
const pressCategory = (page: Page, name: string) => withFilter(page, name, chip => chip.click());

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

/** The flat map's pins hold exactly these events. */
async function expectPins(page: Page, expected: string[]) {
  await expect.poll(async () => {
    const labels = await page.locator(FLAT_PINS).evaluateAll(pins => pins.map(pin => pin.getAttribute("aria-label") ?? ""));
    return labels.flatMap(label => label.split(", ")).sort();
  }).toEqual(expected);
}

/**
 * How many events the 3D campus map's pins hold together, on screen or off, at one moment:
 * `evaluateAll` finds the pins first and reads them after, so one joining another in between counts twice.
 */
const heldByPins = (page: Page) => page.evaluate(selector => [...document.querySelectorAll(selector)]
  .reduce((sum, pin) => sum + Number(/\((\d+)\)$/.exec(pin.textContent ?? "")?.[1]), 0), CAMPUS_PINS);

/** No two names on the 3D campus map touch. */
async function expectNamesApart(page: Page) {
  const boxes = await page.locator(`${CAMPUS_PINS}:visible`).evaluateAll(pins => pins.map(pin => ({ name: pin.textContent, box: pin.getBoundingClientRect().toJSON() as DOMRect })));
  const touching = boxes.flatMap((a, index) => boxes.slice(index + 1)
    .filter(b => a.box.left < b.box.right && b.box.left < a.box.right && a.box.top < b.box.bottom && b.box.top < a.box.bottom)
    .map(b => `${a.name} / ${b.name}`));
  expect(touching).toEqual([]);
}

/** Presses a pin where it stands, as a mouse does: click() finds the canvas over a name on a wide page, a press does not. */
async function pressPin(page: Page, name: RegExp) {
  const pin = page.locator(`${CAMPUS_PINS}:visible`).filter({ hasText: name });
  await expect(pin).toHaveCount(1);
  const box = (await pin.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

for (const [size, viewport] of Object.entries(SIZES)) {
  test.describe(`events map (${size})`, () => {
    test.use({ viewport });
    test.slow();

    test("one map holds the 3D campus and every event beyond it", async ({ page, next }) => {
      await openMap(page, next, CAMPUSES.york);
      const canvas = page.locator(CAMPUS_MAP);
      await expect(canvas).toBeVisible();
      // Eight events at seven buildings, and five venues beyond them.
      await expect(page.locator(CAMPUS_PINS)).toHaveCount(12);
      await expect(page.locator("[data-campus-anchor=VH]")).toBeVisible();
      expect(await heldByPins(page)).toBe(13);
      await expect(notOnMap(page)).toHaveText("Not on the map: 3 events (online or no exact place yet)");
      await expect(backToCampus(page)).toHaveCount(0);
      // The rest of the world lies under all of the campus's canvas.
      const surroundings = page.locator(".campus-world-surroundings");
      await expect(surroundings.locator("canvas")).toBeAttached();
      expect(await surroundings.boundingBox()).toEqual(await canvas.boundingBox());
      expect(await surroundings.locator("canvas").boundingBox()).toEqual(await canvas.boundingBox());
      await picture(page, "york-1-campus");
      await expectNamesApart(page);

      await pressPin(page, /^Vari Hall/);
      const card = page.locator(".campus-place-card");
      await expect(card).toContainText("2 events");
      await picture(page, "york-2-building");
      await card.getByRole("button", { name: "Close", exact: true }).click();
      await expect(card).toHaveCount(0);

      // One event at a building and one beyond the campus.
      await pressCategory(page, "Business");
      await expect(page.locator(CAMPUS_PINS)).toHaveCount(2);
      await expect(notOnMap(page)).toHaveCount(0);
      await pressCategory(page, "Business");
      await expect(page.locator(CAMPUS_PINS)).toHaveCount(12);

      // Out over the city: the campus is one pin, the venues in town keep theirs, and no event is lost on the way.
      const zoomOut = async (presses: number) => {
        await canvas.focus();
        for (let press = 0; press < presses; press += 1) await page.keyboard.press("-");
      };
      await zoomOut(14);
      await expect(page.locator("[data-campus-anchor=campus]")).toBeVisible();
      await expect(backToCampus(page)).toHaveCount(0);
      expect(await heldByPins(page)).toBe(13);
      await picture(page, "york-3-city");
      await expectNamesApart(page);

      // A venue off campus opens the same card, and the way back to campus shows while the campus is out of sight.
      await pressPin(page, /^44 Toronto/);
      await expect(card).toContainText("627 King St W");
      await picture(page, "york-4-venue");
      await card.getByRole("button", { name: "Close", exact: true }).click();
      await backToCampus(page).click();
      await expect(page.locator("[data-campus-anchor=VH]")).toBeVisible();
      await expect(backToCampus(page)).toHaveCount(0);

      // Out to the whole world: a few joined pins hold every event, and pressing one goes in to where its places stand apart.
      await zoomOut(40);
      await expect.poll(() => page.locator(CAMPUS_PINS).count()).toBeLessThan(4);
      expect(await heldByPins(page)).toBe(13);
      await picture(page, "york-5-world");
      await expectNamesApart(page);
      await pressPin(page, /^York University/);
      await expect.poll(() => page.locator(CAMPUS_PINS).count()).toBeGreaterThan(2);
      expect(await heldByPins(page)).toBe(13);
      await picture(page, "york-6-pressed-joined-pin");
      await expectNamesApart(page);
    });

    test("a flat map opens on campus and comes back to it", async ({ page, next }) => {
      await openMap(page, next, CAMPUSES.sfu);
      await expect(page.locator(FLAT_MAP)).toBeVisible();
      await expectPins(page, ON_CAMPUS);
      await picture(page, "sfu-1-campus");
      await expect(notOnMap(page)).toHaveText("Not on the map: 3 events (online or no exact place yet)");
      await expect(backToCampus(page)).toBeInViewport({ ratio: 1 });

      await pressCategory(page, "Business");
      await expectPins(page, [EVENTS[2]!.title]);
      await expect(notOnMap(page)).toHaveCount(0);
      await pressCategory(page, "Business");

      const map = (await page.locator(FLAT_MAP).boundingBox())!;
      await page.mouse.move(map.x + map.width / 2, map.y + map.height / 2);
      await page.mouse.down();
      await page.mouse.move(map.x + map.width / 2 - 150, map.y + map.height / 2, { steps: 5 });
      await page.mouse.up();
      await backToCampus(page).click();
      await expectPins(page, ON_CAMPUS);
      await picture(page, "sfu-2-back-on-campus");
    });
  });
}
