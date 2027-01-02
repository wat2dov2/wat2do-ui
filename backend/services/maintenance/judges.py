"""The watchdog's verdicts: hard numbers against `controlbox/maintenance.json`.

Each judge takes one reading (plain numbers and lists, gathered by `readings.py`) and
returns a `Check`. Nothing here reads a file, a database or the clock, so every
threshold is tested on its own.
"""

from __future__ import annotations

import statistics
from dataclasses import asdict, dataclass, field, replace
from datetime import datetime, timedelta
from typing import Any, Literal

from core.controlbox import MaintenanceControl
from services.maintenance import coverage

Status = Literal["green", "yellow", "red"]
_RANK = {"green": 0, "yellow": 1, "red": 2}
_TOKEN_ERROR = "access token"


@dataclass(frozen=True)
class Check:
    name: str
    status: Status
    summary: str
    problems: list[str] = field(default_factory=list)
    # False for a check only a person can clear (a new Graph token): it waits for the
    # daily run's report instead of starting the agent early again and again.
    triggers: bool = True

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


def verdict(name: str, red: list[str], yellow: list[str] | None = None, ok: str = "ok") -> Check:
    """Red when any red problem, else yellow when any yellow one, else green."""
    yellow = yellow or []
    if red:
        return Check(name, "red", "; ".join(red), red + yellow)
    if yellow:
        return Check(name, "yellow", "; ".join(yellow), yellow)
    return Check(name, "green", ok)


def unreadable(name: str, error: str) -> Check:
    """A reading that failed is worth a look, but is not proof of an outage."""
    return Check(name, "yellow", f"could not read: {error}", [f"could not read: {error}"])


def worst(checks: list[Check]) -> Status:
    return max((check.status for check in checks), key=_RANK.__getitem__, default="green")


def _median(values: list[float]) -> float:
    return statistics.median(values) if values else 0.0


# A walled sweep tries again after a pause of up to `wall_retry_hours`, so a refusal no
# older than that, and the time a read takes, means the wall still stands.
_WALL_RETRY_SLACK_HOURS = 0.5


def _standing_wall(reading: dict[str, Any]) -> str | None:
    """Why the agent waits for a login wall, while Instagram still refuses reads."""
    age = reading.get("refusal_age_hours")
    if age is None or age > reading["wall_retry_hours"] + _WALL_RETRY_SLACK_HOURS:
        return None
    return reading.get("wall_waiting")


def ingestion(reading: dict[str, Any], control: MaintenanceControl) -> Check:
    """Instagram posts reaching `ingestion_items` over a day, against earlier days.

    No check of the last few hours (Tony, 2026-11-29): the post sweep reads active clubs
    last, just before the 9 AM carousels, so evenings are quiet by design."""
    red: list[str] = []
    yellow: list[str] = []
    day_baseline = _median(reading["day_baseline"])
    if day_baseline and reading["day_now"] < control.ingestion_day_min_ratio * day_baseline:
        red.append(f"{reading['day_now']} items in the last 24 h, median {day_baseline:g}")
    silence = reading["last_item_minutes"]
    wall = _standing_wall(reading)
    if silence is None:
        red.append("no Instagram item ever")
    elif silence > control.ingestion_silence_minutes:
        line = f"no Instagram item for {silence:.0f} min"
        if wall:
            yellow.append(f"{line}, waiting: {wall}")
        else:
            red.append(line)
    # 2026-11-26: uwaterloo got 2 items in a day against its usual 60-96.
    dark: list[str] = []
    uncovered: list[str] = []
    waiting = reading.get("waiting") or {}
    for school, counts in sorted(reading["schools"].items()):
        baseline = _median(counts["baseline"])
        if baseline < control.school_dark_min_baseline:
            continue
        line = f"{school} {counts['today']} (median {baseline:g})"
        if counts["today"] < control.school_dark_ratio * baseline:
            dark.append(line)
        elif (
            school in reading["no_digest"] and counts["today"] < control.school_low_ratio * baseline
        ):
            if school in waiting:
                yellow.append(f"few items: {line}, waiting: {waiting[school]}")
            else:
                uncovered.append(line)
    if dark:
        red.append(f"nearly dark in the last 24 h: {', '.join(dark)}")
    if uncovered:
        red.append(
            f"no daily digest for {control.school_digest_hours} h and few items "
            f"(the post sweep is not covering them): {', '.join(uncovered)}"
        )
    return verdict(
        "ingestion",
        red,
        yellow,
        f"{reading['day_now']} items in 24 h (median {day_baseline:g})",
    )


