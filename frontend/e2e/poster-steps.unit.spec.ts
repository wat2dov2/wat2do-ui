import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { parseEventImage } from "../src/shared/services/uploadService";
import type { EventFormData } from "../src/shared/types";
import { eventPosterDetails, positionPosterDetails, type PosterDetail } from "../src/shared/utils/posterDetails";

const start = (dtstart_local: string, dtend_local = "") => ({ dtstart_local, dtend_local, tickets: true });

test.describe("what a poster said", () => {
  // 11:20 in Toronto.
  const read = { askedAt: Date.parse("2026-12-24T16:20:00Z"), answeredAt: Date.parse("2026-12-24T16:20:09Z") };
  const details = (answer: Partial<EventFormData>) =>
    eventPosterDetails({ title: "Winter Camping", location: "", occurrences: [], ...answer }, read, "en-US");

  test("its title, day and place come from the answer, and a missing one is missing", () => {
    expect(details({ location: " MacGregor Point ", occurrences: [start("2027-01-29T19:00")] })).toEqual([
      { field: "title", value: "Winter Camping" },
      { field: "date", value: "Fri, Jan 29", unsure: false },
      { field: "place", value: "MacGregor Point" },
    ]);
    expect(details({}).map(({ field, value }) => [field, value])).toEqual([
      ["title", "Winter Camping"], ["date", null], ["place", null],
    ]);
  });

  test("more days are counted, two times on one day are one", () => {
    const occurrences = [start("2027-01-29T12:00"), start("2027-01-29T19:00"), start("2027-01-30T19:00"), start("2027-02-05T19:00")];
    expect(details({ occurrences })[1].value).toBe("Fri, Jan 29 (+2)");
  });

  test("the server's stand-in for a poster with no date is never shown as found", () => {
    const unsure = (occurrences: EventFormData["occurrences"], during = read) =>
      eventPosterDetails({ title: "", location: "", occurrences }, during, "en-US")[1].unsure;
    // The next whole hour in UTC, with no end.
    expect(unsure([start("2026-12-24T17:00")])).toBe(true);
    // Asked before an hour turned and answered after it.
    const over = { askedAt: Date.parse("2026-12-24T16:59:50Z"), answeredAt: Date.parse("2026-12-24T17:00:05Z") };
    expect(unsure([start("2026-12-24T17:00")], over)).toBe(true);
    expect(unsure([start("2026-12-24T18:00")], over)).toBe(true);
    expect(unsure([start("2026-12-24T18:00")])).toBe(false);
    expect(unsure([start("2026-12-24T17:00", "2026-12-24T19:00")])).toBe(false);
    expect(unsure([start("2026-12-24T17:00"), start("2026-12-31T17:00")])).toBe(false);
  });

  test("a position's deadline is its own day in every time zone, and days read in the reader's language", () => {
    expect(positionPosterDetails({ title: "Events lead", location: null, deadline_date: "2027-01-29" }, "fr")).toEqual([
      { field: "title", value: "Events lead" },
      { field: "deadline", value: "ven. 29 janv." },
      { field: "place", value: null },
    ]);
    expect(positionPosterDetails({ title: "", location: "", deadline_date: null }, "en-US").map(({ value }) => value)).toEqual([null, null, null]);
  });
});

test.describe("sending the poster", () => {
  class FakeRequest {
    static last: FakeRequest;
    upload: { onprogress?: (event: object) => void; onload?: () => void } = {};
    onload?: () => void;
    onerror?: () => void;
    status = 0;
    responseText = "";
    sent: FormData | null = null;
    opened: string[] = [];
    constructor() { FakeRequest.last = this; }
    open(...opened: string[]) { this.opened = opened; }
    setRequestHeader() { throw new Error("a visitor's poster carries no header"); }
    send(body: FormData) { this.sent = body; }
    answer(status: number, body: object) {
      this.status = status;
      this.responseText = JSON.stringify(body);
      this.onload?.();
    }
  }
  const original = globalThis.XMLHttpRequest;
  test.beforeEach(() => { globalThis.XMLHttpRequest = FakeRequest as unknown as typeof XMLHttpRequest; });
  test.afterEach(() => { globalThis.XMLHttpRequest = original; });
  const poster = new File(["poster"], "poster.png", { type: "image/png" });

  test("it is sent only when all of it is, and the answer is the server's", async () => {
    const sent: number[] = [];
    const answer = parseEventImage(poster, "uwaterloo", (share) => sent.push(share));
    const request = FakeRequest.last;
    expect(request.opened[0]).toBe("POST");
    expect(request.opened[1]).toContain("/ai/parse-event-image?school=uwaterloo");
    expect((request.sent?.get("file") as File).name).toBe("poster.png");
    request.upload.onprogress?.({ lengthComputable: true, loaded: 25, total: 100 });
    request.upload.onprogress?.({ lengthComputable: false, loaded: 50, total: 0 });
    request.upload.onprogress?.({ lengthComputable: true, loaded: 100, total: 100 });
    expect(sent).toEqual([0.25]);
    request.upload.onload?.();
    expect(sent).toEqual([0.25, 1]);
    request.answer(200, { title: "Winter Camping" });
    expect(await answer).toEqual({ title: "Winter Camping" });
  });

  test("a refusal keeps the server's words, and no connection fails", async () => {
    const refused = parseEventImage(poster, "uwaterloo", () => undefined);
    FakeRequest.last.answer(400, { detail: "No event on this image" });
    await expect(refused).rejects.toThrow("No event on this image");
    const offline = parseEventImage(poster, "uwaterloo", () => undefined);
    FakeRequest.last.onerror?.();
    await expect(offline).rejects.toThrow("Failed to fetch");
  });
});

