"""The evening Account Status pass: each school account's daily read, outside the sittings.

Instagram's Account Status screen says whether it restricts an account (Tony,
2026-12-03: know every day whether any school account is "shadowbanned"). Reading it
takes about 85 seconds an account, so since 2026-12-04 it is no longer the last step of
the morning's sittings: the worker (``services/instagram_worker.py``) reads each account
once an evening instead, from ``account_status_start_hour`` to the emulator's
``action_end_hour``, only while no sitting is due. An account is due when it has not
been read since that hour today; one visit (one hold of the emulator's lock) reads one
account. A read that fails waits ``account_status_retry_minutes`` before its next try,
and an account resting after a challenge (``notification.paused_until``) is left alone.

The read only opens and reads screens (``moves.store_account_status``), stores the row
the admin's social dashboard and the watchdog read (``instagram_account_status``,
``account_status_max_age_hours``), and is logged in the day's sitting log like the
``ig account-status`` move, marked ``"by": "status pass"``.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from core.controlbox import controlbox
from core.database import get_sb
from core.tables import INSTAGRAM_ACCOUNT_STATUS
from services import school_service
from services.instagram_accounts import android_user
from services.instagram_emulator.device import EmulatorDevice, EmulatorError
from services.instagram_sessions import moves, notification

log = logging.getLogger(__name__)

CONTROL = controlbox.instagram_sessions
EMULATOR = controlbox.instagram_emulator
TORONTO = ZoneInfo("America/Toronto")
# When each account's last read failed, so it waits before the next try.
_failed_at: dict[str, datetime] = {}


def due(now: datetime | None = None) -> list[str]:
    """School accounts whose read is due: inside the evening window, not read since the
    window opened today, not resting after a challenge or a failed read."""
    moment = (now or datetime.now(timezone.utc)).astimezone(TORONTO)
    if not CONTROL.account_status_start_hour <= moment.hour < EMULATOR.action_end_hour:
        return []
    opened = moment.replace(
        hour=CONTROL.account_status_start_hour, minute=0, second=0, microsecond=0
    )
    read = _read_since(opened)
    retry = timedelta(minutes=CONTROL.account_status_retry_minutes)
    return [
        school
        for school in EMULATOR.android_user_by_school
        if school not in read
        and (school not in _failed_at or moment - _failed_at[school] >= retry)
        and notification.paused_until(school, now=moment) is None
    ]


def run(device: EmulatorDevice, school: str, now: datetime | None = None) -> dict[str, Any]:
    """Read and store the account's Account Status. The caller holds the emulator on the
    school's account; the screen reader is let go, since the read starts its own fresh
    one for each screen. A challenge seen after the read rests the account like after a
    move (``notification.pause``)."""
    moment = now or datetime.now(timezone.utc)
    device.release_screen()
    entry: dict[str, Any] = {
        "school": school,
        "move": "account-status",
        "by": "status pass",
        "started": datetime.now(timezone.utc).isoformat(),
    }
    try:
        record = school_service.get_school(school)
        if record is None:
            raise EmulatorError(f"{school} is not in the database")
        result = moves.store_account_status(device, school, android_user(school), record.id)
        entry.update(ok=True, result=result)
    except Exception as exc:
        _failed_at[school] = moment.astimezone(TORONTO)
        entry.update(ok=False, error=str(exc)[:200])
        result = {"error": str(exc)}
        log.warning("Could not read %s's Account Status", school, exc_info=True)
    _rest_after_a_challenge(device, school)
    entry["ended"] = datetime.now(timezone.utc).isoformat()
    moves.log_move(entry)
    return result


def _rest_after_a_challenge(device: EmulatorDevice, school: str) -> None:
    try:
        shown = device.challenge()
    except EmulatorError:
        return
    if shown is not None:
        log.warning("Instagram showed %r on %s after its Account Status read", shown, school)
        notification.pause(school, shown)


def _read_since(moment: datetime) -> set[str]:
    """Schools whose Account Status was stored at or after ``moment``."""
    rows = (
        get_sb()
        .table(INSTAGRAM_ACCOUNT_STATUS)
        .select(f"checked_at,{school_service.SCHOOL_SLUG_EMBED}")
        .gte("checked_at", moment.astimezone(timezone.utc).isoformat())
        .execute()
    ).data or []
    return {school_service.with_school_slug(row)["school"] for row in rows} - {None}
