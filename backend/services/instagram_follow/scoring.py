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

Each score decides the account right away: only approve verdicts are approved, and a
review of a profile that could not be read when the school's club directory lists it
or it is one of our own clubs' accounts (the follow itself then shows whether it
exists); everything else, an account the scorer is unsure of included, is rejected. An account is scored once:
a rejection is never scored again. An account found already followed with no approval
(a reconcile or import) is scored the same way while it stays followed: approving it
makes its club, rejecting it unfollows it.
"""

from __future__ import annotations

import json
import logging
import random
import shutil
import tempfile
import time
from datetime import datetime, timezone
from itertools import groupby
from pathlib import Path
from typing import Any

from core.constants import FOLLOW_SOURCE_CLUB, FOLLOW_SOURCE_DIRECTORY
from core.controlbox import controlbox
from core.prompts import render_prompt
from services import school_service
from services.claude_code import ClaudeCodeError, ClaudeLimited, run_agent
from services.ingestion.instagram_fetch import FetchBlocked, fetch_profile
from services.instagram_follow import candidates

log = logging.getLogger(__name__)
CONTROL = controlbox.instagram_follow
WORKDIR_PREFIX = "wat2do-follow-scores-"
VERDICTS = ("approve", "review", "reject")
# How many of the accounts that follow a candidate the scorer is shown.
FOLLOWED_BY_SHOWN = 5

ANSWER_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "scores": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "handle": {"type": "string"},
                    "score": {"type": "integer", "minimum": 0, "maximum": 100},
                    "verdict": {"type": "string", "enum": list(VERDICTS)},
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


def score_pending(limit: int = 500) -> dict[str, int]:
    """Read and score up to ``limit`` unscored accounts; returns how many were scored."""
    rows = sorted(candidates.unscored(limit), key=lambda row: row["school"] or "")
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


def _read(handle: str) -> dict[str, Any]:
    time.sleep(
        random.uniform(
            CONTROL.profile_read_delay_min_seconds, CONTROL.profile_read_delay_max_seconds
        )
    )
    return fetch_profile(handle)


def _score(school: str, batch: list[dict[str, Any]]) -> int:
    scores = _ask(school, batch)
    for row in batch:
        score = scores.get(row["handle"])
        candidates.save_profile(row["id"], row["profile"], score)
        if score is not None:
            candidates.auto_decide(row["id"], decision(row, row["profile"], score))
    return sum(row["handle"] in scores for row in batch)


def decision(row: dict[str, Any], profile: dict[str, Any], score: dict[str, Any]) -> str:
    """Approved or rejected, from the score and what the read saw."""
    if score["verdict"] == "approve":
        return candidates.FOLLOW_CANDIDATE_APPROVED
    if score["verdict"] == "review" and profile["read"] == "failed" and _vouched_for(row):
        return candidates.FOLLOW_CANDIDATE_APPROVED
    return candidates.FOLLOW_CANDIDATE_REJECTED


def _school(slug: str) -> str:
    """The school as the scorer is told it: its full name and city, such as
    "York University in Toronto"."""
    record = school_service.get_school(slug)
    if record is None:
        return slug
    return f"{record.name} in {record.city}" if record.city else record.name


def _ask(school: str, batch: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    workdir = tempfile.mkdtemp(prefix=WORKDIR_PREFIX)
    try:
        (Path(workdir) / "accounts.json").write_text(
            json.dumps([_packet(row) for row in batch], ensure_ascii=False)
        )
        answer = run_agent(
            render_prompt(
                "instagram_follow/prompt.md",
                {
                    "school": _school(school),
                    "lists_university_events": "yes"
                    if school in controlbox.ingestion.university_event_schools
                    else "no",
                    "confusable_schools": CONTROL.confusable_schools.get(school, "none known"),
                },
            ),
            job="follow-scorer",
            workdir=workdir,
            model=CONTROL.model,
            tools=("Read",),
            allowed_tools=("Read(./**)",),
            schema=ANSWER_SCHEMA,
            timeout=CONTROL.agent_timeout_seconds,
        )
    except ClaudeLimited:
        raise
    except ClaudeCodeError:
        log.warning("The follow scorer did not answer for %s", school)
        return {}
    finally:
        shutil.rmtree(workdir, ignore_errors=True)
    handles = {row["handle"] for row in batch}
    return {
        entry["handle"]: entry
        for entry in answer.get("scores") or []
        if entry.get("handle") in handles and entry.get("verdict") in VERDICTS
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
        "posts": [{key: post[key] for key in ("posted_at", "caption", "url")} for post in posts],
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