def brave(reading: dict[str, Any], control: MaintenanceControl) -> Check:
    """The Brave worker: running, not paused, its digests and reads mostly succeeding."""
    red: list[str] = []
    yellow: list[str] = []
    status = reading["status"]
    if status.get("paused"):
        red.append(f"worker paused: {status['paused']}")
    heartbeat = reading["heartbeat_age_seconds"]
    if heartbeat is None or heartbeat > control.brave_heartbeat_max_seconds:
        red.append(
            "worker has no heartbeat"
            if heartbeat is None
            else f"worker heartbeat {heartbeat:.0f} s old"
        )
    held = sorted({*status.get("accounts_paused", {}), *status.get("accounts_missing", {})})
    if held:
        yellow.append(f"accounts held or missing in Brave: {', '.join(held)}")
    for kind, states in sorted(reading["jobs"].items()):
        finished = sum(states.get(state, 0) for state in ("succeeded", "failed", "cancelled"))
        bad = states.get("failed", 0) + states.get("cancelled", 0)
        if (
            finished >= control.brave_job_min_jobs
            and bad > control.brave_job_failure_ratio * finished
        ):
            problem = (
                f"{bad} of {finished} {kind} jobs failed or were cancelled in the last "
                f"{control.brave_window_hours} h"
            )
            (red if kind in ("digest", "retrieval") else yellow).append(problem)
    hours = reading["log_hours"]
    if hours and reading["error_lines"] / hours > control.brave_error_lines_per_hour:
        red.append(f"{reading['error_lines']} ERROR lines in the worker log in {hours:.1f} h")
    digests = reading["jobs"].get("digest", {}).get("succeeded", 0)
    return verdict(
        "brave", red, yellow, f"running, {digests} digests read in {control.brave_window_hours} h"
    )


def following_guard(reading: dict[str, Any], control: MaintenanceControl) -> Check:
    """No account keeps reading Following lists while Instagram refuses it: refusals per
    account per hour at the threshold are red. An open breaker waits for a person (to
    clear the checkpoint, then `wat2do-browser account-guard --account <a> --reset`),
    so it is yellow and never starts the agent."""
    red = [
        f"{account}: {count} refused Following reads in the last hour"
        for account, count in sorted(reading["refusals_last_hour"].items())
        if count >= control.following_errors_per_account_hour
    ]
    yellow = [
        f"{account}'s breaker is open (no automated traffic): {reason}"
        for account, reason in sorted(reading["tripped"].items())
    ]
    return verdict("following_guard", red, yellow)


def post_sweep(reading: dict[str, Any], control: MaintenanceControl) -> Check:
    """The logged-out post sweep: reading while handles are due, its backlog of overdue
    handles, and how often Instagram refused logged-out reads in the last day. A day over
    the red line is yellow once fewer than `post_sweep_refusals_yellow` of them fell in the
    last `post_sweep_refusals_calm_hours`: the wall is over, and its old count would spend
    the agent's extra runs for a day, again after every stray blank page. A wall the agent
    waits for is yellow too, but a sweep that reads nothing stays red once Instagram has
    stopped refusing it."""
    red: list[str] = []
    yellow: list[str] = []
    reads, due = reading["reads_hour"], reading["due_now"]
    if (
        reads < control.post_sweep_min_reads_per_hour
        and due >= control.post_sweep_min_reads_per_hour
    ):
        line = f"post sweep read {reads} profiles in the last hour while {due} are due"
        if wall := _standing_wall(reading):
            yellow.append(f"{line}, waiting: {wall}")
        else:
            red.append(line)
    overdue = reading["overdue"]
    backlog = (
        f"{overdue} followed handles overdue by {control.post_sweep_overdue_hours} h "
        f"or never read ({reading['never_read']} never read)"
    )
    if overdue >= control.post_sweep_backlog_red:
        red.append(backlog)
    elif overdue >= control.post_sweep_backlog_yellow:
        yellow.append(backlog)
    refusals = reading["refusals_day"]
    pace = (
        f"{'night ' if reading.get('night_open') else ''}step {reading['step']}: "
        f"{reading['lanes']} lanes {reading['read_delay_seconds']} s apart"
    )
    if refusals is None:
        yellow.append("post sweep has no lane state yet (post_sweep.json)")
    elif (
        refusals >= control.post_sweep_refusals_red
        and reading["refusals_recent"] >= control.post_sweep_refusals_yellow
    ):
        line = f"{refusals} refused logged-out reads in 24 h (now {pace})"
        if wall := reading.get("wall_waiting"):
            yellow.append(f"{line}, waiting: {wall}")
        else:
            red.append(line)
    elif refusals >= control.post_sweep_refusals_yellow:
        yellow.append(
            f"{refusals} refused logged-out reads in 24 h, the last "
            f"{reading['refusal_age_hours']:.1f} h ago (now {pace})"
        )
    switch = "digests OFF (sweep replaces them)" if reading["digests_off"] else "digests on"
    numbers = (
        f"{reads} profiles read in the last hour ({reading['reads_per_minute']}/min over 10 min, "
        f"{reading['reads_day']} in 24 h), {pace}, {refusals} refusals in 24 h, {overdue} of "
        f"{reading['followed']} handles overdue; {coverage.summary(reading['coverage'])}; "
        + (f"{reading['last_night']}; " if reading.get("last_night") else "")
        + switch
    )
    check = verdict("post_sweep", red, yellow, numbers)
    # The maintenance agent reports the sweep's pace and coverage every day, problems or not.
    return (
        check if check.status == "green" else replace(check, summary=f"{check.summary}; {numbers}")
    )


