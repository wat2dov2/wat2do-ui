"""Notify me change alert fanout.

A database trigger records each event as it was before its first material
change (``event_change_alerts``). Once an event has been quiet for
``controlbox.event_change_alerts.quiet_minutes``, ``send_due_alerts`` compares
that record with the event as it is now and sends everyone who had Notify me on one
email covering every change in the burst.
"""

import hashlib
import json
import logging
from datetime import datetime, timedelta, timezone
from itertools import batched
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo

from core.constants import INBOX_KIND_EVENT_CANCELLED, NOTIFICATION_TYPE_EVENT_CHANGE
from core.controlbox import controlbox
from core.database import get_sb
from core.tables import EVENT_CHANGE_ALERTS, TICKETS, USERS
from schemas.event import EventResponse
from services import event_service
from services.email_layout import EMAIL_LOGO
from services.email_service import EmailMessage, InlineImage
from services.notifications import inbox
from services.notifications.delivery_log import (
    claim_delivery,
    deliver_claimed_email,
)
from services.notifications.email_images import event_hero_image
from services.notifications.preferences import get_enabled_user_ids
from services.notifications.rendering import (
    describe_changes,
    event_change_subject,
    event_url,
    is_cancellation,
    render_event_change_html,
    render_event_change_text,
)
from services.notifications.unsubscribe import unsubscribe_url
from services.school_context import resolve_school_timezone, school_frontend_url

log = logging.getLogger(__name__)


def send_due_alerts(now: datetime | None = None) -> int:
    """Send one alert per event whose recorded changes have gone quiet.

    Returns the number of emails sent. A row is cleared only if no newer
    change arrived while it was being sent; a retried send is deduplicated
    by the delivery log.
    """
    cutoff = (now or datetime.now(timezone.utc)) - timedelta(
        minutes=controlbox.event_change_alerts.quiet_minutes
    )
    rows = (
        get_sb()
        .table(EVENT_CHANGE_ALERTS)
        .select("event_id,snapshot,changed_at")
        .lte("changed_at", cutoff.isoformat())
        .execute()
    ).data or []
    sent = 0
    for row in rows:
        try:
            sent += _send_alert(row["event_id"], row["snapshot"])
        except Exception:
            log.warning("Change alert failed for event id=%s", row["event_id"], exc_info=True)
            continue
        get_sb().table(EVENT_CHANGE_ALERTS).delete().eq("event_id", row["event_id"]).eq(
            "changed_at", row["changed_at"]
        ).execute()
    return sent


def _send_alert(event_id: int, snapshot: dict) -> int:
    current = event_service.get_event(event_id)
    if current is None:
        return 0
    before = EventResponse.model_validate(
        {
            **current.model_dump(),
            "location": snapshot["location"],
            "cancelled": snapshot["cancelled"],
            "occurrences": snapshot["occurrences"],
        }
    )
    diff = event_service.compute_event_diff(before, current)
    recipients = [UUID(user_id) for user_id in snapshot.get("going_user_ids") or []]
    return enqueue_event_change(current, diff, recipients)


def _compute_change_hash(diff: dict[str, dict[str, Any]]) -> str:
    """Stable short hash over the diff content for dedup.

    Idempotent rediscovery of the same diff collapses to one log row.
    A second distinct change to the same event gets its own hash and
    therefore its own send.
    """
    payload = json.dumps(diff, sort_keys=True, default=str)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:16]


def enqueue_event_change(
    event: EventResponse,
    diff: dict[str, dict[str, Any]],
    recipient_ids: list[UUID],
) -> int:
    """Fanout an event_change alert to everyone with Notify me on for the event.

    Returns the number of emails actually sent (after prefs + dedup).
    No-op on empty diff. Safe to call on missing events.
    """
    if not diff:
        return 0

    event_id = event.id
    event_summary = event.model_dump(mode="json")
    user_ids = list(dict.fromkeys(str(user_id) for user_id in recipient_ids))
    if not user_ids:
        return 0
    # A day without an hour that gains an end at 11:59 PM reads the same as before.
    if not describe_changes(diff, ZoneInfo(resolve_school_timezone(event.school))):
        return 0

    users: list[dict] = []
    for chunk in batched(user_ids, 500):
        users.extend(
            (get_sb().table(USERS).select("id,email").in_("id", list(chunk)).execute()).data or []
        )
    by_id = {u["id"]: u for u in users}
    enabled_user_ids = get_enabled_user_ids(
        user_ids,
        NOTIFICATION_TYPE_EVENT_CHANGE,
    )

    change_hash = _compute_change_hash(diff)
    target_id = f"{event_id}:{change_hash}"
    image = event_hero_image(event.source_image_url)
    refund_links = _refund_links(event, user_ids) if _offers_refund(diff) else {}

    sent = 0
    for user_id in user_ids:
        user = by_id.get(user_id)
        if not user or not user.get("email"):
            continue
        if user_id not in enabled_user_ids:
            continue
        if _send_event_change(
            user_id=user_id,
            email=user["email"],
            event_summary=event_summary,
            diff=diff,
            image=image,
            target_id=target_id,
            refund_url=refund_links.get(user_id),
        ):
            sent += 1
    return sent


