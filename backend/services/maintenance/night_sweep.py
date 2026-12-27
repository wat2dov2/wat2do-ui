"""The post sweep's night pass, the morning after: how much of every school's followed
clubs it read.

From `controlbox/post_sweep.json` `night` `start` to `end` (Toronto time) the processor
reads every followed handle not read since the window began, school by school, the
school whose wat2do account has the most followers first (rust/src/ingestion/
post_sweep.rs). This report takes one night (named by the morning it ends on) and gives,
per school in that order, its followed handles, how many were read since the window
began (a quiet club, read every few nights, counts from its last turn), the share covered, when its last read came and the Instagram posts queued for it
overnight; plus the night's reads, refusals and posts queued from the hourly tally
(`instagram_post_sweep_hours`, whole hours from the window's start up to its end), the
reads per minute and the schools under `TARGET_SHARE`.

`maintain_wat2do.py sweep-night-report` prints it, appends it as a JSON line to
`~/.local/state/wat2do/ingestion/night-sweep.jsonl` and writes
`~/Desktop/wat2do-reports/night-sweep-<morning>.html`; the LaunchAgent
`io.wat2do.maintenance.night-sweep-report` runs it every morning at `REPORT_TIME`. A
handle read again after the window counts as read, so a report run long after the
night overstates it; at 08:35 it is exact.
"""

from __future__ import annotations

import html
from datetime import date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from core.controlbox import PostSweepNightControl

TORONTO = ZoneInfo("America/Toronto")
TARGET_SHARE = 0.95
REPORT_TIME = time(8, 35)
LABEL = "io.wat2do.maintenance.night-sweep-report"


def _clock(text: str) -> time:
    hours, minutes = text.split(":")
    return time(int(hours), int(minutes))


def window(night: PostSweepNightControl, morning: date) -> tuple[datetime, datetime]:
    """The night window that ends on `morning` (Toronto), as aware datetimes."""
    start, end = _clock(night.start), _clock(night.end)
    start_day = morning - timedelta(days=1) if end <= start else morning
    return (
        datetime.combine(start_day, start, tzinfo=TORONTO),
        datetime.combine(morning, end, tzinfo=TORONTO),
    )


def last_morning(night: PostSweepNightControl, now: datetime) -> date:
    """The morning of the latest night whose window has begun by `now`."""
    local = now.astimezone(TORONTO)
    for morning in (local.date() + timedelta(days=1), local.date()):
        if window(night, morning)[0] <= local:
            return morning
    return local.date() - timedelta(days=1)


def sql(night: PostSweepNightControl, start: datetime, end: datetime) -> str:
    """One JSON object: a row per school that is not hidden, in reading order, and the
    night's tally."""
    since = f"'{start.isoformat()}'::timestamptz"
    until = f"'{end.isoformat()}'::timestamptz"
    quiet = f"{since} - interval '{night.quiet_after_days} days'"
    turn = f"{since} - interval '{night.quiet_every_nights - 1} days'"
    return f"""
        (with audience as (
           select distinct on (a.school_id) a.school_id, snap.followers_count
           from instagram_publishing_accounts a
           join instagram_account_snapshots snap on snap.account_key = a.account_key
           order by a.school_id, snap.captured_on desc
         ), followed as (
           select distinct school_id, slug, lower(handle) as handle from instagram_swept_accounts
         ), per_school as (
           select f.school_id, f.slug, count(*) as followed,
                  count(*) filter (where r.read_at >= {since}
                    or (r.newest_post_at < {quiet} and r.read_at >= {turn})) as read,
                  max(r.read_at) filter (where r.read_at >= {since} and r.read_at < {until})
                    as last_read_at
           from followed f left join instagram_post_sweep r on lower(r.handle) = f.handle
           group by 1, 2
         ), queued as (
           select school_id, count(*) as queued from ingestion_items
           where source = 'instagram' and created_at >= {since} and created_at < {until}
           group by 1
         ), tally as (
           select coalesce(sum(reads), 0) as reads, coalesce(sum(no_profile), 0) as no_profile,
                  coalesce(sum(not_rendered), 0) as not_rendered,
                  coalesce(sum(refusals), 0) as refusals, coalesce(sum(queued), 0) as queued
           from instagram_post_sweep_hours
           where hour >= date_trunc('hour', {since}) and hour < {until}
         )
         select json_build_object(
           'schools', (select coalesce(json_agg(json_build_object(
               'school', p.slug, 'followers', a.followers_count, 'followed', p.followed,
               'read', p.read, 'last_read_at', p.last_read_at,
               'queued', coalesce(q.queued, 0))
             order by a.followers_count desc nulls last, p.slug), '[]')
             from per_school p left join audience a on a.school_id = p.school_id
             left join queued q on q.school_id = p.school_id),
           'tally', (select row_to_json(tally) from tally)
         ))
    """


def summarize(
    answer: dict[str, Any], start: datetime, end: datetime, now: datetime
) -> dict[str, Any]:
    """The report as one JSON-ready dict."""
    schools = []
    for row in answer["schools"]:
        share = row["read"] / row["followed"] if row["followed"] else 1.0
        schools.append({**row, "share": round(share, 4)})
    followed = sum(row["followed"] for row in schools)
    read = sum(row["read"] for row in schools)
    tally = answer["tally"] or {}
    minutes = max((min(now, end) - start).total_seconds() / 60, 1)
    attempts = sum(int(tally.get(key) or 0) for key in ("reads", "no_profile", "not_rendered"))
    return {
        "morning": end.astimezone(TORONTO).date().isoformat(),
        "start": start.isoformat(),
        "end": end.isoformat(),
        "at": now.isoformat(),
        "final": now >= end,
        "followed": followed,
        "read": read,
        "share": round(read / followed, 4) if followed else None,
        "reads": int(tally.get("reads") or 0),
        "no_profile": int(tally.get("no_profile") or 0),
        "not_rendered": int(tally.get("not_rendered") or 0),
        "refusals": int(tally.get("refusals") or 0),
        "posts_queued": int(tally.get("queued") or 0),
        "reads_per_minute": round(attempts / minutes, 1),
        "below_target": [row["school"] for row in schools if row["share"] < TARGET_SHARE],
        "schools": schools,
    }