def ingestion_processor(reading: dict[str, Any], _control: MaintenanceControl) -> Check:
    """The always-on processor: alive, and not turned away by Claude's usage limit."""
    red: list[str] = []
    if not reading["running"]:
        red.append("io.wat2do.ingestion.process has no process")
    if reading["limit_lines"]:
        red.append(
            f"{reading['limit_lines']} usage-limit lines in process.stderr.log since the last check"
        )
    return verdict("ingestion_processor", red)


def title_svgs(reading: dict[str, Any], control: MaintenanceControl) -> Check:
    """Every featured event shows its drawn title (Tony, 2026-12-03: "make sure it never
    has this problem"): the API's title worker is alive and no featured event waits long
    for a drawing the site can show."""
    red: list[str] = []
    yellow: list[str] = []
    age = reading["age_minutes"]
    if age is None:
        red.append("the API's title worker has written no status (title_svgs.json)")
    elif age > control.title_svg_status_max_minutes:
        red.append(f"the API's title worker last looked {age:.0f} min ago (stalled?)")
    waiting = reading["waiting"]

    def line(event: dict[str, Any]) -> str:
        problem = f": {event['problem']}" if event["problem"] else ""
        return f'{event["school"]} {event["id"]} "{event["title"]}" {event["minutes"]:.0f} min{problem}'

    late = [event for event in waiting if event["minutes"] > control.title_svg_yellow_minutes]
    very_late = [event for event in late if event["minutes"] > control.title_svg_red_minutes]
    limited = f" (Claude: {reading['limited']})" if reading["limited"] else ""
    if very_late or len(late) > control.title_svg_red_count:
        red.append(
            f"{len(late)} featured events without a drawn title for over "
            f"{control.title_svg_yellow_minutes} min{limited}: "
            + "; ".join(line(event) for event in late[:10])
        )
    elif late:
        yellow.append(
            f"{len(late)} featured events without a drawn title for over "
            f"{control.title_svg_yellow_minutes} min{limited}: "
            + "; ".join(line(event) for event in late)
        )
    return verdict(
        "title_svgs", red, yellow, f"{len(waiting)} featured events waiting for a drawing"
    )


# How many clubs whose Instagram account is gone one line names.
_NAMED_ACCOUNTS = 10
# Fewer answers than this in a day say nothing about whether Instagram's pages are read right.
_ENOUGH_ANSWERS = 50


def source_checks(reading: dict[str, Any], control: MaintenanceControl) -> Check:
    """Whether the posts and pages events, roles and clubs came from are still there
    (Tony, 2027-01-01: all of them about twice a week): the checks run, keep up, and
    believe what they see. The clubs whose Instagram account is gone are named every day."""
    red: list[str] = []
    yellow: list[str] = []
    if not reading["enabled"]:
        return verdict(
            "source_checks", [], ["the source checks are switched off (source_checks.json)"]
        )
    status, age = reading["status"], reading["age_minutes"]
    if status is None:
        return verdict("source_checks", ["the source checks have written no status"])
    if age > control.source_checks_status_max_minutes:
        red.append(f"the source checks last wrote their status {age:.0f} min ago (stalled?)")
    for name, kind in status["kinds"].items():
        if kind["held"] and kind["hold"] == "too many missing":
            red.append(
                f"{kind['held']} {name}s look gone, too many at once to believe: nothing is "
                "hidden until the check is looked at"
            )
        elif kind["held"] and kind["hold"]:
            yellow.append(f"{kind['held']} {name}s look gone, {kind['hold']} to believe it")
        if kind["due"] and not kind["asked"]:
            # A processor just started on them has asked nothing yet.
            (red if kind["last_asked_at"] else yellow).append(
                f"no {name} was asked in 24 h while {kind['due']} are due"
            )
    posts = status["kinds"]["post"]
    if posts["asked"] >= _ENOUGH_ANSWERS and posts["unclear"] * 2 > posts["asked"]:
        red.append(
            f"{posts['unclear']} of {posts['asked']} post pages told nothing: Instagram's page "
            "may have changed (fetch.rs)"
        )
    overdue = sum(kind["overdue"] for kind in status["kinds"].values())
    backlog = f"{overdue} listed sources are over a day past their turn"
    if overdue >= control.source_checks_overdue_red:
        red.append(backlog)
    elif overdue >= control.source_checks_overdue_yellow:
        yellow.append(backlog)
    if hosts := status["broken_hosts"]:
        yellow.append(
            "sites most of whose pages are missing, kept until named in hosts_confirmed_gone: "
            + ", ".join(
                f"{host['host']} ({host['missing']} of {host['missing'] + host['live']})"
                for host in hosts
            )
        )
    if refused := [host for host in status["refused_hosts"] if host["today"]]:
        yellow.append(
            "sites that refused us today and are left alone, to add to hosts_not_asked: "
            + ", ".join(f"{host['host']} ({host['why']})" for host in refused)
        )
    if not status["hide_gone"]:
        held = sum(kind["held"] for kind in status["kinds"].values())
        yellow.append(f"hide_gone is off: {held} sources gone twice are still shown")
    numbers = "; ".join(
        f"{name}s: {kind['asked']} asked in 24 h, {kind['waiting']} missing once, "
        f"{kind['gone']} gone ({kind['gone_today']} today)"
        for name, kind in status["kinds"].items()
    )
    if accounts := status["gone_accounts"]:
        named = ", ".join(_gone_account(account) for account in accounts[:_NAMED_ACCOUNTS])
        more = len(accounts) - _NAMED_ACCOUNTS
        numbers += f"; clubs whose Instagram account is gone: {named}" + (
            f" and {more} more (wat2do-ingest source-checks)" if more > 0 else ""
        )
    check = verdict("source_checks", red, yellow, numbers)
    return (
        check if check.status == "green" else replace(check, summary=f"{check.summary}; {numbers}")
    )


