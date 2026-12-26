import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import discoveryControls from "../../backend/controlbox/discovery_cache.json" with { type: "json" };
import logo from "../src/assets/wat2do-logo-mask.json" with { type: "json" };

const SCRIPT = fileURLToPath(new URL("../scripts/build-event-mosaic.mjs", import.meta.url));
const SCHOOL = "demo";

/**
 * Runs the real build for one school whose events, all over, have these
 * posters: `/<logo letter>.png` is a poster in that logo colour, `/dropped.png`
 * closes the connection and any other path is not there. With `liveSchools`
 * it builds that many schools, which it has to ask the API for, instead.
 */
async function buildMosaic(posters: (origin: string) => string[], liveSchools?: number) {
  const colours = new Map(await Promise.all(Object.entries(logo.colours).map(async ([letter, background]) =>
    [`/${letter}.png`, await sharp({ create: { width: 40, height: 40, channels: 3, background } }).png().toBuffer()] as const)));
  let events: object[] = [];
  const server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url ?? "/", "http://localhost");
    const poster = colours.get(pathname);
    if (pathname === "/dropped.png") request.socket.destroy();
    else if (poster) response.end(poster);
    else if (pathname === "/schools") response.end(JSON.stringify(
      Array.from({ length: Math.min(liveSchools ?? 0, Number(searchParams.get("limit"))) }, (_, index) => ({ slug: `school-${index}` }))));
    else if (pathname === "/events/") response.end(JSON.stringify({ items: events, total_pages: 1 }));
    else if (pathname === "/positions/") response.end(JSON.stringify({ items: [], total_pages: 1 }));
    else response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  events = posters(origin).map((source_image_url, index) => ({
    id: index + 1, title: `Event ${index + 1}`, source_image_url, occurrences: [{ dtstart_utc: "2026-01-10T18:00:00Z" }],
  }));
  const folder = await mkdtemp(path.join(tmpdir(), "event-mosaic-"));
  try {
    const run = await new Promise<{ code: number; output: string }>((resolve) => {
      execFile(process.execPath, [SCRIPT, "--folder", folder, "--api", origin, ...(liveSchools === undefined ? ["--school", SCHOOL] : [])], (error, stdout, stderr) =>
        resolve({ code: error ? Number(error.code) : 0, output: stdout + stderr }));
    });
    const site = path.join(folder, "site");
    const files = Object.fromEntries(await Promise.all((await readdir(site)).map(async (name) => [name, await readFile(path.join(site, name), "utf8")] as const)));
    return { ...run, files };
  } finally {
    server.close();
    await rm(folder, { recursive: true });
  }
}

test("posters that cannot be read are skipped and counted, and the school keeps the rest", async () => {
  const { code, output, files } = await buildMosaic((origin) => [
    "./image-0.jpg",
    `${origin}/missing.png`,
    `${origin}/dropped.png`,
    ...Array.from({ length: 120 }, (_, index) => `${origin}/${"bkn"[index % 3]}.png?${index}`),
  ]);
  expect(output).toContain("demo: 123 posters (0 positions), 3 skipped, 120 packed");
  expect(code).toBe(0);
  const { version, posters } = JSON.parse(files["demo.json"]);
  expect(posters).toHaveLength(120);
  // The cards stay in step with the posters, so a skipped one has none either.
  const events: { source_image_url: string }[] = JSON.parse(files[`demo-${version}-events.json`]).events;
  expect(events).toHaveLength(120);
  expect(events.every(({ source_image_url }) => /\/[bkn]\.png/.test(source_image_url))).toBe(true);
});

test("a school none of whose posters can be read fails and writes nothing over its last mosaic", async () => {
  const { code, output, files } = await buildMosaic((origin) => ["./image-0.jpg", `${origin}/missing.png`]);
  expect(output).toContain("demo: none of its 2 posters could be read");
  expect(code).toBe(1);
  expect(files).toEqual({});
});

test("the nightly build covers every live school, past fifty of them too", async () => {
  const { code, files } = await buildMosaic(() => [], 60);
  expect(code).toBe(0);
  // A school without posters gets the pointer that says so, which its login page reads.
  expect(Object.keys(files).sort()).toEqual(Array.from({ length: 60 }, (_, index) => `school-${index}.json`).sort());
  expect(new Set(Object.values(files))).toEqual(new Set(['{"posters":[]}']));
});

test("a list of schools that may be cut off fails the build instead of leaving schools out", async () => {
  const { code, output, files } = await buildMosaic(() => [], discoveryControls.maximum_school_count + 1);
  expect(output).toContain("The list of schools may be truncated");
  expect(code).toBe(1);
  expect(files).toEqual({});
});
