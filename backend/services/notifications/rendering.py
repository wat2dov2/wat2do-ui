"""Pure HTML and plain-text rendering of event change emails.

The scheduled morning email and event reminders render in Rust
(`rust/src/notifications/rendering.rs`); keep the event spotlight and detail
rows there in step with these.
"""

from datetime import date, datetime, timedelta
from html import escape
from zoneinfo import ZoneInfo

from services.email_layout import (
    EMAIL_FONT,
    EMAIL_THEME,
    email_button,
    email_info_card,
    email_link,
    email_paragraph,
    email_section_heading,
    email_shell,
)


def event_url(event: dict, frontend_url: str) -> str:
    """An event's page on its school's site, where every email about it links."""
    return f"{frontend_url}/events/{int(event['id'])}"


def _local(raw: object, tz: ZoneInfo) -> datetime:
    return datetime.fromisoformat(str(raw).replace("Z", "+00:00")).astimezone(tz)


def _day_label(day: date) -> str:
    return f"{day.strftime('%a, %b')} {day.day}"


def _days_without_hour(item: dict, tz: ZoneInfo) -> tuple[date, date] | None:
    """The first and last day of a date whose hour nobody gave, or None when one was.

    The rule is `days_without_hour` in `rust/src/event_days.rs`; keep the two in step.
    """
    try:
        start = _local(item.get("dtstart_utc"), tz)
        end = _local(item["dtend_utc"], tz) if item.get("dtend_utc") else start
    except ValueError:
        return None
    if (start.hour, start.minute, start.second) != (0, 0, 0):
        return None
    if end <= start:
        return start.date(), start.date()
    if (end.hour, end.minute) == (0, 0):
        return start.date(), end.date() - timedelta(days=1)
    if (end.hour, end.minute) == (23, 59):
        return start.date(), end.date()
    return None


def _format_event_date_time(event: dict, tz: ZoneInfo) -> tuple[str, str]:
    raw = event.get("dtstart_utc")
    if not raw:
        return "Date TBA", "Time TBA"
    try:
        dt = _local(raw, tz)
    except ValueError:
        return str(raw), "Time TBA"
    date_label = _day_label(dt)
    minute = f":{dt.minute:02d}" if dt.minute else ""
    hour = dt.hour % 12 or 12
    am_pm = "AM" if dt.hour < 12 else "PM"
    return date_label, f"{hour}{minute} {am_pm}"


def is_cancellation(diff: dict) -> bool:
    """Whether an event change cancelled its event."""
    return diff.get("cancelled", {}).get("new") is True


def event_change_subject(event: dict, diff: dict) -> str:
    title = event.get("title") or "an event you're going to"
    return f"{'Cancelled' if is_cancellation(diff) else 'Changed'}: {title}"


def render_event_change_text(
    *,
    subject: str,
    event: dict,
    diff: dict,
    tz: ZoneInfo,
    frontend_url: str,
    preferences_url: str,
    unsubscribe_url: str,
    refund_url: str | None,
) -> str:
    lines = [subject, "", "You're going to this event. Here's what changed:", ""]
    for label, old, new in describe_changes(diff, tz):
        if old and new:
            lines.append(f"- {label}: {old} -> {new}")
        else:
            lines.append(f"- {label}: {new or f'{old} (removed)'}")
    if refund_url:
        lines.extend(["", f"{REFUND_OFFER} Request a refund: {refund_url}"])
    lines.extend(
        [
            "",
            f"View the event: {event_url(event, frontend_url)}",
            "",
            f"Manage email preferences: {preferences_url}",
            f"Unsubscribe from event change emails: {unsubscribe_url}",
            "",
            "wat2do helps students discover campus events.",
        ]
    )
    return "\n".join(lines)


def render_event_change_html(
    *,
    subject: str,
    event: dict,
    diff: dict,
    image_src: str | None,
    tz: ZoneInfo,
    frontend_url: str,
    preferences_url: str,
    unsubscribe_url: str,
    refund_url: str | None,
) -> str:
    refund = (
        email_section_heading("Need a refund?")
        + email_paragraph(f"{escape(REFUND_OFFER)} {email_link(refund_url, 'Request a refund')}.")
        if refund_url
        else ""
    )
    return email_shell(
        heading=subject,
        content=_event_spotlight(
            intro="You're going to this event. Here's what changed.",
            event=event,
            image_src=image_src,
            frontend_url=frontend_url,
            rows=describe_changes(diff, tz),
        )
        + refund,
        footer_links=[
            ("Manage email preferences", preferences_url),
            ("Unsubscribe", unsubscribe_url),
        ],
    )