def _gone_account(account: dict[str, Any]) -> str:
    renamed = f", {account['note']}" if account["note"] else ""
    return f"@{account['handle']} ({account['club']}, {account['school']}{renamed})"


def recorder(reading: dict[str, Any], control: MaintenanceControl) -> Check:
    """The emulator's notification recorder: hearing every Android user, and dispatching."""
    red: list[str] = []
    yellow: list[str] = []
    last = reading["last_any_minutes"]
    if last is None or reading["awake_silence_minutes"] > control.recorder_silence_minutes:
        red.append(
            "nothing recorded ever" if last is None else f"nothing recorded for {last:.0f} min"
        )
    waiting = reading.get("waiting") or {}
    for user in reading["expected_users"]:
        hours = reading["user_hours"].get(str(user))
        if hours is None or hours > control.recorder_user_silence_hours:
            silence = f"Android user {user} recorded nothing" + (
                "" if hours is None else f" for {hours:.1f} h"
            )
            reason = waiting.get(f"android user {user}")
            if reason:
                yellow.append(f"{silence}, waiting: {reason}")
            else:
                red.append(silence)
    digest = reading["digest_hours"]
    if digest is None or digest > control.digest_silence_hours:
        red.append(
            "no daily digest notification recorded"
            + ("" if digest is None else f" for {digest:.1f} h")
        )
    if reading["dispatch_waiting"] > control.dispatch_waiting_max:
        red.append(f"{reading['dispatch_waiting']} dispatches waiting to start the workflow")
    elif reading["dispatch_waiting"]:
        yellow.append(f"{reading['dispatch_waiting']} dispatches waiting")
    return verdict(
        "recorder",
        red,
        yellow,
        f"last notification {last:.0f} min ago" if last is not None else "ok",
    )


def account_notifications(reading: dict[str, Any], control: MaintenanceControl) -> Check:
    """Every school account on the emulator hearing from Instagram: a logged-out account,
    one whose pushes stopped or one with no post bells gets nothing at all, while the
    rest of its Android user keeps the recorder check green."""
    red: list[str] = []
    yellow: list[str] = []
    for account, seen in reading["accounts"].items():
        hours = seen["hours"]
        if hours is not None and hours <= control.account_silence_hours:
            continue
        silence = f"{account} (Android user {seen['android_user']}) recorded nothing" + (
            " in the recorder's log" if hours is None else f" for {hours:.0f} h"
        )
        if account in reading["waiting"]:
            yellow.append(f"{silence}, waiting: {reading['waiting'][account]}")
        else:
            red.append(silence)
    return verdict(
        "account_notifications",
        red,
        yellow,
        f"all {len(reading['accounts'])} accounts heard within {control.account_silence_hours} h",
    )