type Hook = {
  isParsing: boolean;
  progress: { preview: string; sent: number } | null;
  details: PosterDetail[] | null;
  onImageUpload: (event: object) => Promise<void>;
};
type Parse = (file: File, onProgress?: (sent: number) => void) => Promise<PosterDetail[] | void>;

/** The poster hook, with React's state kept between draws. */
function imageParse(quickUi: boolean, parse: Parse) {
  const source = readFileSync(new URL("../src/shared/hooks/useImageParse.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS },
  });
  const slots: unknown[] = [];
  let index = 0;
  const toasts: { title: string }[] = [];
  const revoked: string[] = [];
  const modules: Record<string, unknown> = {
    react: {
      useCallback: (callback: unknown) => callback,
      useEffect: () => undefined,
      useRef: (current: unknown) => ({ current }),
      useState: (first: unknown) => {
        const slot = index++;
        if (!(slot in slots)) slots[slot] = first;
        return [slots[slot], (next: unknown) => { slots[slot] = next; }];
      },
    },
    "react-i18next": { useTranslation: () => ({ t: (key: string) => key }) },
    "@/shared/config/controlBox": {
      controlBox: { uploads: { eventImageAllowedMimeTypes: ["image/png"], eventImageMaxSizeBytes: 1000 } },
    },
    "@/shared/hooks/use-toast": { toast: (options: { title: string }) => toasts.push(options) },
    "@/shared/store/quickUi.store": { useQuickUi: () => quickUi },
  };
  const exports = {} as { useImageParse: (options: object) => Hook };
  runInNewContext(outputText, {
    exports, Error, console: { error: () => undefined },
    require: (id: string) => modules[id],
    URL: { createObjectURL: () => "blob:poster", revokeObjectURL: (preview: string) => revoked.push(preview) },
  });
  let settled = 0;
  const hook = () => {
    index = 0;
    return exports.useImageParse({
      active: true, parse, onSettled: () => { settled += 1; },
      copy: { failedTitle: "failed", failedDescription: "", extracted: "" },
    });
  };
  const upload = () =>
    hook().onImageUpload({ target: { files: [new File(["poster"], "poster.png", { type: "image/png" })] } });
  return { hook, upload, toasts, revoked, settled: () => settled };
}

const FOUND: PosterDetail[] = [{ field: "title", value: "Winter Camping" }];

test("the poster and its real progress show while it is read, then what it said", async () => {
  let progress: ((sent: number) => void) | undefined;
  let answer!: (found: PosterDetail[]) => void;
  const poster = imageParse(true, (_file, onProgress) => {
    progress = onProgress;
    return new Promise((resolve) => { answer = resolve; });
  });
  const reading = poster.upload();
  expect(poster.hook().progress).toEqual({ preview: "blob:poster", sent: 0 });
  progress?.(0.4);
  expect(poster.hook().progress?.sent).toBe(0.4);
  progress?.(1);
  expect(poster.hook().progress?.sent).toBe(1);
  expect(poster.hook().details).toBeNull();
  expect(poster.settled()).toBe(0);
  answer(FOUND);
  await reading;
  expect(poster.hook()).toMatchObject({ isParsing: false, progress: null, details: FOUND });
  expect(poster.settled()).toBe(1);
  // The list at the top of the form says it, so no toast does.
  expect(poster.toasts).toEqual([]);
  expect(poster.revoked).toEqual(["blob:poster"]);
});

test("a poster that cannot be read says so and lists nothing", async () => {
  const poster = imageParse(true, () => Promise.reject(new Error("No event on this image")));
  await poster.upload();
  expect(poster.toasts).toMatchObject([{ title: "failed", description: "No event on this image" }]);
  expect(poster.hook()).toMatchObject({ isParsing: false, progress: null, details: null });
  expect(poster.settled()).toBe(1);
});

test("without the preview, reading a poster asks for no progress and ends in the toast", async () => {
  const asked: unknown[] = [];
  const poster = imageParse(false, async (_file, onProgress) => { asked.push(onProgress); });
  const reading = poster.upload();
  expect(poster.hook()).toMatchObject({ isParsing: true, progress: null });
  await reading;
  expect(asked).toEqual([undefined]);
  expect(poster.toasts).toMatchObject([{ title: "common.success" }]);
  expect(poster.hook().details).toBeNull();
});
