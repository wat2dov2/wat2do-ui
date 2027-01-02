import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { CDPSession, Locator, Page } from "@playwright/test";

/** Kept on the chapter's end, where the next one fades in over it. */
const TAIL = 0.2;
const OUT = "film/out";

interface Chapter { id: string; label: string; seconds: number; lines: { id: string; text: string; at: number; ends: number }[] }
const PLAN = JSON.parse(readFileSync("film/plan.json", "utf8")) as Chapter[];

const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

interface Camera { side: string; frames: { at: number; data: string }[]; session: CDPSession }

/** One chapter of the film: what happens in it waits for what is said. */
export class Take {
  private readonly chapter: Chapter;
  private readonly cameras: Camera[] = [];
  private began = 0;

  constructor(id: string) {
    this.chapter = PLAN.find((chapter) => chapter.id === id)!;
  }

  /** Every new picture of these pages is kept with its time. */
  async begin(pages: Record<string, Page>): Promise<void> {
    for (const [side, page] of Object.entries(pages)) {
      const session = await page.context().newCDPSession(page);
      const camera: Camera = { side, frames: [], session };
      session.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
        camera.frames.push({ at: metadata.timestamp!, data });
        void session.send("Page.screencastFrameAck", { sessionId }).catch(() => undefined);
      });
      await session.send("Page.startScreencast", { format: "jpeg", quality: 92, everyNthFrame: 1 });
      this.cameras.push(camera);
    }
    await wait(400);
    this.began = Date.now();
  }

  /** Until this many seconds after the line starts. */
  async at(line: string, plus = 0): Promise<void> {
    const due = (this.chapter.lines.find(({ id }) => id === line)!.at + plus) * 1000;
    const late = Date.now() - this.began - due;
    if (late > 0) console.log(`LATE ${this.chapter.id} ${line}+${plus}: ${Math.round(late)} ms`);
    else await wait(-late);
  }

  async end(): Promise<void> {
    const length = this.chapter.seconds + TAIL;
    const over = (Date.now() - this.began) / 1000 - length;
    if (over > 0) console.log(`OVER ${this.chapter.id}: ${over.toFixed(2)} s`);
    else await wait(-over * 1000 + 100);
    mkdirSync(OUT, { recursive: true });
    for (const { side, frames, session } of this.cameras) {
      await session.send("Page.stopScreencast");
      const name = `${this.chapter.id}-${side}`;
      const folder = `film/frames/${name}`;
      mkdirSync(folder, { recursive: true });
      const start = this.began / 1000;
      const first = Math.max(0, frames.findLastIndex(({ at }) => at <= start));
      const kept = frames.slice(first).filter(({ at }, index) => index === 0 || at < start + length);
      const list = ["ffconcat version 1.0"];
      kept.forEach(({ at, data }, index) => {
        writeFileSync(`${folder}/${index}.jpg`, Buffer.from(data, "base64"));
        const from = index === 0 ? start : at;
        const to = kept[index + 1]?.at ?? start + length;
        list.push(`file ${index}.jpg`, `duration ${Math.max(0.001, to - from).toFixed(4)}`);
      });
      list.push(`file ${kept.length - 1}.jpg`);
      writeFileSync(`${folder}/list.txt`, list.join("\n"));
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-i", `${folder}/list.txt`, "-vf", "fps=30,scale=in_range=pc:out_range=tv,format=yuv420p", "-t", String(length), "-c:v", "libx264", "-preset", "veryfast", "-crf", "12", `${OUT}/${name}.mp4`]);
      const size = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", `${OUT}/${name}.mp4`]).toString().trim();
      console.log(`TAKE ${name} ${size}: ${kept.length} pictures in ${length.toFixed(1)} s`);
    }
  }
}

/** Shows where a finger touches, as a screen recording of a phone does. */
export const showTouches = (page: Page) => page.addInitScript(() => {
  const dots = new Map<number, HTMLElement>();
  addEventListener("touchstart", (event) => {
    for (const { identifier, clientX, clientY } of event.changedTouches) {
      const dot = document.createElement("div");
      dot.setAttribute("aria-hidden", "true");
      Object.assign(dot.style, {
        position: "fixed", left: `${clientX - 22}px`, top: `${clientY - 22}px`, width: "44px", height: "44px", borderRadius: "50%",
        background: "rgba(150,150,150,.5)", border: "2px solid rgba(255,255,255,.85)", boxSizing: "border-box", pointerEvents: "none", zIndex: "2147483647",
      });
      document.documentElement.append(dot);
      dot.animate([{ transform: "scale(.6)", opacity: 0 }, { transform: "scale(1)", opacity: 1 }], { duration: 90 });
      dots.set(identifier, dot);
    }
  }, { capture: true, passive: true });
  const lift = (event: TouchEvent) => {
    for (const { identifier } of event.changedTouches) {
      const dot = dots.get(identifier);
      dots.delete(identifier);
      dot?.animate([{ opacity: 1 }, { opacity: 1, offset: 0.55 }, { opacity: 0, transform: "scale(1.15)" }], { duration: 420, fill: "forwards" }).finished.then(() => dot.remove(), () => dot.remove());
    }
  };
  addEventListener("touchend", lift, { capture: true, passive: true });
  addEventListener("touchcancel", lift, { capture: true, passive: true });
});

export async function tap(page: Page, target: Locator): Promise<void> {
  const { x, y, width, height } = (await target.boundingBox())!;
  await page.touchscreen.tap(x + width / 2, y + height / 2);
}

/** Holds a finger on it until its menu is there. */
export async function hold(page: Page, target: Locator): Promise<void> {
  const session = await page.context().newCDPSession(page);
  const { x, y, width, height } = (await target.boundingBox())!;
  await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x + Math.min(width / 2, 70), y: y + height / 2 }] });
  await page.getByRole("menu").waitFor();
  await wait(150);
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await session.detach();
}

/** Types this text within so many seconds. */
export async function type(page: Page, text: string, seconds: number): Promise<void> {
  const letters = [...text];
  const start = Date.now();
  for (const [index, letter] of letters.entries()) {
    const due = start + (index * seconds * 1000) / letters.length;
    await wait(Math.max(0, due - Date.now()));
    await page.keyboard.insertText(letter);
  }
}

/** Scrolls as a thumb does. */
export const glide = (target: Locator, by: number, seconds: number) => target.evaluate((node, [distance, length]) => new Promise<void>((resolve) => {
  const from = node.scrollTop;
  const start = performance.now();
  const step = (now: number) => {
    const part = Math.min(1, (now - start) / (length! * 1000));
    node.scrollTop = from + distance! * (part < 0.5 ? 4 * part ** 3 : 1 - (-2 * part + 2) ** 3 / 2);
    if (part < 1) requestAnimationFrame(step); else resolve();
  };
  requestAnimationFrame(step);
}), [by, seconds] as const);
