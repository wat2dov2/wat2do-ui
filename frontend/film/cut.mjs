// Puts the chapters under their labels and behind each other: film/event-chat.mp4, without its voice.
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { promisify } from "node:util";
import { chromium } from "@playwright/test";

const run = promisify(execFile);
const TAIL = 0.2;
const PLAN = JSON.parse(readFileSync("film/plan.json", "utf8"));
const phone = (x, who) => ({ x, y: 70, w: 412, h: 892, r: 46, who });
const phones = (left, right) => [phone(884, left), phone(1366, right)];
const CLUB = "The club's team";
const PLACES = {
  one: phones("Ana", "Ben"), first: phones("Ana", "Ben"), live: phones("Ana", "Ben"), hold: phones("Ana", "Ben"), host: phones("Ana", CLUB),
  back: phones("Ana", "Ben"), signal: phones("Ana", "Ben"), safe: phones("Ana", "Ben"), run: phones("Ana", CLUB), change: phones("Ana", "Ben"),
  wide: [{ x: 538, y: 240, w: 812, h: 522, r: 14, who: "Ben, on a laptop" }, phone(1400, "Omar, in Arabic")], only: phones("Your account", "Everyone else"),
};
mkdirSync("film/work", { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
await page.goto(`file://${process.cwd()}/film/stage.html`);
await page.evaluate(() => document.fonts.load("700 20px Satoshi"));
const ffmpeg = (...args) => run("ffmpeg", ["-y", "-loglevel", "error", ...args]);
const jobs = [];
for (const { id, label, seconds, lines } of PLAN) {
  const places = PLACES[id];
  const inputs = ["-f", "lavfi", "-i", `color=0xf1f1ef:s=1920x1080:r=30:d=${seconds + TAIL}`, "-i", `film/out/${id}-left.mp4`, "-i", `film/out/${id}-right.mp4`];
  const graph = places.map(({ w, h }, index) => `[${index + 1}]scale=${w}:${h}:flags=lanczos,setsar=1[s${index}]`);
  graph.push(`[0][s0]overlay=${places[0].x}:${places[0].y}[a]`, `[a][s1]overlay=${places[1].x}:${places[1].y}[t0]`);
  for (const [index, { id: line, text }] of lines.entries()) {
    await page.evaluate((state) => window.show(state), { label, text, places });
    const still = `film/work/${id}-${line}.png`;
    await page.screenshot({ path: still, omitBackground: true });
    inputs.push("-i", still);
    const from = index === 0 ? 0 : lines[index].at - 0.1;
    const to = lines[index + 1] ? lines[index + 1].at - 0.1 : 999;
    graph.push(`[t${index}][${index + 3}]overlay=0:0:enable='gte(t,${from})*lt(t,${to})'[t${index + 1}]`);
  }
  jobs.push(() => ffmpeg(...inputs, "-filter_complex", graph.join(";"), "-map", `[t${lines.length}]`, "-t", String(seconds + TAIL), "-r", "30", "-c:v", "libx264", "-preset", "veryfast", "-crf", "10", "-pix_fmt", "yuv420p", `film/work/${id}.mp4`));
}
await browser.close();
for (let index = 0; index < jobs.length; index += 3) await Promise.all(jobs.slice(index, index + 3).map((job) => job()));

let at = 0;
const graph = PLAN.slice(1).map((_, index) => {
  at += PLAN[index].seconds;
  return `[${index === 0 ? "0" : `x${index}`}][${index + 1}]xfade=transition=fade:duration=${TAIL}:offset=${at.toFixed(3)}[x${index + 1}]`;
});
const whole = ["-filter_complex", graph.join(";"), "-map", `[x${PLAN.length - 1}]`];
const inputs = PLAN.flatMap(({ id }) => ["-i", `film/work/${id}.mp4`]);
const length = PLAN.reduce((sum, { seconds }) => sum + seconds, 0) + TAIL;
// Discord takes 10 MB: 8.9 MB for the picture and the voice together.
const rate = `${Math.floor((8.9 * 8 * 1000) / length - 84)}k`;
await ffmpeg(...inputs, ...whole, "-c:v", "libx264", "-preset", "ultrafast", "-crf", "8", "film/work/whole.mkv");
for (const pass of ["1", "2"]) await ffmpeg("-i", "film/work/whole.mkv", "-c:v", "libx264", "-preset", "slow", "-b:v", rate, "-maxrate", "2500k", "-bufsize", "5000k", "-pix_fmt", "yuv420p", "-pass", pass, "-passlogfile", "film/work/pass", ...(pass === "1" ? ["-an", "-f", "null", "/dev/null"] : ["-movflags", "+faststart", "film/event-chat.mp4"]));
// Two pictures a second, to be looked at.
await ffmpeg("-i", "film/work/whole.mkv", "-vf", "fps=2,scale=640:-1,tile=5x8", "-q:v", "4", "film/work/sheet-%02d.jpg");
console.log(length, rate, execFileSync("ls", ["-la", "film/event-chat.mp4"]).toString());
