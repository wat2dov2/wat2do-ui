"""Score accounts waiting for review from their newest posts, read logged out.

Each account's profile embed is read the way a logged-out browser loads it, spaced
out because the Mac's ingestion reads share the IP, and stored so the admin sees the
same posts the scorer judged. Claude scores a school's accounts a batch at a time.
A sign of throttling stops the run; the rest are scored next time.

The scorer is told the school's full name and city and the schools that share its name,
abbreviation or city (``confusable_schools``), so a same-named school elsewhere (the
University of Washington for the University of Waterloo, both "UW") or another campus of
the same university is never taken for it, and a shared abbreviation alone never
approves an account.

An account whose profile could not be read is not scored: it waits
``failed_read_wait_hours`` and is read once more, and only a second failed read turns it
down, with a reason that says it was never read (from 2026-12-17 to 2027-01-02 one failed
read turned down 296 accounts, FIU's travel club among them). One the school's directory
or our own clubs list is scored by its name all the same, so the phone finds out whether it
exists.

Each score decides the account right away: only approve verdicts are approved, and a
review when the school's club directory lists the account or it is one of our own clubs'
accounts, if it posted within ``listed_club_post_days`` or could not be read (the follow
itself then shows whether it exists): the list says whose it is where the captions do not
(2026-12-31: 138 active clubs of UCF, FIU and Kennesaw were left out because no caption
named the school). Everything else is rejected, and an account is scored once: a
rejection is never scored again.

An account the scorer is unsure of is asked about again first, as a fresh question
from the same posts, and only ``unsure_answers_to_reject`` unsure answers turn it down
(2027-01-01: of 400 accounts rejected on one unsure answer, the same question asked again
approved 101). One that another school already follows is not asked about again: it is
almost always that school's club, which clubs of its kind here follow too (asked twice,
the scorer let a U of T choir in for Western, whose choirs follow it).

An account found already followed with no approval (a reconcile or import) is scored the
same way while it stays followed: approving it makes its club, rejecting it unfollows it.

Two models score each batch, both from the same message (the school and its accounts as
JSON) under a system prompt that never changes, so Claude reads the instructions from its
cache: Haiku first rejects the accounts that are plainly not a club of this school (no
posts, silent for a year, a person, a business, another school), and Sonnet scores the
rest (2026-12-07: draining the 11-30 backlog with Sonnet alone took half a day's Claude
spend). At most ``scores_per_hour`` accounts are scored, or read in vain, in any hour, so
a backlog drains steadily instead of all at once.
"""

from __future__ import annotations

import json
import logging
import math
import random
import shutil
import tempfile
import time
from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone
from itertools import groupby
from typing import Any

from core.constants import FOLLOW_SOURCE_CLUB, FOLLOW_SOURCE_DIRECTORY
from core.controlbox import controlbox
from core.prompts import read_prompt, render_prompt
from services import school_service
from services.claude_code import ClaudeCodeError, ClaudeLimited, run_agent
from services.ingestion.instagram_fetch import FetchBlocked, fetch_profile
from services.instagram_follow import candidates

log = logging.getLogger(__name__)
CONTROL = controlbox.instagram_follow
WORKDIR_PREFIX = "wat2do-follow-scores-"
VERDICTS = ("approve", "review", "reject")
# The screen's verdict for an account Sonnet should score.
PASS = "pass"
# How many of the accounts that follow a candidate the scorer is shown.
FOLLOWED_BY_SHOWN = 5


def _answer_schema(verdicts: tuple[str, ...]) -> dict[str, Any]:
    return {
        "type": "object",
        "properties": {
            "scores": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "handle": {"type": "string"},
                        "score": {"type": "integer", "minimum": 0, "maximum": 100},
                        "verdict": {"type": "string", "enum": list(verdicts)},
                        "reason": {"type": "string"},
                    },
                    "required": ["handle", "score", "verdict", "reason"],
                    "additionalProperties": False,
                },
            }
        },
        "required": ["scores"],
        "additionalProperties": False,
    }


@dataclass(frozen=True)
class _Stage:
    job: str
    prompt: str
    verdicts: tuple[str, ...]
    model: str
    effort: str | None


SCREEN = _Stage(
    "follow-screen",
    "instagram_follow/screen_prompt.md",
    ("reject", PASS),
    CONTROL.screen_model,
    None,
)
# Sonnet at medium effort agreed with the old high-effort runs as often as they agreed with
# themselves (replay of 336 scored accounts, 2026-12-07), for fewer tokens.
SCORE = _Stage(
    "follow-scorer",
    "instagram_follow/score_prompt.md",
    VERDICTS,
    CONTROL.model,
    CONTROL.score_effort,
)
# The same question again, under its own name so the run log shows what it costs.
SCORE_AGAIN = replace(SCORE, job="follow-scorer-again")
# When the next second read may start (``time.monotonic``).
_next_second_read = 0.0


