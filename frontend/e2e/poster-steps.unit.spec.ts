import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { eventPosterFields, getEventFormDefaults } from "../src/features/events/hooks/useEventForm.utils";
import { readEventPoster, type EventPoster } from "../src/shared/services/uploadService";
import { fillUnchanged } from "../src/shared/utils/fillUnchanged";
import { missingEventDetails } from "../src/shared/utils/posterDetails";

const POSTER: EventPoster = {
  title: "Winter Camping", description: "", location: "MacGregor Point", category: "", price: 0, registration: false,
  occurrences: [{ dtstart_local: "2027-01-29T19:00", dtend_local: "" }],
};

test.describe("what a poster says", () => {
  test("only what the form needs and the poster leaves out is to be checked", () => {
    expect(missingEventDetails(POSTER, "en-US")).toEqual([]);
    expect(missingEventDetails({ ...POSTER, occurrences: [], location: "" }, "en-US")).toEqual([
      { field: "date", value: null },
      { field: "place", value: null },
    ]);
  });

  test("a day without an hour is held as midnight, and its start is to be checked", () => {
    const hourless = { ...POSTER, occurrences: [{ dtstart_local: "2027-01-29T00:00", dtend_local: "" }] };
    expect(missingEventDetails(hourless, "en-US")).toEqual([{ field: "startTime", value: "12:00 AM" }]);
  });

  test("the date of a new form stays while a poster is read, and goes when it names none", () => {
    const form = getEventFormDefaults("America/Toronto");
    const read = (occurrences: EventPoster["occurrences"], complete: boolean) =>
      fillUnchanged(form, form, eventPosterFields({ ...POSTER, occurrences }, complete)).occurrences;
    expect(read([], false)).toEqual(form.occurrences);
    expect(read([], true)).toEqual([{ dtstart_local: "", dtend_local: "", tickets: true }]);
    expect(read(POSTER.occurrences, false)).toEqual([{ dtstart_local: "2027-01-29T19:00", dtend_local: "", tickets: true }]);
  });

  test("the club is the poster's only when it names one of ours", () => {
    expect(eventPosterFields(POSTER, true)).not.toHaveProperty("club_id");
    expect(eventPosterFields({ ...POSTER, club_id: null }, true)).not.toHaveProperty("club_id");
    expect(eventPosterFields({ ...POSTER, club_id: 7 }, true).club_id).toBe(7);
  });

  test("a field somebody typed in is never written over, and the others are filled again and again", () => {
    const opened = { title: "", place: "", tags: [] as string[] };
    const first = { title: "Winter" };
    // Nothing typed yet: the title is the poster's.
    let form = fillUnchanged(opened, opened, first);
    expect(form).toEqual({ title: "Winter", place: "", tags: [] });
    // The place is typed while the rest is read.
    form = { ...form, place: "My house" };
    const before = { ...opened, ...first };
    form = fillUnchanged(form, before, { title: "Winter Camping", place: "MacGregor Point", tags: ["outdoors"] });
    expect(form).toEqual({ title: "Winter Camping", place: "My house", tags: ["outdoors"] });
  });
});

