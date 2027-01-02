import type { components } from "@/shared/generated/api-types";

type SectionReport = components["schemas"]["SectionReading"];

interface SectionTime {
  /** When it came on screen, while it is there and the tab is in front. */
  since: number | null;
  /** How long it has been on screen before that, in ms. */
  elapsed: number;
  /** What earlier reports already said. */
  sent: { reached: boolean; seen: boolean; seconds: number };
}

interface ReadingLimits {
  seenAfterSeconds: number;
  maximumSeconds: number;
}

/**
 * Whether enough of a section is on screen to read it: half of it, or, when it
 * is taller than the screen, enough to fill half the screen.
 */
export function isOnScreen(visibleHeight: number, sectionHeight: number, screenHeight: number): boolean {
  return visibleHeight > 0 && visibleHeight >= Math.min(sectionHeight, screenHeight) / 2;
}

/**
 * One visit's reading of one page: how long each section was on screen and how
 * far down the visitor got. Times are `performance.now()` milliseconds, passed
 * in, so nothing here reads a clock or the page.
 */
export class SectionReading {
  private readonly times: Map<string, SectionTime>;
  /** The position of the lowest section that was on screen. */
  private deepest = -1;
  private readonly onScreen = new Set<string>();
  private paused = false;

  /** `sections` are the page's, top to bottom. */
  constructor(private readonly sections: readonly string[], private readonly limits: ReadingLimits) {
    this.times = new Map(sections.map(section => [section, {
      since: null,
      elapsed: 0,
      sent: { reached: false, seen: false, seconds: 0 },
    }]));
  }

  show(section: string, now: number): void {
    const time = this.times.get(section);
    if (!time || this.onScreen.has(section)) return;
    this.onScreen.add(section);
    this.deepest = Math.max(this.deepest, this.sections.indexOf(section));
    if (!this.paused) time.since = now;
  }

  hide(section: string, now: number): void {
    if (!this.onScreen.delete(section)) return;
    this.stop(section, now);
  }

  /** The tab went to the back: nothing is being read. */
  pause(now: number): void {
    if (this.paused) return;
    this.paused = true;
    for (const section of this.onScreen) this.stop(section, now);
  }

  resume(now: number): void {
    if (!this.paused) return;
    this.paused = false;
    for (const section of this.onScreen) this.times.get(section)!.since = now;
  }

  /**
   * What this visit adds since the last call, which is everything the first
   * time. A section counts once as reached and once as seen in a visit, however
   * many reports it sends. Empty when there is nothing new.
   */
  take(now: number): SectionReport[] {
    const reports: SectionReport[] = [];
    this.sections.forEach((section, index) => {
      const time = this.times.get(section)!;
      const elapsed = time.elapsed + (time.since === null ? 0 : now - time.since);
      const seen = elapsed >= this.limits.seenAfterSeconds * 1000;
      const reached = index <= this.deepest;
      const seconds = seen ? Math.min(Math.round(elapsed / 1000), this.limits.maximumSeconds) : 0;
      const report = {
        section,
        reached: reached && !time.sent.reached,
        seen: seen && !time.sent.seen,
        seconds: seconds - time.sent.seconds,
      };
      if (!report.reached && !report.seen && report.seconds === 0) return;
      time.sent = { reached, seen, seconds };
      reports.push(report);
    });
    return reports;
  }

  private stop(section: string, now: number): void {
    const time = this.times.get(section)!;
    if (time.since === null) return;
    time.elapsed += now - time.since;
    time.since = null;
  }
}