def workflow(reading: dict[str, Any], control: MaintenanceControl) -> Check:
    """The "Handle notification" workflow: few failures, nothing stuck in the queue."""
    red: list[str] = []
    runs = [
        run for run in reading["runs"] if run["minutes_ago"] <= control.workflow_window_hours * 60
    ]
    done = [
        run for run in runs if run["status"] == "completed" and run["conclusion"] != "cancelled"
    ]
    failed = [run for run in done if run["conclusion"] != "success"]
    if len(done) >= control.workflow_min_runs and len(
        failed
    ) > control.workflow_failure_ratio * len(done):
        red.append(
            f"{len(failed)} of {len(done)} Handle notification runs failed in {control.workflow_window_hours} h"
        )
    stuck = [
        run
        for run in reading["runs"]
        if run["status"] in ("queued", "waiting", "pending")
        and run["minutes_ago"] > control.queued_run_max_minutes
    ]
    yellow: list[str] = []
    if stuck:
        # The DM sweeps queue every account at once on the emulator's one runner, so a
        # long queue is normal while it moves (2026-12-01): red only when no agent run
        # finished within twice the limit (a sweep may take its whole hour).
        recent = 2 * control.queued_run_max_minutes
        moving = [
            run
            for run in reading["runs"]
            if run.get("agent")
            and run["status"] == "completed"
            and run["conclusion"] != "cancelled"
            and run.get("updated_minutes_ago", recent + 1) <= recent
        ]
        problem = f"{len(stuck)} runs queued over {control.queued_run_max_minutes} min"
        # The DM sweeps leave the emulator to the sittings while a fresh carousel waits
        # for its song and story, for up to two hours (12-05): a queue that waits on
        # purpose is not stuck (2026-12-07: the 9:00 sweeps waited for the 9:35 sittings).
        yielding = reading.get("sweeps_yield_for") or []
        if moving:
            yellow.append(f"{problem}, moving ({len(moving)} agent runs ended in {recent} min)")
        elif yielding:
            yellow.append(f"{problem}, sweeps yield to the sittings for {', '.join(yielding)}")
        else:
            red.append(f"{problem}, no agent run ended in {recent} min")
    return verdict(
        "workflow",
        red,
        yellow,
        ok=f"{len(done) - len(failed)} of {len(done)} runs succeeded in {control.workflow_window_hours} h",
    )


def notification_agent(reading: dict[str, Any], control: MaintenanceControl) -> Check:
    """The notification agent's own reports: how many dispatches' newest run ended in an error."""
    red: list[str] = []
    reports, errors = reading["reports"], reading["errors"]
    if (
        reports >= control.notification_agent_min_reports
        and errors > control.notification_agent_error_ratio * reports
    ):
        red.append(
            f"{errors} of {reports} notification agent dispatches ended in an error on their"
            f" latest run in {control.workflow_window_hours} h"
        )
    return verdict(
        "notification_agent", red, ok=f"{reports - errors} of {reports} dispatches handled"
    )


def runners(reading: dict[str, str], control: MaintenanceControl) -> Check:
    offline = [name for name in control.runners if reading.get(name) != "online"]
    return verdict(
        "runners", [f"runner {name} is {reading.get(name, 'missing')}" for name in offline]
    )


def emulator(reading: dict[str, Any], control: MaintenanceControl) -> Check:
    red: list[str] = []
    yellow: list[str] = []
    if reading["adb_state"] != "device":
        red.append(f"emulator not answering adb ({reading['adb_state']})")
    if reading["missing_logins"]:
        red.append(
            f"accounts not logged in on the emulator: {', '.join(reading['missing_logins'])}"
        )
    yellow += [
        f"{account} not logged in on the emulator, waiting: {reason}"
        for account, reason in reading.get("waiting_logins", {}).items()
    ]
    if reading["restarts_24h"] > control.emulator_restarts_per_day:
        red.append(f"emulator restarted {reading['restarts_24h']} times in 24 h")
    elif reading["restarts_24h"]:
        yellow.append(f"emulator restarted {reading['restarts_24h']} times in 24 h")
    cpu = reading["qemu_cpu_percent"]
    if cpu is not None and cpu >= control.qemu_cpu_percent:
        yellow.append(f"qemu at {cpu:.0f}% CPU (render threads may be spinning)")
    return verdict("emulator", red, yellow)


def host(reading: dict[str, Any], control: MaintenanceControl) -> Check:
    red: list[str] = []
    yellow: list[str] = []
    free = reading["disk_free_gb"]
    if free < control.disk_free_gb_red:
        red.append(f"only {free:.1f} GB free on disk")
    elif free < control.disk_free_gb_yellow:
        yellow.append(f"{free:.1f} GB free on disk")
    if reading["swap_used_gb"] > control.swap_used_gb_red:
        red.append(f"{reading['swap_used_gb']:.1f} GB of swap in use")
    return verdict(
        "host", red, yellow, f"{free:.0f} GB free, {reading['swap_used_gb']:.1f} GB swap"
    )