test.describe("sending the poster", () => {
  class FakeRequest {
    static HEADERS_RECEIVED = 2;
    static last: FakeRequest;
    upload: { onprogress?: (event: object) => void; onload?: () => void } = {};
    onreadystatechange?: () => void;
    onprogress?: () => void;
    onload?: () => void;
    onerror?: () => void;
    readyState = 0;
    status = 0;
    responseText = "";
    sent: FormData | null = null;
    opened: string[] = [];
    headers: Record<string, string> = {};
    constructor() { FakeRequest.last = this; }
    open(...opened: string[]) { this.opened = opened; }
    setRequestHeader(name: string, value: string) { this.headers[name] = value; }
    send(body: FormData) { this.sent = body; }
    begin(status: number) {
      this.status = status;
      this.readyState = FakeRequest.HEADERS_RECEIVED;
      this.onreadystatechange?.();
    }
    say(text: string) {
      this.responseText += text;
      this.onprogress?.();
    }
    event(event: object) { this.say(`data: ${JSON.stringify(event)}\n\n`); }
  }
  const original = globalThis.XMLHttpRequest;
  const log = console.error;
  test.beforeEach(() => {
    globalThis.XMLHttpRequest = FakeRequest as unknown as typeof XMLHttpRequest;
    // A connection that is lost is logged.
    console.error = () => {};
  });
  test.afterEach(() => {
    globalThis.XMLHttpRequest = original;
    console.error = log;
  });
  const poster = new File(["poster"], "poster.png", { type: "image/png" });
  const listen = () => {
    const sent: number[] = [];
    const read: [string, boolean][] = [];
    const stored = readEventPoster(poster, "uwaterloo", {
      onSent: (share) => sent.push(share),
      onRead: ({ title }, complete) => read.push([title, complete]),
    });
    return { sent, read, stored, request: FakeRequest.last };
  };

  test("it is sent once all of it is, each detail arrives as it is read, and then where it is stored", async () => {
    const { sent, read, stored, request } = listen();
    expect(request.opened[0]).toBe("POST");
    expect(request.opened[1]).toContain("/ai/parse-event-image?school=uwaterloo");
    // A visitor's poster carries nothing that names anybody.
    expect(request.headers).toEqual({ Accept: "text/event-stream" });
    expect((request.sent?.get("file") as File).name).toBe("poster.png");
    request.upload.onprogress?.({ lengthComputable: true, loaded: 25, total: 100 });
    request.upload.onprogress?.({ lengthComputable: false, loaded: 50, total: 0 });
    request.upload.onprogress?.({ lengthComputable: true, loaded: 100, total: 100 });
    expect(sent).toEqual([0.25]);
    request.upload.onload?.();
    expect(sent).toEqual([0.25, 1]);

    request.begin(200);
    request.event({ type: "reading", form: { title: "Winter Camping é" } });
    await expect.poll(() => read).toEqual([["Winter Camping é", false]]);
    // An event can arrive in two halves.
    const whole = `data: ${JSON.stringify({ type: "read", form: { title: "Winter Camping" } })}\n\n`;
    request.say(whole.slice(0, 30));
    request.say(whole.slice(30));
    request.event({ type: "stored", url: "https://example.com/stored.png" });
    request.onload?.();
    expect(await stored).toBe("https://example.com/stored.png");
    expect(read).toEqual([["Winter Camping é", false], ["Winter Camping", true]]);
  });

  test("a poster that was read but not stored is left for the form to send", async () => {
    const { stored, request } = listen();
    request.begin(200);
    request.event({ type: "read", form: { title: "Winter Camping" } });
    request.event({ type: "stored", url: null });
    request.onload?.();
    expect(await stored).toBeNull();
  });

  test("a refusal keeps the server's words; no connection, and a reading that ends before its last word, fail", async () => {
    const refused = listen();
    refused.request.begin(400);
    refused.request.say(JSON.stringify({ detail: "Choose a smaller image" }));
    refused.request.onload?.();
    await expect(refused.stored).rejects.toThrow("Choose a smaller image");

    const unread = listen();
    unread.request.begin(200);
    unread.request.event({ type: "failed" });
    unread.request.onload?.();
    await expect(unread.stored).rejects.toThrow("Nothing could be read from the poster");

    const offline = listen();
    offline.request.onerror?.();
    await expect(offline.stored).rejects.toThrow("Failed to fetch");

    const lost = listen();
    lost.request.begin(200);
    lost.request.event({ type: "reading", form: { title: "Winter" } });
    await expect.poll(() => lost.read.length).toBe(1);
    lost.request.onerror?.();
    await expect(lost.stored).rejects.toThrow("Nothing could be read from the poster");
  });
});

/** A hook's own file, with React's state kept between draws. */
function drawHook<Exports>(file: string, modules: Record<string, unknown>, globals: object) {
  const source = readFileSync(new URL(file, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS },
  });
  const slots: unknown[] = [];
  let index = 0;
  const react = {
    useCallback: (callback: unknown) => callback,
    useEffect: () => undefined,
    useRef: (current: unknown) => ({ current }),
    useState: (first: unknown) => {
      const slot = index++;
      if (!(slot in slots)) slots[slot] = first;
      return [slots[slot], (next: unknown) => { slots[slot] = next; }];
    },
  };
  const exports = {} as Exports;
  runInNewContext(outputText, {
    exports, Error, Promise, console: { error: () => undefined }, ...globals,
    require: (id: string) => (id === "react" ? react : modules[id]),
  });
  return <Hook>(use: (exports: Exports) => Hook) => {
    index = 0;
    return use(exports);
  };
}

const PNG = new File(["poster"], "poster.png", { type: "image/png" });
const shrinkPhoto = { shrinkPhoto: async (file: File) => file };

type Listener = { onSent: (sent: number) => void; onRead: (poster: object, complete: boolean) => void };
type Reader = { state: object | null; onImageUpload: (event: object) => Promise<void> };