def score_pending(limit: int = 500) -> dict[str, int]:
    """Read and score up to ``limit`` unscored accounts, within the hour's allowance;
    returns how many were scored."""
    hour_ago = datetime.now(timezone.utc) - timedelta(hours=1)
    room = min(limit, CONTROL.scores_per_hour - candidates.read_since(hour_ago))
    if room <= 0:
        return {"scored": 0}
    again = _second_read()
    rows = sorted(
        again + candidates.unscored(room - len(again)), key=lambda row: row["school"] or ""
    )
    scored = 0
    try:
        for school, group in groupby(rows, key=lambda row: row["school"]):
            batch: list[dict[str, Any]] = []
            for row in group:
                batch.append({**row, "profile": _read(row["handle"])})
                if len(batch) == CONTROL.score_batch_size:
                    scored += _score(school, batch)
                    batch = []
            if batch:
                scored += _score(school, batch)
    except (FetchBlocked, ClaudeLimited) as exc:
        # The accounts left stay unscored for the next run.
        log.warning("Follow scoring stopped: %s", exc)
        return {"scored": scored, "stopped": 1}
    return {"scored": scored}


def _second_read() -> list[dict[str, Any]]:
    """The account due its second read, if there is one: at most ``second_reads_per_day``
    a day, evenly spread."""
    global _next_second_read
    now = time.monotonic()
    if now < _next_second_read:
        return []
    failed_before = datetime.now(timezone.utc) - timedelta(hours=CONTROL.failed_read_wait_hours)
    row = candidates.read_in_vain(failed_before)
    if row is None:
        return []
    _next_second_read = now + 86400 / CONTROL.second_reads_per_day
    return [row]


def _read(handle: str) -> dict[str, Any]:
    time.sleep(
        random.uniform(
            CONTROL.profile_read_delay_min_seconds, CONTROL.profile_read_delay_max_seconds
        )
    )
    return fetch_profile(handle)


def _score(school: str, batch: list[dict[str, Any]]) -> int:
    """Score the batch and decide its accounts; returns how many got a score."""
    to_ask = [row for row in batch if not _unread(row) or _vouched_for(row)]
    scores = _scores(school, to_ask) if to_ask else {}
    scored = 0
    for row in batch:
        score = scores.get(row["handle"])
        status = None if score is None else decision(row, row["profile"], score)
        if _unread(row) and (
            status == candidates.FOLLOW_CANDIDATE_REJECTED or not _vouched_for(row)
        ):
            _wait_or_turn_down(row)
            continue
        candidates.save_profile(row["id"], row["profile"], score)
        if status is not None:
            candidates.auto_decide(row["id"], status)
            scored += 1
    return scored


def _unread(row: dict[str, Any]) -> bool:
    return row["profile"]["read"] == candidates.READ_FAILED


def _wait_or_turn_down(row: dict[str, Any]) -> None:
    """A failed read says nothing about an account: the first one leaves it waiting for a
    second read, the second one turns it down."""
    candidates.save_profile(row["id"], row["profile"], None)
    if row.get("read_status") == candidates.READ_FAILED:
        candidates.reject_unread(row["id"])