def app_serials(reading: dict[str, Any], control: MaintenanceControl) -> Check:
    """macOS's app serial numbers, used up about two weeks after a restart (2026-11-21 and
    2026-12-10): from then on every newly opened app is stopped at launch, so the Brave
    worker cannot come back once Brave closes. Only a person can restart the Mac, so this
    never starts the agent early."""
    red: list[str] = []
    yellow: list[str] = []
    if reading["system_events_stopped"]:
        red.append("System Events is stopped: newly opened apps cannot run, restart the Mac")
    used = reading["used_percent"]
    if used is None:
        yellow.append("no app checked in within 5 minutes, so the serial number is unknown")
        return replace(verdict("app_serials", red, yellow), triggers=False)
    if used >= control.app_serials_percent_red:
        red.append(f"{used:.0f}% of macOS's app serial numbers used, restart the Mac now")
    elif used >= control.app_serials_percent_yellow:
        yellow.append(f"{used:.0f}% of macOS's app serial numbers used, plan a Mac restart")
    return replace(
        verdict("app_serials", red, yellow, f"{used:.0f}% of app serial numbers used"),
        triggers=False,
    )


def launch_agents(reading: dict[str, Any], control: MaintenanceControl) -> Check:
    """Every always-on job has a process, every timer is loaded, the retry agent ran lately."""
    red: list[str] = []
    yellow: list[str] = []
    agents = reading["agents"]
    for label in control.keep_alive_agents:
        agent = agents.get(label)
        if not agent or not agent["loaded"]:
            red.append(f"{label} is not loaded")
        elif not agent["pid"]:
            red.append(f"{label} has no process (last exit {agent['last_exit']})")
    for label in control.scheduled_agents:
        agent = agents.get(label)
        if not agent or not agent["loaded"]:
            red.append(f"{label} is not loaded")
        elif agent["last_exit"] not in (None, 0) and not agent["pid"]:
            yellow.append(f"{label} last exited {agent['last_exit']}")
    retry = reading["retry_log_minutes"]
    if retry is None or retry > control.retry_log_max_minutes:
        red.append(
            "the notification retry agent has not run"
            + ("" if retry is None else f" for {retry:.0f} min")
        )
    if reading["retry_blocked"]:
        red.append(f"the retry agent is blocked: {reading['retry_blocked']}")
    return verdict("launch_agents", red, yellow)


def sittings(reading: dict[str, Any], control: MaintenanceControl) -> Check:
    red: list[str] = []
    yellow: list[str] = []
    # A day with no carousel anywhere needs no sitting, so only work left undone is a fault.
    if reading["hour"] >= control.sittings_check_hour and reading["due"] and not reading["sat"]:
        red.append(
            f"no school has had its sitting today by {control.sittings_check_hour}:00 "
            f"while {len(reading['due'])} have one due"
        )
    if reading["failed_moves"]:
        yellow.append(f"{reading['failed_moves']} sitting moves failed today")
    # An account resting after "Try Again Later" or a challenge gets no sitting, post,
    # edit, like, story share or follow until its rest ends; the rest itself is the fix.
    yellow += [
        f"wat2do.{school} rests until {rest['until']} after Instagram showed {rest['shown']!r}"
        for school, rest in reading["resting"].items()
    ]
    return verdict("sittings", red, yellow, f"{len(reading['sat'])} schools sat today")


def carousels(reading: dict[str, Any], control: MaintenanceControl) -> Check:
    """Today's carousels: posted, failed or left out, and why. A school whose draft had
    enough events to post and did not go up when its turn came is a fault; a school with
    fewer is not, since its picks wait for the next day's draft (Tony, 2027-01-01)."""
    red: list[str] = []
    yellow: list[str] = []
    statuses = reading["statuses"]
    if reading["hour"] >= control.carousels_check_hour and not statuses.get("published"):
        if reading.get("posted_by_hand"):
            # While ``post_drafts_automatically`` is off a person posts, so an afternoon
            # with nothing posted is their call, not a fault to start the agent.
            if statuses:
                yellow.append(
                    "no carousel posted today (posting is by hand; "
                    f"{statuses.get('ready_for_review', 0)} drafts wait in review)"
                )
        elif reading["to_post"]:
            red.append(
                f"no carousel posted today while {len(reading['to_post'])} drafts are ready to post"
            )
    for failure in reading["failures"]:
        if _TOKEN_ERROR in (failure["error"] or "").lower():
            continue  # graph_tokens reports it, for a person
        red.append(_carousel_fault(failure))
    for failure in reading.get("waiting") or []:
        yellow.append(f"{_carousel_fault(failure)}, waiting: {failure['reason']}")
    if reading["music_failed"]:
        yellow.append(f"{reading['music_failed']} posted carousels have no song")
    if reading["story_failed"]:
        yellow.append(f"{reading['story_failed']} posted carousels have no story")
    summary = (
        ", ".join(f"{count} {status}" for status, count in sorted(statuses.items()))
        or "no drafts today"
    )
    if reading["to_post"]:
        summary += f"; {len(reading['to_post'])} drafts still to post"
    return verdict("carousels", red, yellow, summary)


def _carousel_fault(failure: dict[str, Any]) -> str:
    if failure["error"] is None:
        return f"{failure['school']} carousel was ready but not posted"
    return f"{failure['school']} carousel failed: {failure['error']}"