# Shown to holders of paid tickets when an event's time or place changes.
REFUND_OFFER = "Your ticket still works. If the change doesn't suit you, ask the club for a refund."


def _event_spotlight(
    *,
    intro: str,
    event: dict,
    image_src: str | None,
    frontend_url: str,
    rows: list[tuple[str, str | None, str | None]],
) -> str:
    """One event's card, detail rows, and link: the body of single-event emails."""
    url = event_url(event, frontend_url)
    club = event.get("club")
    return (
        email_paragraph(escape(intro))
        + email_info_card(
            url,
            str(event.get("title") or "Untitled event"),
            [f"Hosted by {club}"] if club else [],
            image_src,
        )
        + "".join(_detail_row_html(label, old, new) for label, old, new in rows)
        + '<div style="height:20px;"></div>'
        + email_button(url, "View event on wat2do")
    )


def _detail_row_html(label: str, old: str | None, new: str | None) -> str:
    muted = EMAIL_THEME["muted_foreground"]
    struck = (
        f'<span class="w2d-muted" style="color:{muted};text-decoration:line-through;">'
        f"{escape(old)}</span>"
        if old
        else ""
    )
    if old and new:
        value = f"{struck} &rarr; <strong>{escape(new)}</strong>"
    elif new:
        value = f"<strong>{escape(new)}</strong>"
    else:
        value = f'{struck} <span class="w2d-muted" style="color:{muted};">(removed)</span>'
    return (
        f'<div class="w2d-border" style="padding:12px 0;border-top:1px solid {EMAIL_THEME["border"]};">'
        f'<div class="w2d-muted" style="margin:0 0 4px;color:{muted};font:700 12px/1.4 {EMAIL_FONT};'
        f'letter-spacing:.06em;text-transform:uppercase;">{escape(label)}</div>'
        f'<div class="w2d-fg" style="color:{EMAIL_THEME["foreground"]};font:16px/1.45 {EMAIL_FONT};">'
        f"{value}</div></div>"
    )


def describe_changes(diff: dict, tz: ZoneInfo) -> list[tuple[str, str | None, str | None]]:
    """(label, old, new) rows in reading order: status, location, then dates.

    A date whose start or end moved within the same local day reads as one
    "old time -> new time" row; anything else is an added or removed date.
    """
    rows: list[tuple[str, str | None, str | None]] = []
    cancelled = diff.get("cancelled")
    if cancelled and cancelled.get("new") is True:
        rows.append(("Status", None, "Cancelled"))
    elif cancelled and cancelled.get("old") is True:
        rows.append(("Status", "Cancelled", "Back on"))
    location = diff.get("location")
    if location:
        rows.append(("Location", location.get("old") or "TBA", location.get("new") or "TBA"))
    occurrences = diff.get("occurrences")
    if occurrences:
        rows.extend(_describe_date_changes(occurrences, tz))
    return rows


def _describe_date_changes(change: dict, tz: ZoneInfo) -> list[tuple[str, str | None, str | None]]:
    old = [_local_occurrence(item, tz) for item in change.get("old") or []]
    new = [_local_occurrence(item, tz) for item in change.get("new") or []]
    removed = [item for item in old if item not in new]
    added = [item for item in new if item not in old]
    rows: list[tuple[str, str | None, str | None]] = []
    for day, times in removed:
        moved = next((item for item in added if item[0] == day), None)
        if moved is not None:
            added.remove(moved)
            rows.append((day, times, moved[1]))
        else:
            rows.append(("Removed date", ", ".join(filter(None, (day, times))), None))
    rows.extend(("Added date", None, ", ".join(filter(None, item))) for item in added)
    return rows


def _local_occurrence(item: dict, tz: ZoneInfo) -> tuple[str, str | None]:
    """(local day label, local time range) for one occurrence; no range when nobody gave an hour."""
    if days := _days_without_hour(item, tz):
        first, last = map(_day_label, days)
        return first if first == last else f"{first} - {last}", None
    day, start = _format_event_date_time(item, tz)
    if not item.get("dtend_utc"):
        return day, start
    _, end = _format_event_date_time({"dtstart_utc": item["dtend_utc"]}, tz)
    return day, f"{start} - {end}"