def _scores(school: str, batch: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """What the two models say of each account, by handle."""
    screened = _ask(SCREEN, _message(school, batch), batch)
    scores = {handle: score for handle, score in screened.items() if score["verdict"] != PASS}
    rest = [row for row in batch if row["handle"] not in scores]
    if rest:
        scores |= _ask_until_sure(school, rest)
    return scores


def _ask_until_sure(school: str, batch: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Sonnet's scores. The accounts it is unsure of are asked about again on their own,
    from the posts already read, until it answers approve or reject or has been unsure
    ``unsure_answers_to_reject`` times. One a later question got no answer for has no
    score, so the next run scores it."""
    scores = _ask(SCORE, _message(school, batch), batch)
    for _ in range(1, CONTROL.unsure_answers_to_reject):
        unsure = _to_ask_again(batch, scores)
        if not unsure:
            break
        for row in unsure:
            del scores[row["handle"]]
        try:
            again = _ask(SCORE_AGAIN, _message(school, unsure), unsure)
        except ClaudeLimited as exc:
            # The accounts already settled are kept; the next batch stops the run.
            log.warning("Unsure accounts wait for the next run: %s", exc)
            break
        log.info(
            "Asked again about %d unsure accounts: %d approved",
            len(unsure),
            sum(score["verdict"] == "approve" for score in again.values()),
        )
        scores |= again
    return scores


def _to_ask_again(
    batch: list[dict[str, Any]], scores: dict[str, dict[str, Any]]
) -> list[dict[str, Any]]:
    """The accounts an unsure answer would turn down, without the ones another school
    follows and the ones with no post to judge by, where the same question has nothing
    new to find."""
    unsure = [
        row
        for row in batch
        if (score := scores.get(row["handle"])) is not None
        and score["verdict"] == "review"
        and row["profile"].get("posts")
        and decision(row, row["profile"], score) == candidates.FOLLOW_CANDIDATE_REJECTED
    ]
    if not unsure:
        return []
    elsewhere = candidates.followed_elsewhere(
        unsure[0]["school_id"], [row["handle"] for row in unsure]
    )
    return [row for row in unsure if row["handle"] not in elsewhere]


def decision(row: dict[str, Any], profile: dict[str, Any], score: dict[str, Any]) -> str:
    """Approved or rejected, from the score and what the read saw."""
    if score["verdict"] == "approve":
        return candidates.FOLLOW_CANDIDATE_APPROVED
    if (
        score["verdict"] == "review"
        and _vouched_for(row)
        and (
            profile["read"] == candidates.READ_FAILED
            or _days_since_post(profile) <= CONTROL.listed_club_post_days
        )
    ):
        return candidates.FOLLOW_CANDIDATE_APPROVED
    return candidates.FOLLOW_CANDIDATE_REJECTED


def _days_since_post(profile: dict[str, Any]) -> float:
    """Whole days since the profile's newest post; endless without one."""
    posts = profile.get("posts") or []
    if not posts or not posts[0]["posted_at"]:
        return math.inf
    return (datetime.now(timezone.utc) - datetime.fromisoformat(posts[0]["posted_at"])).days


def _school(slug: str) -> str:
    """The school as the scorer is told it: its full name and city, such as
    "York University in Toronto"."""
    record = school_service.get_school(slug)
    if record is None:
        return slug
    return f"{record.name} in {record.city}" if record.city else record.name


def _message(school: str, batch: list[dict[str, Any]]) -> str:
    """The school and its accounts, what both models judge."""
    return render_prompt(
        "instagram_follow/accounts.md",
        {
            "school": _school(school),
            "lists_university_events": "yes"
            if school in controlbox.ingestion.university_event_schools
            else "no",
            "confusable_schools": CONTROL.confusable_schools.get(school, "none known"),
            # Last, so a caption that happens to contain a placeholder is left as it is.
            "accounts": json.dumps([_packet(row) for row in batch], ensure_ascii=False),
        },
    )


def _ask(stage: _Stage, message: str, batch: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    workdir = tempfile.mkdtemp(prefix=WORKDIR_PREFIX)
    try:
        answer = run_agent(
            message,
            job=stage.job,
            workdir=workdir,
            model=stage.model,
            effort=stage.effort,
            tools=(),
            allowed_tools=(),
            schema=_answer_schema(stage.verdicts),
            timeout=CONTROL.agent_timeout_seconds,
            system_prompt=read_prompt(stage.prompt),
        )
    except ClaudeLimited:
        raise
    except ClaudeCodeError:
        log.warning("The %s did not answer", stage.job)
        return {}
    finally:
        shutil.rmtree(workdir, ignore_errors=True)
    handles = {row["handle"] for row in batch}
    return {
        entry["handle"]: entry
        for entry in answer.get("scores") or []
        if entry.get("handle") in handles and entry.get("verdict") in stage.verdicts
    }


def _packet(row: dict[str, Any]) -> dict[str, Any]:
    profile = row["profile"]
    posts = profile.get("posts") or []
    newest = posts[0]["posted_at"] if posts else None
    return {
        "handle": row["handle"],
        "name": profile.get("name") or row.get("name"),
        "read": profile["read"],
        "followers_count": profile.get("followers_count"),
        "posts_count": profile.get("posts_count"),
        "is_private": profile.get("is_private"),
        "days_since_post": (datetime.now(timezone.utc) - datetime.fromisoformat(newest)).days
        if newest
        else None,
        "posts": [
            {"posted_on": (post["posted_at"] or "")[:10] or None, "caption": post["caption"]}
            for post in posts
        ],
        "directory": _directory(row),
        "followed_by": _followed_by(row),
    }


def _vouched_for(row: dict[str, Any]) -> bool:
    """Whether something besides the posts ties the account to the school: its official
    club directory lists it, or it is one of our own clubs' accounts (one whose club is
    gone vouches for nothing)."""
    own_club = row.get("source") == FOLLOW_SOURCE_CLUB and row.get("club_id") is not None
    return own_club or _directory(row) is not None


def _followed_by(row: dict[str, Any]) -> list[str]:
    """The accounts the crawl saw following this one (the school's clubs, or the school
    account itself), so an account found through another school's or campus's clubs
    shows it."""
    if row.get("source") == FOLLOW_SOURCE_DIRECTORY:
        return []
    return list(row.get("found_via") or [])[:FOLLOWED_BY_SHOWN]


def _directory(row: dict[str, Any]) -> str | None:
    """The official club directory that lists the account, when one does."""
    if row.get("source") != FOLLOW_SOURCE_DIRECTORY:
        return None
    return next(iter(row.get("found_via") or []), None)