/** The poster hook of a form that opens as soon as a poster is picked. */
function imageParse(parse: (file: File, listener: Listener) => Promise<string | null>, toCheck: object[] = []) {
  const toasts: object[] = [];
  const picked: Promise<string | null>[] = [];
  const read: boolean[] = [];
  const draw = drawHook<{ useImageParse: (options: object) => Reader }>("../src/shared/hooks/useImageParse.ts", {
    "react-i18next": { useTranslation: () => ({ t: (key: string) => key }) },
    "@/shared/config/controlBox": {
      controlBox: { uploads: { eventImageAllowedMimeTypes: ["image/png"], eventImageMaxSizeBytes: 1000 } },
    },
    "@/shared/hooks/use-toast": { toast: (options: object) => toasts.push(options) },
    "@/shared/utils/shrinkPhoto": shrinkPhoto,
  }, {});
  const hook = () => draw(({ useImageParse }) => useImageParse({
    active: true, parse, copy: { failedTitle: "failed", failedDescription: "fill it in" },
    onPicked: (_file: File, stored: Promise<string | null>) => picked.push(stored),
    onRead: (_poster: object, complete: boolean) => { read.push(complete); return toCheck; },
  }));
  return { hook, upload: (file = PNG) => hook().onImageUpload({ target: { files: [file] } }), toasts, picked, read };
}

test("the form opens as soon as a poster is picked, and each step says what is really happening", async () => {
  let hear!: Listener;
  let end!: (stored: string) => void;
  const toCheck = [{ field: "place", value: null }];
  const poster = imageParse((_file, listener) => {
    hear = listener;
    return new Promise((resolve) => { end = resolve; });
  }, toCheck);
  const reading = poster.upload();
  await expect.poll(() => poster.picked.length).toBe(1);
  expect(poster.hook().state).toEqual({ step: "sending", sent: 0 });
  hear.onSent(0.4);
  expect(poster.hook().state).toEqual({ step: "sending", sent: 0.4 });
  hear.onSent(1);
  expect(poster.hook().state).toEqual({ step: "reading" });
  hear.onRead({}, false);
  expect(poster.hook().state).toEqual({ step: "reading" });
  hear.onRead({}, true);
  expect(poster.hook().state).toEqual({ step: "read", toCheck });
  end("https://example.com/stored.png");
  await reading;
  expect(await poster.picked[0]).toBe("https://example.com/stored.png");
  expect(poster.read).toEqual([false, true]);
  // The line above the form says it, so no toast does.
  expect(poster.toasts).toEqual([]);
});

test("a poster that cannot be read says so, and its form stays open with the picture in it", async () => {
  const poster = imageParse(() => Promise.reject(new Error("Nothing could be read from the poster")));
  await poster.upload();
  expect(poster.hook().state).toEqual({ step: "failed", message: "fill it in" });
  expect(poster.toasts).toEqual([]);
  expect(await poster.picked[0]).toBeNull();
});

test("a file the form cannot take is refused before the form opens", async () => {
  const poster = imageParse(() => Promise.reject(new Error("never asked")));
  await poster.upload(new File(["text"], "notes.txt", { type: "text/plain" }));
  await poster.upload(new File(["x".repeat(1001)], "poster.png", { type: "image/png" }));
  expect(poster.toasts).toMatchObject([{ description: "forms.imageTypeError" }, { description: "qrCode.imageSizeError" }]);
  expect(poster.picked).toEqual([]);
  expect(poster.hook().state).toBeNull();
});

test("a picture is sent on its own only when it was not stored while it was read", async () => {
  const sent: string[] = [];
  const draw = drawHook<{ useImageFile: () => {
    holdImage: (file: File, stored?: Promise<string | null>) => void;
    onRemoveImage: () => void;
    storeImage: (saved: string | null) => Promise<string | null>;
  } }>("../src/shared/hooks/useImageFile.ts", {
    "@/shared/services/uploadService": {
      uploadEventImageUnsigned: async (file: File) => { sent.push(file.name); return "https://example.com/sent.png"; },
    },
    "@/shared/utils/shrinkPhoto": shrinkPhoto,
  }, { FileReader: class { readAsDataURL() { /* The preview is the browser tests' to check. */ } } });
  const hook = () => draw(({ useImageFile }) => useImageFile());

  expect(await hook().storeImage("https://example.com/saved.png")).toBe("https://example.com/saved.png");
  hook().holdImage(PNG, Promise.resolve("https://example.com/stored.png"));
  expect(await hook().storeImage(null)).toBe("https://example.com/stored.png");
  expect(sent).toEqual([]);
  hook().holdImage(PNG, Promise.resolve(null));
  expect(await hook().storeImage(null)).toBe("https://example.com/sent.png");
  hook().holdImage(PNG);
  expect(await hook().storeImage(null)).toBe("https://example.com/sent.png");
  expect(sent).toEqual(["poster.png", "poster.png"]);
  hook().onRemoveImage();
  expect(await hook().storeImage(null)).toBeNull();
});