def _percent(share: float | None) -> str:
    return "-" if share is None else f"{100 * share:.1f}%"


def _local(value: str | None) -> str:
    if not value:
        return "-"
    return datetime.fromisoformat(value).astimezone(TORONTO).strftime("%H:%M")


def summary(report: dict[str, Any]) -> str:
    """One line for the watchdog."""
    below = report["below_target"]
    return (
        f"night pass {report['morning']}{'' if report['final'] else ' so far'}: "
        f"{report['read']} of {report['followed']} followed handles read "
        f"({_percent(report['share'])}), {report['refusals']} refusals, "
        f"{report['reads_per_minute']} reads/min, {report['posts_queued']} posts queued"
        + (f"; under {TARGET_SHARE:.0%}: {', '.join(below)}" if below else "")
    )


def table(report: dict[str, Any]) -> str:
    """The report for a terminal."""
    lines = [
        summary(report),
        "",
        f"{'school':<14}{'followers':>10}{'followed':>10}{'read':>8}{'covered':>9}"
        f"{'last read':>11}{'posts':>8}",
    ]
    for row in report["schools"]:
        followers = "-" if row["followers"] is None else str(row["followers"])
        lines.append(
            f"{row['school']:<14}{followers:>10}{row['followed']:>10}{row['read']:>8}"
            f"{_percent(row['share']):>9}{_local(row['last_read_at']):>11}{row['queued']:>8}"
        )
    lines += [
        "",
        f"Tally: {report['reads']} reads, {report['no_profile']} without a profile, "
        f"{report['not_rendered']} not rendered, {report['refusals']} refusals, "
        f"{report['posts_queued']} posts queued by the sweep.",
    ]
    return "\n".join(lines)


def page(report: dict[str, Any]) -> str:
    """A small self-contained HTML page, light or dark with the system."""
    escape = html.escape
    rows = []
    for row in report["schools"]:
        low = row["share"] < TARGET_SHARE
        followers = "-" if row["followers"] is None else str(row["followers"])
        rows.append(
            f"<tr{' class=low' if low else ''}><td>{escape(row['school'])}</td>"
            f"<td>{followers}</td><td>{row['followed']}</td><td>{row['read']}</td>"
            f"<td>{_percent(row['share'])}</td><td>{_local(row['last_read_at'])}</td>"
            f"<td>{row['queued']}</td></tr>"
        )
    below = report["below_target"]
    status = (
        f"Under {TARGET_SHARE:.0%}: {escape(', '.join(below))}"
        if below
        else f"Every school at {TARGET_SHARE:.0%} or more."
    )
    start, end = _local(report["start"]), _local(report["end"])
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Night sweep {escape(report["morning"])}</title>
<style>
:root {{ --bg: #fff; --fg: #1a1a1a; --muted: #666; --line: #e5e5e5; --low: #fde8e8;
  --accent: #2563eb; color-scheme: light dark; }}
@media (prefers-color-scheme: dark) {{ :root {{ --bg: #111; --fg: #eee; --muted: #999;
  --line: #333; --low: #4a1d1d; --accent: #60a5fa; }} }}
body {{ background: var(--bg); color: var(--fg); margin: 0 auto; max-width: 860px;
  padding: 24px 16px; font: 15px/1.5 -apple-system, system-ui, sans-serif; }}
h1 {{ font-size: 22px; margin: 0 0 4px; }}
p {{ margin: 4px 0; }} .muted {{ color: var(--muted); }}
.stats {{ display: flex; flex-wrap: wrap; gap: 12px 28px; margin: 16px 0; }}
.stats b {{ display: block; font-size: 22px; color: var(--accent); }}
.wrap {{ overflow-x: auto; }}
table {{ border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }}
th, td {{ padding: 6px 8px; border-bottom: 1px solid var(--line); text-align: right; }}
th:first-child, td:first-child {{ text-align: left; }}
tr.low td {{ background: var(--low); }}
</style></head><body>
<h1>Night sweep, morning of {escape(report["morning"])}</h1>
<p class="muted">Window {start} to {end} Toronto{"" if report["final"] else " (still open)"};
schools in reading order (biggest wat2do audience first).</p>
<div class="stats">
<div><b>{_percent(report["share"])}</b>covered ({report["read"]} of {report["followed"]})</div>
<div><b>{report["reads_per_minute"]}</b>reads/min</div>
<div><b>{report["refusals"]}</b>refusals</div>
<div><b>{report["posts_queued"]}</b>posts queued</div>
</div>
<p>{status}</p>
<div class="wrap"><table>
<tr><th>School</th><th>Followers</th><th>Followed</th><th>Read</th><th>Covered</th>
<th>Last read</th><th>Posts queued</th></tr>
{"".join(rows)}
</table></div>
<p class="muted">Reads {report["reads"]}, without a profile {report["no_profile"]}, not rendered
{report["not_rendered"]} (hourly tally). Posts queued per school counts every Instagram post
queued for it overnight; the total above counts the sweep's own.</p>
</body></html>
"""