def posted_carousels(reading: dict[str, Any], control: MaintenanceControl) -> Check:
    """Every carousel posted in the last `posted_carousel_days` is still on Instagram
    (Tony, 2026-12-08: wat2do.brocku's 12-04 carousel was deleted about a day later and
    nobody noticed for four days). The accounts' newest posts are read once a day, so a
    carousel posted since its account's last read waits for the next one. An account
    whose list is stale (a dead token), or a carousel older than its account's newest
    posts, cannot be checked: the summary names them without calling them missing."""
    red: list[str] = []
    yellow: list[str] = []
    unchecked: dict[str, str] = {}
    for row in reading["unlisted"]:
        snapshot = row["snapshot_hours"]
        if snapshot is None or snapshot > control.posted_carousel_snapshot_max_hours:
            unchecked[row["school"]] = (
                "never read" if snapshot is None else f"posts last read {snapshot:.0f} h ago"
            )
        elif row["after_snapshot"]:
            continue
        elif row["beyond_list"]:
            unchecked[f"{row['school']} {row['date']}"] = "older than its newest posts"
        else:
            line = f"{row['school']} {row['date']} carousel is no longer on Instagram: {row['permalink']}"
            if row["waiting"]:
                yellow.append(f"{line}, waiting: {row['waiting']}")
            elif row["hours"] >= control.posted_carousel_red_hours:
                red.append(line)
            else:
                yellow.append(line)
    check = verdict(
        "posted_carousels",
        red,
        yellow,
        f"{reading['listed']} carousels posted in the last {control.posted_carousel_days} "
        "days are on Instagram",
    )
    if not unchecked:
        return check
    note = "can't verify " + ", ".join(f"{name} ({why})" for name, why in sorted(unchecked.items()))
    return replace(check, summary=f"{check.summary}; {note}")


def follows(reading: dict[str, Any], control: MaintenanceControl) -> Check:
    """Every approved club's Instagram account goes into the same follow queue as the
    crawl's finds (the worker's hourly club sync) and is followed from there. Clubs still
    without a logo are red only when the club logo lane could not read them all within a day
    at the last day's pace: a batch of old clubs that just got their Instagram handles
    (2026-12-31, 113 of them) takes the lane an hour, and nothing is wrong."""
    red: list[str] = []
    yellow: list[str] = []
    if reading["unsynced_count"]:
        red.append(
            f"{reading['unsynced_count']} approved clubs not in the follow queue after "
            f"{control.follow_sync_hours} h (club sync stopped?): {', '.join(reading['unsynced'])}"
        )
    if reading["claimed_not_followed"]:
        red.append(
            "claimed clubs rejected or queued to unfollow: "
            + ", ".join(reading["claimed_not_followed"])
        )
    for entry, reason in (reading.get("claimed_waiting") or {}).items():
        yellow.append(f"claimed club {entry} not followed, waiting: {reason}")
    if reading["gone_count"]:
        yellow.append(
            f"{reading['gone_count']} approved clubs' accounts rejected as gone or hidden "
            f"(check a few on Instagram): {', '.join(reading['gone'])}"
        )
    if reading["unfollow_count"]:
        yellow.append(f"{reading['unfollow_count']} approved clubs' accounts queued to unfollow")
    if reading["backlog_count"]:
        yellow.append(
            f"{reading['backlog_count']} approved accounts still not followed after "
            f"{control.follow_backlog_days} days"
        )
    if reading.get("followed_without_club"):
        red.append(
            f"{reading['followed_without_club']} approved followed accounts have no club "
            "(trigger club_for_followed_account missing?)"
        )
    logos_missing, logos_read_day = reading["logos_missing_count"], reading["logos_read_day"]
    if logos_missing > control.club_logo_missing_max:
        clubs = (
            f"{logos_missing} clubs whose public profile the post sweep reads still have no "
            "logo a day after they were added"
        )
        lane = f"the club logo lane read {logos_read_day} profiles in 24 h"
        names = ", ".join(reading["logos_missing"])
        if logos_missing > logos_read_day:
            red.append(f"{clubs} ({lane}, stalled? see club_logos.json): {names}")
        else:
            yellow.append(f"{clubs}, waiting their turn ({lane}): {names}")
    return verdict("follows", red, yellow, "every approved club is queued and followed")


def discord(reading: dict[str, Any], control: MaintenanceControl) -> Check:
    """The clubs' Discord announcements (`rust/src/ingestion/discord.rs`): every server our
    channels follow has a club, since the messages of one without wait unread, and the
    reader looked lately."""
    red: list[str] = []
    if reading["without_club"]:
        red.append(
            "no club is set in public.discord_servers, so the announcements wait, for "
            + ", ".join(reading["without_club"])
        )
    minutes = reading["minutes"]
    if reading["servers"] and minutes is None:
        red.append("the clubs' Discord announcements were never read")
    elif reading["servers"] and minutes > control.discord_silence_minutes:
        red.append(f"the clubs' Discord announcements were last read {minutes:.0f} min ago")
    return verdict("discord", red, ok=f"{reading['servers']} clubs' announcements read")