def _offers_refund(diff: dict[str, dict[str, Any]]) -> bool:
    """A new time or place can leave a ticket holder unable to go; a cancellation refunds itself."""
    if is_cancellation(diff):
        return False
    return "location" in diff or "occurrences" in diff


def _refund_links(event: EventResponse, user_ids: list[str]) -> dict[str, str]:
    """Where each holder of a paid ticket asks the club for a refund.

    One ticket opens its page with the request ready; several open My tickets.
    The ticket page itself decides whether a request can still be made.
    """
    codes: dict[str, list[str]] = {}
    for chunk in batched(user_ids, 500):
        rows = (
            get_sb()
            .table(TICKETS)
            .select("holder_user_id,code")
            .eq("event_id", event.id)
            .eq("status", "valid")
            .not_.is_("order_id", "null")
            .in_("holder_user_id", list(chunk))
            .execute()
        ).data or []
        for row in rows:
            codes.setdefault(str(row["holder_user_id"]), []).append(row["code"])
    frontend = school_frontend_url(event.school)
    return {
        holder: f"{frontend}/tickets/{held[0]}?refund=1"
        if len(held) == 1
        else f"{frontend}/tickets"
        for holder, held in codes.items()
    }


def _send_event_change(
    *,
    user_id: str,
    email: str,
    event_summary: dict,
    diff: dict,
    image: InlineImage | None,
    target_id: str,
    refund_url: str | None,
) -> bool:
    # Render before claiming, so a rendering failure cannot strand a pending delivery.
    message = _event_change_message(
        user_id=user_id,
        email=email,
        event_summary=event_summary,
        diff=diff,
        image=image,
        target_id=target_id,
        refund_url=refund_url,
    )
    row_id = claim_delivery(
        user_id=user_id,
        notification_type=NOTIFICATION_TYPE_EVENT_CHANGE,
        target_id=target_id,
        changed_fields=diff,
    )
    if row_id is None:
        return False
    sent = deliver_claimed_email(
        row_id=row_id,
        message=message,
        provider_attempts=1,
        log_context=f"notification=event_change user={user_id} event={event_summary['id']}",
    )
    if sent:
        inbox.record(
            user_id=user_id,
            kind=INBOX_KIND_EVENT_CANCELLED
            if is_cancellation(diff)
            else NOTIFICATION_TYPE_EVENT_CHANGE,
            event_id=int(event_summary["id"]),
            details={"name": event_summary["title"]},
            link=event_url(event_summary, school_frontend_url(event_summary.get("school"))),
        )
    return sent


def _event_change_message(
    *,
    user_id: str,
    email: str,
    event_summary: dict,
    diff: dict,
    image: InlineImage | None,
    target_id: str,
    refund_url: str | None,
) -> EmailMessage:
    school = event_summary.get("school")
    frontend_url = school_frontend_url(school)
    unsubscribe = unsubscribe_url(user_id, NOTIFICATION_TYPE_EVENT_CHANGE, school)
    preferences_url = f"{frontend_url}/profile?tab=notifications"
    tz = ZoneInfo(resolve_school_timezone(school))
    subject = event_change_subject(event_summary, diff)
    image_src = f"cid:{image.content_id}" if image else event_summary.get("source_image_url")
    return EmailMessage(
        to=email,
        subject=subject,
        body_html=render_event_change_html(
            subject=subject,
            event=event_summary,
            diff=diff,
            image_src=image_src,
            tz=tz,
            frontend_url=frontend_url,
            preferences_url=preferences_url,
            unsubscribe_url=unsubscribe,
            refund_url=refund_url,
        ),
        body_text=render_event_change_text(
            subject=subject,
            event=event_summary,
            diff=diff,
            tz=tz,
            frontend_url=frontend_url,
            preferences_url=preferences_url,
            unsubscribe_url=unsubscribe,
            refund_url=refund_url,
        ),
        idempotency_key=f"{NOTIFICATION_TYPE_EVENT_CHANGE}:{user_id}:{target_id}",
        headers={
            "List-Unsubscribe": f"<{unsubscribe}>",
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
        inline_images=[EMAIL_LOGO, image] if image else [EMAIL_LOGO],
    )
