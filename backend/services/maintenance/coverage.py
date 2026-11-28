"""Sweep against digest: whether the logged-out post sweep finds the posts Instagram's
notifications bring, day by day (Toronto days).

The notification ledger (`instagram_notification_media`) records when each post a digest
or bell push named was recorded; the sweep records when it first saw each post in a
profile grid (`instagram_post_sweep_sightings`) and counts every hour's reads and
refusals (`instagram_post_sweep_hours`). For each day's notified posts this reports how
many the sweep had already seen, how many it saw within `WITHIN_HOURS`, and the median
lag (negative when the sweep was first); a day counts as final once it ended
`WITHIN_HOURS` ago. Days before the sweep's first sighting are left out.

The maintenance agent reads it through `maintain_wat2do.py sweep-coverage` and the
watchdog's `post_sweep` check; the dashboard through `--json`.
"""

from __future__ import annotations

from typing import Any

WITHIN_HOURS = 12

_DAY = "(%s at time zone 'America/Toronto')::date"


def sql(days: int) -> str:
    """One JSON array, a row per day of the last `days` (today included)."""
    start = (
        "((date_trunc('day', now() at time zone 'America/Toronto')"
        f" - interval '{days - 1} days') at time zone 'America/Toronto')"
    )
    return f"""
        (with pushed as (
           select substring(m.source_url from '/(?:p|reel|tv)/([A-Za-z0-9_-]+)') as code,
                  min(m.created_at) as pushed_at
           from instagram_notification_media m
           join instagram_notifications n on n.id = m.notification_id
           join schools s on s.id = n.school_id
           where m.created_at >= {start} - interval '2 days' and not s.hidden
           group by 1
         ), measured as (
           select coalesce(min(seen_at), now()) as since from instagram_post_sweep_sightings
         ), notified as (
           select {_DAY % "p.pushed_at"} as day, p.pushed_at, s.seen_at, s.posted_at
           from pushed p left join instagram_post_sweep_sightings s on s.shortcode = p.code
           where p.pushed_at >= greatest({start}, (select since from measured))
         ), swept as (
           select {_DAY % "s.seen_at"} as day, count(*) as seen,
                  count(*) filter (where p.code is null) as sweep_only
           from instagram_post_sweep_sightings s left join pushed p on p.code = s.shortcode
           where s.seen_at >= {start}
           group by 1
         ), tallied as (
           select {_DAY % "hour"} as day, sum(reads) as reads, sum(no_profile) as no_profile,
                  sum(not_rendered) as not_rendered, sum(refusals) as refusals,
                  sum(queued) as queued, count(*) as hours
           from instagram_post_sweep_hours where hour >= {start}
           group by 1
         ), by_day as (
           select day, count(*) as notified,
             count(*) filter (where seen_at <= pushed_at) as sweep_first,
             count(*) filter (where seen_at <= pushed_at + interval '{WITHIN_HOURS} hours')
               as seen_within,
             count(*) filter (where seen_at > pushed_at + interval '{WITHIN_HOURS} hours') as later,
             count(*) filter (where seen_at is null) as not_seen,
             percentile_cont(0.5) within group (order by extract(epoch from seen_at - pushed_at) / 60)
               filter (where seen_at is not null) as median_lag_minutes,
             percentile_cont(0.5) within group (order by extract(epoch from pushed_at - posted_at) / 60)
               filter (where posted_at is not null) as median_notified_after_post_minutes,
             percentile_cont(0.5) within group (order by extract(epoch from seen_at - posted_at) / 60)
               filter (where posted_at is not null) as median_swept_after_post_minutes
           from notified group by 1
         )
         select coalesce(json_agg(json_build_object(
           'day', d.day,
           'final', (d.day + 1)::timestamp at time zone 'America/Toronto'
                    < now() - interval '{WITHIN_HOURS} hours',
           'notified', coalesce(b.notified, 0),
           'sweep_first', coalesce(b.sweep_first, 0),
           'within', coalesce(b.seen_within, 0),
           'later', coalesce(b.later, 0),
           'not_seen', coalesce(b.not_seen, 0),
           'median_lag_minutes', round(b.median_lag_minutes::numeric, 1),
           'median_notified_after_post_minutes', round(b.median_notified_after_post_minutes::numeric, 1),
           'median_swept_after_post_minutes', round(b.median_swept_after_post_minutes::numeric, 1),
           'swept', coalesce(w.seen, 0),
           'sweep_only', coalesce(w.sweep_only, 0),
           'reads', coalesce(t.reads, 0),
           'no_profile', coalesce(t.no_profile, 0),
           'not_rendered', coalesce(t.not_rendered, 0),
           'refusals', coalesce(t.refusals, 0),
           'queued', coalesce(t.queued, 0),
           'reads_per_minute', round(coalesce(t.reads + t.no_profile + t.not_rendered, 0)::numeric
                                     / greatest(coalesce(t.hours, 0) * 60, 1), 2)
         ) order by d.day), '[]')
         from (select generate_series({_DAY % start},
                 {_DAY % "now()"}, interval '1 day')::date as day) d
         left join by_day b on b.day = d.day
         left join swept w on w.day = d.day
         left join tallied t on t.day = d.day
         where d.day >= {_DAY % "(select since from measured)"})
    """