def site_files(reading: dict[str, dict[str, Any]], control: MaintenanceControl) -> Check:
    """Files of `frontend/public` on the live site: each answers 200 as what it is. Without
    its CloudFront rule (`infra/terraform/web/cloudfront.tf`) a file is the website's 404 page."""
    red: list[str] = []
    for url, content_type in control.site_files.items():
        answer = reading[url]
        if answer["status"] is None:
            red.append(f"{url} gave no answer")
        elif answer["status"] != 200:
            red.append(f"{url} answered {answer['status']}")
        elif answer["content_type"] != content_type:
            red.append(f"{url} answered {answer['content_type'] or 'no type'}, not {content_type}")
    return verdict("site_files", red, ok=f"{len(control.site_files)} files of the site answer")


def graph_tokens(reading: dict[str, Any], _control: MaintenanceControl) -> Check:
    """Graph posting tokens: only Tony can make a new one, so this never starts the agent."""
    red = [f"{row['account']}: {row['problem']}" for row in reading["token_problems"]]
    yellow = (
        [f"no stats snapshot lately for {', '.join(reading['stale_snapshots'])}"]
        if reading["stale_snapshots"]
        else []
    )
    return replace(verdict("graph_tokens", red, yellow), triggers=False)


def account_status(reading: dict[str, Any], control: MaintenanceControl) -> Check:
    """What each school account's Account Status screen showed at its newest read, the
    worker's evening pass (Tony, 2026-12-03: know every day whether Instagram restricts an
    account). Red when
    Instagram shows a warning on any area; yellow when a read could not tell, or an
    account has not been read within `account_status_max_age_hours`. Only a person can
    appeal a restriction, so this never starts the agent early."""
    latest = {row["school"]: row for row in reading["latest"]}
    red = [
        f"wat2do.{row['school']} is restricted ({', '.join(row['warnings']) or 'see its screen'}): "
        f"{row['headline']}"
        for row in latest.values()
        if row["status"] == "restricted"
    ]
    yellow = [
        f"wat2do.{row['school']}'s Account Status could not be read clearly: {row['headline']}"
        for row in latest.values()
        if row["status"] == "unknown"
    ]
    unread = [
        school
        for school in reading["accounts"]
        if school not in latest or latest[school]["hours"] > control.account_status_max_age_hours
    ]
    if unread:
        yellow.append(
            f"{len(unread)} accounts' Account Status not read in "
            f"{control.account_status_max_age_hours} h: {', '.join(unread)}"
        )
    clear = sum(row["status"] == "clear" for row in latest.values())
    return replace(
        verdict("account_status", red, yellow, f"{clear} accounts clear"), triggers=False
    )


def claude_logins(reading: dict[str, str], _control: MaintenanceControl) -> Check:
    """Yellow while a login still works, since agents fail over to it; red when none does."""
    down = [
        f"the {login} Claude login is {state}"
        for login, state in sorted(reading.items())
        if state != "ok"
    ]
    if len(down) < len(reading):
        return verdict("claude_logins", [], down)
    return verdict("claude_logins", down)


JUDGES = {
    "ingestion": ingestion,
    "brave": brave,
    "following_guard": following_guard,
    "ingestion_processor": ingestion_processor,
    "post_sweep": post_sweep,
    "recorder": recorder,
    "account_notifications": account_notifications,
    "workflow": workflow,
    "notification_agent": notification_agent,
    "runners": runners,
    "emulator": emulator,
    "host": host,
    "app_serials": app_serials,
    "launch_agents": launch_agents,
    "sittings": sittings,
    "carousels": carousels,
    "posted_carousels": posted_carousels,
    "follows": follows,
    "discord": discord,
    "graph_tokens": graph_tokens,
    "account_status": account_status,
    "claude_logins": claude_logins,
    "title_svgs": title_svgs,
    "source_checks": source_checks,
    "site_files": site_files,
}


def due_triggers(
    checks: list[Check],
    triggered: dict[str, str],
    runs_today: int,
    now: datetime,
    control: MaintenanceControl,
) -> list[str]:
    """The red checks that start the agent now: each at most once per debounce window,
    and none once today's extra runs are spent."""
    if runs_today >= control.triggered_runs_per_day:
        return []
    window = timedelta(hours=control.trigger_debounce_hours)
    return [
        check.name
        for check in checks
        if check.status == "red"
        and check.triggers
        and (
            check.name not in triggered
            or now - datetime.fromisoformat(triggered[check.name]) >= window
        )
    ]