def totals(days: list[dict[str, Any]]) -> dict[str, Any]:
    """The final days added up: the share of notified posts the sweep saw within
    `WITHIN_HOURS`, the refusals per day and the reads per minute."""
    final = [day for day in days if day["final"]]
    notified = sum(day["notified"] for day in final)
    within = sum(day["within"] for day in final)
    return {
        "final_days": len(final),
        "notified": notified,
        "within": within,
        "within_share": round(within / notified, 4) if notified else None,
        "not_seen": sum(day["not_seen"] for day in final),
        "refusals_per_day": (
            round(sum(day["refusals"] for day in final) / len(final), 2) if final else None
        ),
        "max_refusals_day": max((day["refusals"] for day in final), default=None),
        "reads_per_minute": (
            round(sum(day["reads_per_minute"] for day in final) / len(final), 2) if final else None
        ),
    }


def _percent(part: int, whole: int) -> str:
    return f"{100 * part / whole:.1f}%" if whole else "-"


def _minutes(value: float | None) -> str:
    if value is None:
        return "-"
    return f"{value / 60:+.1f} h" if abs(value) >= 120 else f"{value:+.0f} min"


def summary(days: list[dict[str, Any]]) -> str:
    """One line for the watchdog: the last final day, or today when none is final."""
    if not days:
        return "sweep vs digest: no sightings yet"
    final = [day for day in days if day["final"]]
    day = final[-1] if final else days[-1]
    label = "" if day["final"] else " so far"
    return (
        f"sweep vs digest {day['day']}{label}: {_percent(day['within'], day['notified'])} of "
        f"{day['notified']} notified posts seen within {WITHIN_HOURS} h "
        f"({_percent(day['sweep_first'], day['notified'])} before the notification), "
        f"median lag {_minutes(day['median_lag_minutes'])}, {day['not_seen']} never seen"
    )


def table(days: list[dict[str, Any]], *, digests_off: bool) -> str:
    """The report for people: a row per day, then the final days' totals."""
    lines = [
        f"Sweep vs digest (notified posts by the day the ledger recorded them; within = the "
        f"sweep saw it at most {WITHIN_HOURS} h after; lag = sweep minus notification).",
        f"Digest off switch (instagram_digest.json sweep_replaces_digests): "
        f"{'ON, digests skipped' if digests_off else 'off, digests read'}.",
        "",
        "day         final  notified  sweep first  within      never seen  median lag  "
        "sweep-only  reads/min  refusals",
    ]
    for day in days:
        lines.append(
            f"{day['day']}  {'yes' if day['final'] else 'no ':5}  {day['notified']:8}  "
            f"{_percent(day['sweep_first'], day['notified']):>11}  "
            f"{_percent(day['within'], day['notified']):>10}  {day['not_seen']:10}  "
            f"{_minutes(day['median_lag_minutes']):>10}  {day['sweep_only']:10}  "
            f"{day['reads_per_minute']:9}  {day['refusals']:8}"
        )
    total = totals(days)
    if not total["final_days"]:
        return "\n".join([*lines, "", "No final day yet (a day is final 12 h after it ends)."])
    lines += [
        "",
        f"Final days {total['final_days']}: {total['within']} of {total['notified']} notified "
        f"posts seen within {WITHIN_HOURS} h ({_percent(total['within'], total['notified'])}), "
        f"{total['not_seen']} never seen, {total['refusals_per_day']} refusals a day "
        f"(most {total['max_refusals_day']}), {total['reads_per_minute']} reads a minute.",
    ]
    return "\n".join(lines)
