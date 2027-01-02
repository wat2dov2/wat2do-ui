import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from services.instagram_emulator import direct as direct_module
from services.instagram_emulator.device import Node
from services.instagram_sessions import moves

TOKEN = "0f6b3c1e-1234-4c5d-9e8f-abcdefabcdef"
PRE_VET = moves.ClaimTarget(
    club_id=41,
    name="TMU Pre-Vet Club",
    handle="tmuprevet",
    token=TOKEN,
    tokens=frozenset({TOKEN}),
)


@pytest.fixture(autouse=True)
def sitting(monkeypatch, tmp_path):
    monkeypatch.setenv("WAT2DO_SITTING_SCHOOL", "tmu")
    monkeypatch.setenv("WAT2DO_SITTING_DIR", str(tmp_path))
    # The worker holds the emulator for the sitting; a move never takes the lock itself.
    monkeypatch.setenv("WAT2DO_EMULATOR_HELD", "1")
    monkeypatch.setattr(moves, "LOG_DIR", tmp_path / "log")
    monkeypatch.setattr(
        moves.school_service,
        "get_school",
        lambda slug: SimpleNamespace(id=7, name="Toronto Metropolitan University", language="en"),
    )


@pytest.mark.parametrize(
    "reply",
    [
        "follow @someone for more",
        "email me at someone@gmail.com",
        "click https://bit.ly/xyz",
        "your code is 123456",
        "x" * 400,
        "",
    ],
)
def test_unsafe_replies_are_refused(reply):
    assert moves.safe_reply(reply) is None


def test_a_safe_reply_is_plain_one_line_ascii():
    assert (
        moves.safe_reply("Just shared it,\n good luck! 🎉 Café")
        == "Just shared it, good luck! Cafe"
    )
    assert moves.safe_reply("email team@wat2do.io or see wat2do.io/events/submit")


class _Reader:
    replies: list[str] = []
    sent: list[tuple] = []
    hearts: list[str] = []
    thread: list[dict] = []

    def __init__(self, device, school, thread, opener):
        self.stale = False
        self.name = thread

    def send_reply(self, text):
        _Reader.replies.append(text)
        _Reader.thread = [*_Reader.thread, {"from": "us", "text": text}]

    def heart(self):
        _Reader.hearts.append(self.name)
        return True

    def send_claim(self, text, *, handle, tokens):
        _Reader.sent.append((text, handle, tokens))
        return "typed and sent the claim message"

    def read(self):
        return _Reader.thread


@pytest.fixture
def reader(monkeypatch):
    _Reader.replies = []
    _Reader.sent = []
    _Reader.hearts = []
    _Reader.thread = []
    monkeypatch.setattr(moves, "ThreadReader", _Reader)
    monkeypatch.setattr(moves, "refuse_if_excluded", lambda handle: None)
    monkeypatch.setattr(moves.time, "sleep", lambda seconds: None)
    return _Reader


@pytest.fixture
def claims_on(monkeypatch):
    """Claim messages as they were sent before 2026-11-25 switched them off."""
    monkeypatch.setattr(
        moves, "DMS", moves.DMS.model_copy(update={"claim_sends_per_account_per_day": 6})
    )


def _log_request_handled(hours_ago, move="share", thread="TMU Pre-Vet Club"):
    """Our sitting shared or featured the post this thread asked for, ``hours_ago``."""
    ended = moves.datetime.now(moves.timezone.utc) - moves.timedelta(hours=hours_ago)
    day = ended.astimezone(moves.TORONTO).date().isoformat()
    moves.LOG_DIR.mkdir(parents=True, exist_ok=True)
    with (moves.LOG_DIR / f"{day}.jsonl").open("a") as log:
        entry = {"school": "tmu", "move": move, "thread": thread, "ok": True}
        log.write(json.dumps({**entry, "ended": ended.isoformat()}) + "\n")


@pytest.fixture
def due(claims_on):
    """The Pre-Vet thread's request was handled a day ago, so its claim follow-up is due."""
    _log_request_handled(hours_ago=moves.DMS.claim_follow_up_hours + 4)


def _args(**values):
    return SimpleNamespace(**{"thread": "TMU Pre-Vet Club", "text": "", "claim": None, **values})


def test_a_zero_daily_claim_limit_switches_claims_off(monkeypatch, reader):
    monkeypatch.setattr(
        moves, "DMS", moves.DMS.model_copy(update={"claim_sends_per_account_per_day": 0})
    )
    monkeypatch.setattr(moves, "claim_target", lambda handle: PRE_VET)
    with pytest.raises(moves.MoveError, match="switched off"):
        moves.claim(object(), SimpleNamespace(thread="TMU Pre-Vet Club", username="tmuprevet"))
    assert reader.sent == []


def test_a_claim_sends_the_clubs_own_link_but_never_prints_it(monkeypatch, reader, due):
    monkeypatch.setattr(moves, "claim_target", lambda handle: PRE_VET)
    result = moves.claim(object(), SimpleNamespace(thread="TMU Pre-Vet Club", username="tmuprevet"))
    ((sent, handle, tokens),) = reader.sent
    # The reader checks the thread is the club's own and any waiting draft is its link.
    assert handle == "tmuprevet" and tokens == {TOKEN}
    assert "keep featuring your events" in sent and "claim your club" in sent
    assert f"https://tmu.wat2do.io/claim/{TOKEN}" in sent
    assert result["status"] == "typed and sent the claim message"
    assert TOKEN not in json.dumps(result)


def _log_claims(count, minutes_ago):
    moves.LOG_DIR.mkdir(parents=True, exist_ok=True)
    ended = moves.datetime.now(moves.timezone.utc) - moves.timedelta(minutes=minutes_ago)
    with (moves.LOG_DIR / f"{moves._today()}.jsonl").open("a") as log:
        for _ in range(count):
            log.write(
                json.dumps(
                    {"school": "tmu", "move": "claim", "ok": True, "ended": ended.isoformat()}
                )
                + "\n"
            )
        # Another school's sends and failed tries never count.
        log.write(
            json.dumps({"school": "uwo", "move": "claim", "ok": True, "ended": ended.isoformat()})
            + "\n"
        )
        log.write(
            json.dumps({"school": "tmu", "move": "claim", "ok": False, "ended": ended.isoformat()})
            + "\n"
        )


def test_an_account_sends_at_most_its_daily_claims(monkeypatch, reader, due):
    monkeypatch.setattr(moves, "claim_target", lambda handle: PRE_VET)
    _log_claims(moves.DMS.claim_sends_per_account_per_day, minutes_ago=60)
    with pytest.raises(moves.MoveError, match="for today"):
        moves.claim(object(), SimpleNamespace(thread="TMU Pre-Vet Club", username="tmuprevet"))
    assert reader.sent == []


def test_a_claim_waits_out_the_gap_after_the_last_send(monkeypatch, reader, due):
    monkeypatch.setattr(moves, "claim_target", lambda handle: PRE_VET)
    slept = []
    monkeypatch.setattr(moves.time, "sleep", slept.append)
    _log_claims(1, minutes_ago=0)
    moves.claim(object(), SimpleNamespace(thread="TMU Pre-Vet Club", username="tmuprevet"))
    (wait,) = slept
    assert moves.DMS.claim_send_gap_min_seconds - 5 <= wait <= moves.DMS.claim_send_gap_max_seconds
    assert len(reader.sent) == 1


class _Table:
    """One table of a fake database: filters by ``eq``, records inserts."""

    def __init__(self, rows, inserted):
        self.rows = rows
        self.inserted = inserted
        self.filters = {}
        self.row = None

    def select(self, *_columns):
        return self

    def eq(self, column, value):
        self.filters[column] = value
        return self

    def ilike(self, *_args):
        return self

    def limit(self, _count):
        return self

    def insert(self, row):
        self.row = {**row, "claim_token": "new-token"}
        self.inserted.append(self.row)
        return self

    def execute(self):
        if self.row is not None:
            rows = [self.row]
        else:
            rows = [r for r in self.rows if all(r.get(k) == v for k, v in self.filters.items())]
        return SimpleNamespace(data=rows)


@pytest.fixture
def database(monkeypatch):
    tables = {
        "clubs": [
            {
                "id": 41,
                "school_id": 7,
                "club_name": "TMU Pre-Vet Club",
                "ig": "@TMUPreVet",
                "created_by": None,
            }
        ],
        "instagram_excluded_clubs": [],
        "club_members": [],
        "outreach_leads": [
            {"club_id": 41, "claim_token": "old-token", "status": "claimed"},
            {"club_id": 41, "claim_token": TOKEN, "status": "new"},
        ],
    }
    inserted: list[dict] = []
    db = SimpleNamespace(table=lambda name: _Table(tables[name], inserted))
    monkeypatch.setattr(moves, "get_sb", lambda: db)
    monkeypatch.setattr(direct_module, "get_sb", lambda: db)
    return SimpleNamespace(tables=tables, inserted=inserted)


def test_left_out_lists_every_excluded_account_as_a_plain_handle(database):
    database.tables["instagram_excluded_clubs"].extend(
        [{"ig_handle": "@UWaterlooViVA"}, {"ig_handle": "hillelyork"}]
    )
    assert moves.left_out(None, SimpleNamespace()) == {"left_out": ["hillelyork", "uwaterlooviva"]}


def test_a_claim_target_carries_every_token_of_its_club(database):
    target = moves.claim_target("tmuprevet")
    assert (target.club_id, target.handle, target.token) == (41, "tmuprevet", TOKEN)
    assert target.tokens == {"old-token", TOKEN.casefold()}
    assert database.inserted == []


def test_a_club_that_asked_to_be_left_out_has_no_claim_target(database):
    database.tables["instagram_excluded_clubs"].append({"ig_handle": "tmuprevet"})
    with pytest.raises(moves.EmulatorError, match="left out"):
        moves.claim_target("tmuprevet")


def _log_sent_claim(day, result):
    moves.LOG_DIR.mkdir(parents=True, exist_ok=True)
    entry = {"school": "tmu", "move": "claim", "ok": True, "ended": f"{day}T15:00:00+00:00"}
    # Every move's log line names its thread, as `main` writes it.
    entry["thread"] = result["thread"]
    with (moves.LOG_DIR / f"{day}.jsonl").open("a") as log:
        log.write(json.dumps({**entry, "result": result}) + "\n")


@pytest.mark.parametrize(
    "handled",
    [
        # Nothing handled in this thread: a claim never goes out on its own.
        None,
        # Shared just now: the claim waits for the follow-up a day later.
        ("share", 1),
        ("feature", 1),
        # Shared a day ago, but in another thread.
        ("share", 30, "GiveBack"),
    ],
)
def test_a_claim_only_follows_up_a_day_after_the_request(monkeypatch, reader, claims_on, handled):
    if handled:
        move, hours, *thread = handled
        _log_request_handled(
            hours_ago=hours, move=move, thread=thread[0] if thread else "TMU Pre-Vet Club"
        )
    monkeypatch.setattr(moves, "claim_target", lambda handle: PRE_VET)
    with pytest.raises(moves.MoveError, match="Not due"):
        moves.claim(object(), SimpleNamespace(thread="TMU Pre-Vet Club", username="tmuprevet"))
    assert reader.sent == []


def test_a_featured_request_a_day_old_is_due_for_its_claim(monkeypatch, reader, claims_on):
    _log_request_handled(hours_ago=moves.DMS.claim_follow_up_hours + 1, move="feature")
    monkeypatch.setattr(moves, "claim_target", lambda handle: PRE_VET)
    moves.claim(object(), SimpleNamespace(thread="TMU Pre-Vet Club", username="tmuprevet"))
    assert len(reader.sent) == 1


def test_the_inbox_marks_threads_whose_claim_follow_up_is_due(monkeypatch, reader):
    def row(name, ours):
        return SimpleNamespace(
            name=name, preview="Sent 1d ago", age_days=1.0, unread=False, request=False, ours=ours
        )

    rows = [
        row("TMU Pre-Vet Club", True),
        # They wrote since our reply: a person answers first.
        row("GiveBack", False),
        # Shared only an hour ago.
        row("tmublueprint", True),
        # Already claimed.
        row("tmaps105", True),
        # Never asked for anything.
        row("iraniantmu", True),
    ]
    monkeypatch.setattr(
        moves, "read_inbox", lambda device, user, requests: [] if requests else rows
    )
    monkeypatch.setattr(moves, "user", lambda: 10)
    day = moves.DMS.claim_follow_up_hours + 4
    for thread, hours in (
        ("TMU Pre-Vet Club", day),
        ("GiveBack", day),
        ("tmublueprint", 1),
        ("tmaps105", day),
    ):
        _log_request_handled(hours_ago=hours, thread=thread)
    _log_sent_claim(moves._today(), {"thread": "tmaps105", "club_id": 9})
    listed = {
        thread["name"]: thread["claim_due"] for thread in moves.inbox(object(), _args())["threads"]
    }
    assert listed == {
        "TMU Pre-Vet Club": True,
        "GiveBack": False,
        "tmublueprint": False,
        "tmaps105": False,
        "iraniantmu": False,
    }


@pytest.mark.parametrize(
    "result",
    [
        # A send logged since 2026-11-25 names the club by its ID...
        {"thread": "tmuprevet", "claim_for": "Renamed Club", "club_id": 41},
        # ...and one logged before by its name only.
        {"thread": "TMU Pre-Vet Club", "claim_for": "TMU Pre-Vet Club"},
    ],
)
def test_a_club_is_sent_its_claim_message_once_ever(database, result):
    _log_sent_claim("2026-11-20", result)
    with pytest.raises(moves.MoveError, match="already sent"):
        moves.claim_target("tmuprevet")


def test_another_schools_or_a_failed_claim_does_not_count_as_sent(database):
    moves.LOG_DIR.mkdir(parents=True, exist_ok=True)
    with (moves.LOG_DIR / "2026-11-20.jsonl").open("a") as log:
        for school, ok in (("uwo", True), ("tmu", False)):
            entry = {
                "school": school,
                "move": "claim",
                "ok": ok,
                "ended": "2026-11-20T15:00:00+00:00",
            }
            log.write(json.dumps({**entry, "result": {"club_id": 41}}) + "\n")
    assert moves.claim_target("tmuprevet").club_id == 41


def test_a_sitting_never_sees_a_claim_link_it_reads(monkeypatch, reader):
    link = f"https://tmu.wat2do.io/claim/{TOKEN}"
    reader.thread = [{"from": "us", "text": f"Takes one click: {link} Thank you!"}]
    row = SimpleNamespace(
        name="TMU Pre-Vet Club",
        preview=f"You: Takes one click: {link}",
        age_days=0.5,
        unread=False,
        request=False,
        ours=True,
    )
    monkeypatch.setattr(moves, "read_inbox", lambda device, user, requests: [row])
    monkeypatch.setattr(moves, "user", lambda: 10)
    read = moves.read(object(), _args())
    listed = moves.inbox(object(), _args())
    assert read["messages"][0]["text"] == "Takes one click: [claim link] Thank you!"
    assert listed["threads"][0]["preview"] == "You: Takes one click: [claim link]"
    assert TOKEN not in json.dumps([read, listed])


def test_an_unsafe_reply_is_refused_before_anything_is_typed(reader):
    with pytest.raises(moves.MoveError, match="Refused"):
        moves.reply(object(), _args(text="dm @other for promo"))
    assert reader.replies == []


class _Calm:
    """An emulator showing no challenge."""

    def challenge(self):
        return None


class _Screen:
    def __init__(self, nodes):
        self.nodes = nodes
        self.tapped = []
        self.taps_at = []

    def screen(self):
        return self.nodes

    def tap(self, node):
        self.tapped.append(node.label)

    def adb(self, *args):
        self.taps_at.append(args)

    def watch(self, look, *, seconds=None, fresh=False):
        return look(self.screen())

    def find(self, pattern, nodes=None):
        return next((n for n in nodes or self.screen() if pattern.match(n.label)), None)


SEND = Node("Send", "", (900, 1400, 1060, 1480))
OK = Node("OK", "", (400, 900, 680, 980))


def test_a_shot_waits_for_the_screen_and_gives_its_tap_points_with_the_picture(tmp_path):
    seen = []

    class _Shooting(_Screen):
        def screen(self):
            seen.append("read")
            return super().screen()

        def screenshot(self):
            seen.append("shot")
            return b"png"

    answer = moves.shot(_Shooting([OK]), SimpleNamespace())
    # The read, which waits for a still screen, comes before the picture.
    assert seen == ["read", "shot"]
    assert (tmp_path / answer["path"]).read_bytes() == b"png"
    assert answer["elements"] == [{"text": "OK", "id": "", "at": "540,940"}]


@pytest.mark.parametrize(
    ("dumpsys", "shown"), [("  mInputShown=true\n", True), ("  mInputShown=false\n", False)]
)
def test_a_shot_says_whether_the_keyboard_is_up(tmp_path, dumpsys, shown):
    """A tap meant for the screen under the keyboard types a letter instead (2026-12-02)."""

    class _Keyboard(_Screen):
        def screenshot(self):
            return b"png"

        def adb(self, *args):
            return dumpsys if args[-1] == "input_method" else ""

    assert moves.shot(_Keyboard([OK]), SimpleNamespace())["keyboard"] is shown


@pytest.mark.parametrize("label", ["Send", "send", "Send post", "Send separately"])
def test_nothing_that_sends_can_be_tapped_by_label(label):
    device = _Screen([SEND, OK])
    with pytest.raises(moves.MoveError, match="Refused"):
        moves.tap(device, SimpleNamespace(at=None, label=label, until=None))
    assert device.tapped == []


def test_nothing_that_sends_can_be_tapped_by_point():
    device = _Screen([SEND, OK])
    with pytest.raises(moves.MoveError, match="Send button"):
        moves.tap(device, SimpleNamespace(at="950,1440", label=None, until=None))
    moves.tap(device, SimpleNamespace(at="500,940", label=None, until=None))
    moves.tap(device, SimpleNamespace(at=None, label="ok", until=None))
    assert device.taps_at == [("shell", "input", "tap", "500", "940")]
    assert device.tapped == ["OK"]


def test_a_recorded_post_keeps_its_like_gif_and_repost_due(monkeypatch, tmp_path):
    # 2027-01-01: the song was recorded before the plan was read again, and the sitting
    # then had no like, GIF and repost to do.
    monkeypatch.setenv("WAT2DO_SITTING_DIR", str(tmp_path))
    monkeypatch.setenv("WAT2DO_SITTING_SCHOOL", "upenn")
    posted = {"status": "published", "permalink": "https://x/p/NEW/", "batch_id": "b1"}
    monkeypatch.setattr(moves.hand_post, "record", lambda school, permalink: dict(posted))
    wanted = SimpleNamespace(kind="post", sharing=False, permalink=None)
    monkeypatch.setenv("WAT2DO_SITTING_FIRST_PASS", "1")
    moves.record_move(None, wanted)
    assert moves._kept_engagement() is None
    monkeypatch.delenv("WAT2DO_SITTING_FIRST_PASS")
    assert moves.record_move(None, wanted) == posted
    assert moves._kept_engagement() == {"batch_id": "b1", "gif_due": True}


def test_a_lost_tap_is_made_again_until_the_next_screen_shows():
    # The composer's first tap on "Select" was lost twice (2027-01-01).
    class _Slow(_Screen):
        def tap(self, node):
            super().tap(node)
            if len(self.tapped) == 2:
                self.nodes = [Node("Cancel", "", (900, 1400, 1060, 1480))]

    device = _Slow([Node("Select", "", (900, 1400, 1060, 1480))])
    wanted = SimpleNamespace(at=None, label="Select", until="Cancel")
    assert moves.tap(device, wanted) == {"tapped": "Select", "shows": "Cancel"}
    assert device.tapped == ["Select", "Select"]
    device = _Screen([OK])
    with pytest.raises(moves.MoveError, match="never showed"):
        moves.tap(device, SimpleNamespace(at=None, label="OK", until="Cancel"))


def test_only_a_post_they_shared_in_the_thread_can_be_acted_on(monkeypatch, reader):
    post = "https://www.instagram.com/p/ABC123/"
    reader.thread = [{"from": "them", "shared_url": post, "shared_owner": "tmuprevet"}]
    requested = []
    monkeypatch.setattr(
        moves.items, "request_carousel", lambda url, *, school: requested.append((url, school))
    )
    assert moves.feature(object(), _args(post=post))["post"] == post
    with pytest.raises(moves.MoveError, match="not shared by them"):
        moves.feature(object(), _args(post="https://www.instagram.com/p/OTHER/"))
    reader.thread = [{"from": "us", "shared_url": post, "shared_owner": "wat2do.tmu"}]
    with pytest.raises(moves.MoveError, match="not shared by them"):
        moves.feature(object(), _args(post=post))
    assert requested == [(post, "tmu")]


def test_each_move_logs_its_times_and_never_message_text(monkeypatch, tmp_path, reader, capsys):
    reader.thread = [{"from": "them", "text": "secret words", "sender": "tmuprevet"}]

    monkeypatch.setattr(moves, "EmulatorDevice", _Calm)
    assert moves.main(["read", "TMU Pre-Vet Club"]) == 0
    printed = json.loads(capsys.readouterr().out)
    assert printed["messages"][0]["text"] == "secret words"
    (entry,) = [
        json.loads(line)
        for line in next((tmp_path / "log").glob("*.jsonl")).read_text().splitlines()
    ]
    assert entry["move"] == "read" and entry["ok"] and entry["started"] <= entry["ended"]
    assert "secret words" not in json.dumps(entry)


def test_a_refused_move_exits_nonzero_with_its_reason(monkeypatch, capsys, reader):
    monkeypatch.setattr(moves, "EmulatorDevice", _Calm)
    assert moves.main(["reply", "TMU Pre-Vet Club", "--text", "dm @x"]) == 1
    assert "Refused" in json.loads(capsys.readouterr().out)["error"]


def test_a_french_school_sends_no_dm_and_logs_no_text(monkeypatch, tmp_path, capsys, reader):
    monkeypatch.setenv("WAT2DO_SITTING_SCHOOL", "udem")
    monkeypatch.setattr(
        moves.school_service, "get_school", lambda slug: SimpleNamespace(id=3, language="fr")
    )
    reader.thread = [{"from": "them", "text": "merci!", "sender": "clubudem"}]
    monkeypatch.setattr(moves, "EmulatorDevice", _Calm)
    assert moves.main(["reply", "Club UdeM", "--text", "Avec plaisir!"]) == 1
    assert json.loads(capsys.readouterr().out) == {"error": "no DMs on French schools"}
    assert moves.main(["claim", "Club UdeM", "clubudem"]) == 1
    assert json.loads(capsys.readouterr().out) == {"error": "no DMs on French schools"}
    assert reader.replies == [] and reader.sent == []
    logged = next((tmp_path / "log").glob("*.jsonl")).read_text()
    assert "Avec plaisir" not in logged and "merci" not in logged
    # Its sitting is never told a claim follow-up is due.
    _log_request_handled(hours_ago=moves.DMS.claim_follow_up_hours + 4, thread="Club UdeM")
    row = SimpleNamespace(
        name="Club UdeM", preview="", age_days=1.0, unread=False, request=False, ours=True
    )
    monkeypatch.setattr(
        moves, "read_inbox", lambda device, user, requests: [] if requests else [row]
    )
    monkeypatch.setattr(moves, "user", lambda: 10)
    assert moves.inbox(object(), _args())["threads"][0]["claim_due"] is False


def test_ig_stories_answers_and_logs_why_each_post_was_not_shared(monkeypatch, tmp_path, capsys):
    not_shared = {
        "https://www.instagram.com/p/AAA/": "The photo sticker did not move to the post's corner"
    }
    monkeypatch.setattr(moves, "EmulatorDevice", _Calm)
    monkeypatch.setattr(moves, "_story_carousel", lambda: {"id": "batch-1"})
    monkeypatch.setattr(
        moves.stories,
        "share",
        lambda device, school, batch_id: moves.stories.Story(shared=2, total=3, failed=not_shared),
    )
    assert moves.main(["stories"]) == 0
    assert json.loads(capsys.readouterr().out) == {"shared": 2, "of": 3, "not_shared": not_shared}
    (entry,) = [
        json.loads(line)
        for line in next((tmp_path / "log").glob("*.jsonl")).read_text().splitlines()
    ]
    assert entry["move"] == "stories" and entry["result"]["not_shared"] == not_shared


# --- the notification agent's moves ------------------------------------------------


@pytest.fixture
def agent(monkeypatch, tmp_path, reader):
    monkeypatch.setattr(moves.notification, "STATE_DIR", tmp_path / "agent")
    monkeypatch.setattr(moves.notification, "_PAUSED", tmp_path / "agent" / "paused.json")
    monkeypatch.setattr(moves, "EmulatorDevice", _Calm)
    return reader


def _logged(move, thread="TMU Pre-Vet Club", minutes_ago=5, **extra):
    moves.LOG_DIR.mkdir(parents=True, exist_ok=True)
    # Earlier today, never before midnight in Toronto (the day the caps count by), so a
    # run in the first minutes after midnight still logs the move to today.
    now = moves.datetime.now(moves.TORONTO)
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    ended = max(now - moves.timedelta(minutes=minutes_ago), midnight)
    entry = {
        "school": "tmu",
        "move": move,
        "thread": thread,
        "ok": True,
        "ended": ended.isoformat(),
    }
    with (moves.LOG_DIR / f"{moves._today()}.jsonl").open("a") as log:
        log.write(json.dumps({**entry, **extra}) + "\n")


def test_a_reply_answers_each_message_of_theirs_once(agent, capsys):
    agent.thread = [{"from": "them", "text": "can you repost this?", "sender": "tmuprevet"}]
    assert moves.main(["reply", "TMU Pre-Vet Club", "--text", "Sure, done!"]) == 0
    assert json.loads(capsys.readouterr().out) == {
        "thread": "TMU Pre-Vet Club",
        "status": "reply sent",
    }
    # Our reply is now the newest message: nothing more until they write again.
    assert moves.main(["reply", "TMU Pre-Vet Club", "--text", "Done again!"]) == 1
    assert "already answered" in json.loads(capsys.readouterr().out)["error"]
    # A follow-up question the same day gets its own answer.
    agent.thread = [*agent.thread, {"from": "them", "text": "how do we submit an event?"}]
    assert moves.main(["reply", "TMU Pre-Vet Club", "--text", "At wat2do.io/submit"]) == 0
    assert agent.replies == ["Sure, done!", "At wat2do.io/submit"]
    # The log keeps when it was sent, never what.
    assert "Sure, done!" not in next(moves.LOG_DIR.glob("*.jsonl")).read_text()


def test_a_thread_gets_at_most_its_daily_replies(agent):
    agent.thread = [{"from": "them", "text": "one more question", "sender": "tmuprevet"}]
    for _ in range(moves.DMS.replies_per_thread_per_day):
        _logged("reply")
    with pytest.raises(moves.MoveError, match="replies today"):
        moves.reply(_Calm(), _args(text="Sure!"))
    assert agent.replies == []


def test_an_account_sends_at_most_its_daily_replies(agent):
    for number in range(moves.DMS.replies_per_account_per_day):
        _logged("reply", thread=f"club {number}")
    with pytest.raises(moves.MoveError, match="for today"):
        moves.reply(_Calm(), _args(text="Sure, done!"))
    assert agent.replies == []


@pytest.mark.parametrize(
    "words",
    [
        "please stop featuring our events",
        "Can you ask us first before you post?",
        "We don't want to be tracked, remove us",
        "please take this down",
        "Merci d'arreter de partager nos evenements",
    ],
)
def test_a_thread_that_asked_to_be_left_out_gets_nothing(agent, words):
    agent.thread = [{"from": "them", "text": words, "sender": "tmuprevet"}]
    for move, args in (
        (moves.reply, _args(text="Sure, done!")),
        (moves.heart, _args()),
        (moves.accept, _args()),
        (moves.boost, _args(post="https://www.instagram.com/p/ABC123/")),
    ):
        with pytest.raises(moves.MoveError, match="left out"):
            move(_Calm(), args)
    assert agent.replies == [] and agent.hearts == []


def test_an_opt_out_is_acknowledged_once(agent):
    agent.thread = [{"from": "them", "text": "please stop featuring us", "sender": "tmuprevet"}]
    _logged("opt-out")
    moves.reply(_Calm(), _args(text="Got it, sorry about that!"))
    assert agent.replies == ["Got it, sorry about that!"]


def test_an_excluded_club_gets_nothing(agent, monkeypatch):
    agent.thread = [{"from": "them", "text": "can you repost this?", "sender": "tmuprevet"}]

    def refuse(handle):
        if handle == "tmuprevet":
            raise moves.LeftOut("left out")

    monkeypatch.setattr(moves, "refuse_if_excluded", refuse)
    with pytest.raises(moves.MoveError, match="left out"):
        moves.heart(_Calm(), _args())


def test_a_heart_goes_once_to_the_thread_asked_for(agent):
    agent.thread = [{"from": "them", "text": "thank you!!", "sender": "tmuprevet"}]
    moves.heart(_Calm(), _args())
    _logged("heart")
    with pytest.raises(moves.MoveError, match="already got a heart"):
        moves.heart(_Calm(), _args())
    assert agent.hearts == ["TMU Pre-Vet Club"]


def test_a_post_is_boosted_once(agent, monkeypatch):
    post = "https://www.instagram.com/p/ABC123/"
    agent.thread = [{"from": "them", "shared_url": post, "shared_owner": "tmuprevet"}]
    done = []
    monkeypatch.setattr(moves, "like_and_repost", lambda device, user, url: done.append("liked"))
    monkeypatch.setattr(moves.items, "request_carousel", lambda url, *, school: done.append(url))
    monkeypatch.setattr(moves, "share_to_story", lambda device, school, url: done.append("story"))
    monkeypatch.setattr(moves, "user", lambda: 10)

    class _Roomy(_Calm):
        def free_data_megabytes(self):
            return 10_000

    result = moves.boost(_Roomy(), _args(post=post))
    assert result == {"status": "shared to the story", "post": post, "liked_and_reposted": True}
    assert done == ["liked", post, "story"]
    _logged("boost", post=post)
    with pytest.raises(moves.MoveError, match="already boosted"):
        moves.boost(_Roomy(), _args(post=post))
    # A post a sitting shared to the story counts too.
    other = "https://www.instagram.com/p/SHARED/"
    agent.thread = [{"from": "them", "shared_url": other, "shared_owner": "tmuprevet"}]
    _logged("share", result={"post": other})
    with pytest.raises(moves.MoveError, match="already boosted"):
        moves.boost(_Roomy(), _args(post=other))


def test_a_failed_like_is_tried_again_then_reported_not_hidden(agent, monkeypatch):
    # 2026-11-30: a boost's like and repost failed and nobody saw it.
    post = "https://www.instagram.com/p/ABC123/"
    agent.thread = [{"from": "them", "shared_url": post, "shared_owner": "tmuprevet"}]
    tries = []

    def failing(device, user, url):
        tries.append(url)
        raise moves.EmulatorError("Instagram did not show the post as reposted")

    monkeypatch.setattr(moves, "like_and_repost", failing)
    monkeypatch.setattr(moves.items, "request_carousel", lambda url, *, school: None)
    monkeypatch.setattr(moves, "share_to_story", lambda device, school, url: None)
    monkeypatch.setattr(moves, "user", lambda: 10)

    class _Roomy(_Calm):
        def free_data_megabytes(self):
            return 10_000

    result = moves.boost(_Roomy(), _args(post=post))
    assert tries == [post, post]
    assert result["liked_and_reposted"] is False
    assert "problems" in result["problem"]

    # Once a second try works, it counts as done.
    tries.clear()

    def flaky(device, user, url):
        tries.append(url)
        if len(tries) == 1:
            raise moves.EmulatorError("Instagram did not open the post")

    monkeypatch.setattr(moves, "like_and_repost", flaky)
    agent.thread = [
        {"from": "them", "shared_url": "https://www.instagram.com/p/OTHER/", "shared_owner": "x"}
    ]
    other = moves.boost(_Roomy(), _args(post="https://www.instagram.com/p/OTHER/"))
    assert other["liked_and_reposted"] is True and "problem" not in other


def test_a_challenge_stops_the_move_and_rests_the_account(agent, monkeypatch, capsys):
    class _Challenged:
        def challenge(self):
            return "Confirm you're human to use your account"

    monkeypatch.setattr(moves, "EmulatorDevice", _Challenged)
    assert moves.main(["heart", "TMU Pre-Vet Club"]) == 1
    assert "Stopped" in json.loads(capsys.readouterr().out)["error"]
    assert moves.notification.paused_until("tmu") is not None
    # Every move that acts waits out the rest; looking still works.
    monkeypatch.setattr(moves, "EmulatorDevice", _Calm)
    assert moves.main(["reply", "TMU Pre-Vet Club", "--text", "hi"]) == 1
    assert "paused until" in json.loads(capsys.readouterr().out)["error"]
    assert moves.main(["read", "TMU Pre-Vet Club"]) == 0


def test_a_dry_run_reads_the_recording_and_touches_nothing(monkeypatch, tmp_path, capsys):
    recording = tmp_path / "thread.json"
    post = "https://www.instagram.com/p/ABC123/"
    recording.write_text(
        json.dumps(
            {
                "thread": "TMU Pre-Vet Club",
                "messages": [
                    {
                        "from": "them",
                        "text": "repost pls",
                        "shared_url": post,
                        "shared_owner": "tmuprevet",
                    }
                ],
                "inbox": [],
            }
        )
    )
    monkeypatch.setenv(moves.notification.DRY_RUN, str(recording))
    monkeypatch.setattr(moves, "EmulatorDevice", None)
    assert moves.main(["read", "TMU Pre-Vet Club"]) == 0
    assert json.loads(capsys.readouterr().out)["messages"][0]["text"] == "repost pls"
    assert moves.main(["boost", "TMU Pre-Vet Club", "--post", post]) == 0
    assert json.loads(capsys.readouterr().out)["status"] == "boost done"
    assert (
        moves.main(["boost", "TMU Pre-Vet Club", "--post", "https://www.instagram.com/p/X/"]) == 0
    )
    assert "not shared by them" in json.loads(capsys.readouterr().out)["error"]
    assert json.loads(recording.read_text())["done"] == ["boost"]
    assert not moves.LOG_DIR.exists()


def test_a_notification_run_never_sends_a_claim(monkeypatch, capsys, reader):
    monkeypatch.setenv(moves.notification.RUN, "1")
    monkeypatch.setattr(moves, "EmulatorDevice", _Calm)
    assert moves.main(["claim", "TMU Pre-Vet Club", "tmuprevet"]) == 1
    assert "follow-up" in json.loads(capsys.readouterr().out)["error"]
    assert reader.sent == []


def test_ig_milestone_story_is_turned_off(monkeypatch, capsys):
    calls = []
    monkeypatch.setattr(moves, "EmulatorDevice", _Calm)
    monkeypatch.setattr(moves.milestones, "post_story", lambda *a, **k: calls.append(k))
    assert moves.main(["milestone-story", "--followers", "200"]) == 1
    assert json.loads(capsys.readouterr().out) == {"error": "Milestone stories are turned off"}
    assert calls == []


@pytest.fixture
def correction_setup(monkeypatch, reader):
    from datetime import datetime as real_datetime
    from datetime import timezone as utc_zone
    from uuid import uuid4

    reader.thread = [{"from": "them", "text": "the date is wrong", "sender": "tmuprevet"}]
    monkeypatch.setattr(
        moves.school_service,
        "get_school",
        lambda slug: SimpleNamespace(id=7, timezone="America/Toronto", name="TMU", language="en"),
    )
    monkeypatch.setattr(
        moves, "_club_events", lambda handle: [{"id": 5}] if handle == "tmuprevet" else []
    )
    first = SimpleNamespace(
        id=uuid4(),
        dtstart_utc=real_datetime(2026, 12, 1, 23, 0, tzinfo=utc_zone.utc),
        dtend_utc=real_datetime(2026, 12, 2, 1, 0, tzinfo=utc_zone.utc),
        duration=None,
        tz="America/Toronto",
    )
    monkeypatch.setattr(
        moves.event_service, "get_event", lambda event_id: SimpleNamespace(occurrences=[first])
    )
    updates = []
    monkeypatch.setattr(
        moves.event_service,
        "update_event_and_occurrences",
        lambda event_id, patch, occurrences: updates.append((event_id, patch, occurrences)),
    )
    revalidated = []
    monkeypatch.setattr(
        moves.event_feed_revalidation_service,
        "revalidate_schools",
        lambda schools, resources: revalidated.append(schools),
    )
    return SimpleNamespace(first=first, updates=updates, revalidated=revalidated)


def _fix(**values):
    base = {
        "thread": "TMU Pre-Vet Club",
        "event": 5,
        "title": None,
        "location": None,
        "start": None,
        "end": None,
        "cancelled": False,
    }
    return SimpleNamespace(**{**base, **values})


def test_a_correction_moves_the_event_through_the_apps_own_edit(correction_setup):
    result = moves.fix_event(object(), _fix(start="2026-12-03T19:00", location="SLC 201"))
    ((event_id, patch, (moved,)),) = correction_setup.updates
    assert event_id == 5
    assert patch == {"location": "SLC 201", "map_location": None}
    # 7 PM Toronto is midnight UTC, and the event keeps its two hours.
    assert moved.id == correction_setup.first.id
    assert moved.dtstart_utc.isoformat() == "2026-12-04T00:00:00+00:00"
    assert moved.dtend_utc.isoformat() == "2026-12-04T02:00:00+00:00"
    assert result == {"event": 5, "fixed": ["dates", "location", "map_location"]}
    assert correction_setup.revalidated == [["tmu"]]


def test_a_correction_only_touches_the_senders_own_events(correction_setup):
    with pytest.raises(moves.MoveError, match="not one of tmuprevet's events"):
        moves.fix_event(object(), _fix(event=6, title="Something else"))
    assert correction_setup.updates == []


def test_a_correction_needs_something_to_fix(correction_setup):
    with pytest.raises(moves.MoveError, match="Nothing to fix"):
        moves.fix_event(object(), _fix())


WAITING = {
    "id": "b1",
    "permalink": "https://www.instagram.com/p/ABCDEFGHIJK/",
    "published_at": "2026-12-02T14:40:00+00:00",
    "music_attempts": 0,
}


@pytest.fixture
def carousel(monkeypatch):
    """A carousel posted today, waiting for its song and its story; what gets recorded."""
    state = SimpleNamespace(
        waiting=dict(WAITING),
        story=dict(WAITING),
        left=None,
        started=None,
        songs=[],
        stories=[],
        gifs=[],
    )
    monkeypatch.setattr(moves, "_todays_draft", lambda: None)
    monkeypatch.setattr(moves.hand_post, "prepared", lambda school: None)
    monkeypatch.setattr(moves.stories, "hidden_school_story_posts", lambda _batch_id: None)
    monkeypatch.setattr(moves, "_waiting_carousel", lambda: state.waiting)
    monkeypatch.setattr(moves, "_story_carousel", lambda: state.story)
    monkeypatch.delenv("WAT2DO_SITTING_FIRST_PASS", raising=False)
    monkeypatch.setattr(moves, "_left_for_later_carousel", lambda: state.left)
    monkeypatch.setattr(moves, "_story_started_carousel", lambda: state.started)
    monkeypatch.setattr(moves.music, "song_order", lambda school: [f"song {n}" for n in range(12)])
    monkeypatch.setattr(
        moves.music,
        "slide_tags",
        lambda batch_id: [
            moves.music.SlideTag(1, "tmuprevet"),
            moves.music.SlideTag(3, "tmuchess"),
        ],
    )
    monkeypatch.setattr(moves.music, "first_event", lambda batch_id: {"title": "Chess Night"})
    monkeypatch.setattr(moves.music, "recent_gif_searches", lambda: ["cillian murphy sigh"])
    monkeypatch.setattr(moves.music, "remember_gif_search", state.gifs.append)
    monkeypatch.setattr(
        moves.music,
        "record",
        lambda batch_id, status, tries, **kw: state.songs.append((batch_id, status, tries, kw)),
    )
    monkeypatch.setattr(
        moves.stories, "original_posts", lambda batch_id: ["https://www.instagram.com/p/X/"]
    )
    monkeypatch.setattr(
        moves.stories,
        "record",
        lambda batch_id, status, error: state.stories.append((batch_id, status, error)),
    )
    return state


def test_status_gives_the_plan_for_finishing_the_carousel_by_hand(carousel):
    posted = datetime.now(timezone.utc) - timedelta(minutes=7, seconds=20)
    carousel.waiting["published_at"] = posted.isoformat()
    plan = moves.status(None, SimpleNamespace())["carousel_plan"]
    assert plan["permalink"] == WAITING["permalink"]
    # The post's age as the app shows it, so an older post is never taken for this one.
    assert plan["posted_minutes_ago"] == 7
    assert plan["song_due"] and plan["engage_due"] and plan["story_due"]
    # The songs in play order, as many as a sitting tries.
    assert plan["songs"] == [f"song {n}" for n in range(moves._PLANNED_SONGS)]
    assert plan["place"] == "Toronto Metropolitan University"
    # Slides count from 1 on screen; the cover is slide 1, so the first event is slide 2.
    assert plan["slide_tags"] == [
        {"slide": 2, "handle": "tmuprevet"},
        {"slide": 4, "handle": "tmuchess"},
    ]
    # Code picks the GIF searches: the ones not used lately first, in the list's order.
    assert plan["gif"] == {
        "first_event": {"title": "Chess Night"},
        "next_search": "michael scott sigh",
        "then": ["jim halpert stare", "jim halpert sigh"],
    }
    assert plan["story_posts"] == ["https://www.instagram.com/p/X/"]


def test_a_retried_song_gets_no_second_gif_and_a_done_story_is_not_planned(carousel):
    carousel.waiting["music_attempts"] = 1
    carousel.story = None
    plan = moves.status(None, SimpleNamespace())["carousel_plan"]
    assert plan["gif"] is None and not plan["story_due"] and "story_posts" not in plan


def test_a_first_pass_plans_only_the_edit_and_leaves_story_like_gif_and_repost(
    carousel, monkeypatch
):
    # 2026-12-25: first passes that shared the story too left the eighth of eight
    # carousels without its song for 145 minutes.
    monkeypatch.setenv("WAT2DO_SITTING_FIRST_PASS", "1")
    plan = moves.status(None, SimpleNamespace())["carousel_plan"]
    assert plan["song_due"] and not plan["story_due"] and not plan["engage_due"]
    assert plan["songs"] and "gif" not in plan and "story_posts" not in plan


def test_the_later_sitting_gets_the_story_like_gif_and_repost_its_first_pass_left(carousel):
    # The first pass set the song (one try).
    carousel.waiting = None
    carousel.left = dict(WAITING, music_attempts=1)
    plan = moves.status(None, SimpleNamespace())["carousel_plan"]
    assert plan["permalink"] == WAITING["permalink"]
    assert plan["story_due"] and plan["engage_due"] and not plan["song_due"]
    assert plan["story_posts"] == ["https://www.instagram.com/p/X/"]
    assert plan["gif"]["first_event"] == {"title": "Chess Night"}
    assert "songs" not in plan


def test_the_like_gif_and_repost_stay_due_after_the_song_is_recorded(monkeypatch, tmp_path):
    # 2026-12-24, on the test account: the sitting read its plan again after recording the
    # song, saw nothing due but the story, and never liked, commented or reposted.
    monkeypatch.setenv("WAT2DO_SITTING_SCHOOL", "tmu")
    monkeypatch.setenv("WAT2DO_SITTING_DIR", str(tmp_path))
    monkeypatch.delenv("WAT2DO_SITTING_LEFT_FOR_LATER", raising=False)
    monkeypatch.setattr(moves, "_batches", lambda **_: [dict(WAITING, music_attempts=1)])
    monkeypatch.setattr(moves.music, "first_event", lambda batch_id: {"title": "Chess Night"})
    monkeypatch.setattr(moves.music, "recent_gif_searches", list)
    monkeypatch.setattr(moves.music, "remember_gif_search", lambda query: None)
    assert moves._left_for_later_carousel() is None

    def plan(batch):
        left = moves._left_for_later_carousel()
        return moves._plan(batch or left, None, song=False, story=None, left=left, first_pass=False)

    moves._keep_engagement(WAITING["id"], gif_due=True)
    again = plan(None)
    assert again["engage_due"] and again["gif"]["first_event"] == {"title": "Chess Night"}
    moves._record_gif(None, SimpleNamespace(posted=False, none="a memorial", query=None))
    # The repost, which comes last, is still due; a second GIF never is.
    after = plan(None)
    assert after["engage_due"] and after["gif"] is None
    # Nor does a sitting that takes over after this one broke off.
    assert moves.sitting.gif_done(WAITING["id"])


def test_the_plan_remembers_what_it_gave_only_when_it_gave_the_like(
    carousel, monkeypatch, tmp_path
):
    monkeypatch.setenv("WAT2DO_SITTING_DIR", str(tmp_path))
    monkeypatch.setenv("WAT2DO_SITTING_FIRST_PASS", "1")
    moves.status(None, SimpleNamespace())
    assert moves._kept_engagement() is None
    monkeypatch.delenv("WAT2DO_SITTING_FIRST_PASS")
    # A retried song's sitting was given no GIF, and reading the plan again brings none.
    carousel.waiting["music_attempts"] = 1
    for _ in range(2):
        assert moves.status(None, SimpleNamespace())["carousel_plan"]["gif"] is None
    assert moves._kept_engagement() == {"batch_id": WAITING["id"], "gif_due": False}


def test_status_plans_nothing_without_a_posted_carousel(carousel):
    carousel.waiting = carousel.story = None
    assert moves.status(None, SimpleNamespace())["carousel_plan"] is None


def _record(argv):
    return moves.record_move(None, moves.parser().parse_args(["record", *argv]))


def test_record_song_keeps_the_track_for_the_rotation(carousel):
    result = _record(["song", "--track", "Dope by BTS"])
    assert result["status"] == "added"
    assert carousel.songs == [("b1", "added", 1, {"track": "Dope by BTS"})]


def test_record_song_not_found_gives_the_song_up_and_a_failure_retries(carousel):
    _record(["song", "--not-found"])
    _record(["song", "--failed", "the edit screen never saved"])
    assert [(status, tries) for _, status, tries, _ in carousel.songs] == [
        ("failed", 1),
        ("pending", 1),
    ]
    carousel.waiting["music_attempts"] = moves.PUBLISHING.music_attempts - 1
    assert _record(["song", "--failed", "again"])["status"] == "failed"


def test_record_song_needs_a_waiting_carousel_and_an_outcome(carousel):
    with pytest.raises(moves.MoveError, match="--track"):
        _record(["song"])
    carousel.waiting = None
    with pytest.raises(moves.MoveError, match="waiting for its song"):
        _record(["song", "--track", "Dope by BTS"])


def _comments_sheet(*row):
    """The comments sheet with one comment row: its username, time and Author label."""
    nodes = [Node("Comments", "", (400, 850, 680, 900), "title_text_view")]
    x = 200
    for text in row:
        nodes.append(Node(text, "", (x, 950, x + 150, 1000)))
        x += 160
    return SimpleNamespace(screen=lambda: nodes)


def _record_on(device, argv):
    return moves.record_move(device, moves.parser().parse_args(["record", *argv]))


def test_record_gif_posted_needs_our_fresh_comment_on_screen(carousel):
    """2026-12-02: usask's sitting recorded its GIF search after GIPHY found nothing, and
    the record read as a GIF that was never posted."""
    ours = _comments_sheet("wat2do.tmu", "2 seconds ago", "Author")
    result = _record_on(ours, ["gif", "--query", "cillian murphy sigh", "--posted"])
    assert result["posted"] and result["seen"] == "wat2do.tmu 2 seconds ago Author"
    assert carousel.gifs == ["cillian murphy sigh"]
    for screen in (
        _comments_sheet("No comments yet"),
        _comments_sheet("wat2do.tmu", "25 minutes ago", "Author"),
        _comments_sheet("someclub", "2 seconds ago"),
        SimpleNamespace(screen=lambda: [Node("wat2do.tmu", "", (0, 0, 1, 1))]),
    ):
        with pytest.raises(moves.MoveError, match="No comment of ours"):
            _record_on(screen, ["gif", "--query", "bill murray sigh", "--posted"])
    assert carousel.gifs == ["cillian murphy sigh"]


def test_record_gif_none_keeps_the_search_and_why(carousel):
    result = _record(["gif", "--query", "keanu reeves sigh", "--none", "GIPHY had no results"])
    assert result == {
        "recorded": "gif",
        "query": "keanu reeves sigh",
        "posted": False,
        "why": "GIPHY had no results",
    }
    assert carousel.gifs == ["keanu reeves sigh"]


def test_record_gif_none_needs_no_search_when_the_gif_was_skipped(carousel):
    """2026-12-18: tmu's sitting skipped the GIF for a religious first event, ran no
    search, and the record refused its skip for want of --query."""
    result = _record(["gif", "--none", "religious first event, skipped"])
    assert result == {
        "recorded": "gif",
        "query": None,
        "posted": False,
        "why": "religious first event, skipped",
    }
    assert carousel.gifs == []


def test_record_gif_says_posted_or_none(carousel):
    for argv in (["--query", "x sigh"], ["--query", "x sigh", "--posted", "--none", "y"], []):
        with pytest.raises(moves.MoveError, match="--posted"):
            _record(["gif", *argv])
    with pytest.raises(moves.MoveError, match="--query"):
        _record_on(_comments_sheet("wat2do.tmu", "2 seconds ago", "Author"), ["gif", "--posted"])
    assert carousel.gifs == []


def test_story_shares_are_recorded_as_started_before_the_first_share(carousel):
    with pytest.raises(moves.MoveError, match="--started"):
        _record(["stories", "--shared", "2", "--of", "3"])
    assert _record(["stories", "--started"])["batch_id"] == "b1"
    carousel.started = dict(WAITING)
    _record(["stories", "--shared", "2", "--of", "3", "--failed", "X: no Share button"])
    assert carousel.stories == [
        ("b1", "failed", "Stopped while sharing"),
        ("b1", "posted", "2 of 3 posts shared. Not shared: X: no Share button"),
    ]


def test_all_stories_shared_records_no_error_and_none_shared_fails(carousel):
    carousel.started = dict(WAITING)
    _record(["stories", "--shared", "3", "--of", "3"])
    _record(["stories", "--shared", "0", "--of", "3", "--failed", "offline"])
    assert [(status, error) for _, status, error in carousel.stories] == [
        ("posted", None),
        ("failed", "0 of 3 posts shared. Not shared: offline"),
    ]


def test_a_carousel_with_no_post_to_share_records_its_story_done(carousel):
    """brocku 2026-12-23: its one event came from a school directory, so the plan listed
    no story posts; 0 of 0 is done, not a failed story."""
    carousel.started = dict(WAITING)
    _record(["stories", "--shared", "0", "--of", "0"])
    _record(["stories", "--shared", "0", "--of", "0", "--failed", "offline"])
    assert [(status, error) for _, status, error in carousel.stories] == [
        ("posted", None),
        ("failed", "0 of 0 posts shared. Not shared: offline"),
    ]


def test_nothing_to_share_is_recorded_without_starting(carousel, monkeypatch):
    """brocku 2026-12-23: with no post to share there is no first share to mark, yet the
    record was refused for want of --started. A carousel with a post still needs it."""
    with pytest.raises(moves.MoveError, match="--started"):
        _record(["stories", "--shared", "0", "--of", "0"])
    assert carousel.stories == []
    monkeypatch.setattr(moves.stories, "original_posts", lambda batch_id: [])
    _record(["stories", "--shared", "0", "--of", "0"])
    assert carousel.stories == [("b1", "posted", None)]
    carousel.story = None
    with pytest.raises(moves.MoveError, match="--started"):
        _record(["stories", "--shared", "0", "--of", "0"])


def test_sticker_puts_the_schools_featured_sticker_in_the_gallery(monkeypatch):
    put = []
    device = SimpleNamespace(put_photo=lambda user, path: put.append((user, path.name)) or "x.png")
    monkeypatch.setattr(moves, "user", lambda: 3)
    assert moves.sticker(device, SimpleNamespace()) == {"gallery_photo": "x.png"}
    assert put == [(3, "featured_sticker_en.png")]


def test_record_post_records_the_post_made_by_hand(monkeypatch):
    recorded = []
    monkeypatch.setattr(
        moves.hand_post,
        "record",
        lambda school, permalink: (
            recorded.append((school, permalink)) or {"status": "published", "batch_id": "b1"}
        ),
    )
    posted = _record(["post", "--permalink", "https://www.instagram.com/p/NEW/"])
    assert posted == {"status": "published", "batch_id": "b1"}
    # Noted at once: a worker that stops now still finds the like, GIF and story due.
    assert list(moves.sitting._state().values()) == [{"left_for_later": {"tmu": "b1"}}]
    assert recorded == [("tmu", "https://www.instagram.com/p/NEW/")]


def _post_through_api(monkeypatch, on):
    update = {"post_through_api": on}
    monkeypatch.setattr(moves, "PUBLISHING", moves.PUBLISHING.model_copy(update=update))


def test_a_sitting_posts_through_the_api_only_while_the_control_box_says_so(carousel, monkeypatch):
    # Tony, 2027-01-01: "Are we posting to Instagram using the API or using the emulator? I
    # prefer we use the emulator."
    ran = []
    monkeypatch.setattr(moves.hand_post, "run_instagram", lambda *args: ran.append(args) or {})
    _post_through_api(monkeypatch, False)
    assert moves.status(None, SimpleNamespace())["post_through"] == "app"
    with pytest.raises(moves.MoveError, match="ig prepare"):
        moves.post(None, SimpleNamespace())
    assert ran == []
    _post_through_api(monkeypatch, True)
    assert moves.status(None, SimpleNamespace())["post_through"] == "api"
    moves.post(None, SimpleNamespace())
    assert ran == [("tmu", "publish-draft", "tmu")]


def test_the_api_post_refuses_while_a_draft_is_prepared_for_posting_by_hand(monkeypatch):
    _post_through_api(monkeypatch, True)
    monkeypatch.setattr(moves.hand_post, "prepared", lambda school: {"batch_id": "b1"})
    with pytest.raises(moves.MoveError, match="ig release"):
        moves.post(None, SimpleNamespace())


def test_prepare_adds_the_songs_place_and_tags_to_set_in_the_composer(carousel, monkeypatch):
    monkeypatch.setattr(
        moves.hand_post,
        "prepare",
        lambda device, user, school, folder: {"status": "prepared", "batch_id": "b2"},
    )
    monkeypatch.setattr(moves, "user", lambda: 3)
    prepared = moves.prepare(None, SimpleNamespace())
    assert prepared["batch_id"] == "b2" and prepared["place"] == "Toronto Metropolitan University"
    assert prepared["slide_tags"][0] == {"slide": 2, "handle": "tmuprevet"}
    assert len(prepared["songs"]) == moves._PLANNED_SONGS


def test_a_draft_that_was_not_prepared_gets_no_plan(monkeypatch):
    monkeypatch.setattr(
        moves.hand_post, "prepare", lambda device, user, school, folder: {"status": "none"}
    )
    monkeypatch.setattr(moves, "user", lambda: 3)
    assert moves.prepare(None, SimpleNamespace()) == {"status": "none"}


# --- ig claim-url: the link an unclaimed club gets when it asks for a share -------------


@pytest.fixture
def claim_page(monkeypatch):
    """The public claim page's API, answering for every token what ``shown`` holds."""
    page = SimpleNamespace(
        shown={"club_id": 41, "club_name": "TMU Pre-Vet Club", "school": "tmu"},
        status=200,
        asked=[],
    )

    def get(url, timeout):
        page.asked.append(url)
        return SimpleNamespace(status_code=page.status, json=lambda: page.shown)

    monkeypatch.setattr(moves.httpx, "get", get)
    return page


def _claim_url(username):
    return moves.claim_url(object(), SimpleNamespace(username=username))


def test_claim_url_gives_the_matching_clubs_own_link(database, claim_page):
    assert _claim_url("@TMUPreVet") == {
        "club": "TMU Pre-Vet Club",
        "handle": "tmuprevet",
        "status": "unclaimed",
        "url": f"https://tmu.wat2do.io/claim/{TOKEN}",
    }
    assert claim_page.asked == [f"https://tmu.wat2do.io/api/clubs/claim-links/{TOKEN}"]
    assert database.inserted == []


def test_claim_url_makes_a_lead_only_for_the_matching_club(database, claim_page):
    database.tables["outreach_leads"][:] = []
    assert _claim_url("tmuprevet")["url"] == "https://tmu.wat2do.io/claim/new-token"
    assert database.inserted == [
        {"club_id": 41, "notes": "Claim link for a DM share request.", "claim_token": "new-token"}
    ]


@pytest.mark.parametrize(
    "username",
    [
        # Only the exact account: a longer or shorter handle is another club.
        "tmuprevetclub",
        "prevet",
        "",
    ],
)
def test_claim_url_refuses_an_account_no_club_has(database, claim_page, username):
    database.tables["clubs"].append(
        {"id": 42, "school_id": 7, "club_name": "Pre-Vet Club", "ig": "prevetclub"}
    )
    with pytest.raises(moves.ClaimUrlRefused) as refused:
        _claim_url(username)
    assert refused.value.status == "no_club"
    assert claim_page.asked == [] and database.inserted == []


def test_claim_url_refuses_two_clubs_with_the_same_account(database, claim_page):
    database.tables["clubs"].append(
        {"id": 42, "school_id": 7, "club_name": "Pre-Vet Society", "ig": "tmuprevet"}
    )
    with pytest.raises(moves.ClaimUrlRefused) as refused:
        _claim_url("tmuprevet")
    assert refused.value.status == "unverified"


@pytest.mark.parametrize("claimed_by", ["owner", "member"])
def test_claim_url_refuses_a_claimed_club(database, claim_page, claimed_by):
    if claimed_by == "owner":
        database.tables["clubs"][0]["created_by"] = "user-1"
    else:
        database.tables["club_members"].append({"club_id": 41})
    with pytest.raises(moves.ClaimUrlRefused) as refused:
        _claim_url("tmuprevet")
    assert refused.value.status == "claimed"
    assert claim_page.asked == []


def test_claim_url_refuses_a_left_out_club(database, claim_page):
    database.tables["instagram_excluded_clubs"].append({"ig_handle": "tmuprevet"})
    with pytest.raises(moves.ClaimUrlRefused) as refused:
        _claim_url("tmuprevet")
    assert refused.value.status == "left_out"


def test_claim_url_refuses_a_club_that_said_no_to_outreach(database, claim_page):
    database.tables["outreach_leads"][1]["status"] = "not_interested"
    with pytest.raises(moves.ClaimUrlRefused) as refused:
        _claim_url("tmuprevet")
    assert refused.value.status == "left_out"


@pytest.mark.parametrize(
    "shown, status",
    [
        # The token hands over another club, or the same name at another school.
        ({"club_id": 99, "club_name": "Chess Club", "school": "tmu"}, 200),
        ({"club_id": 41, "club_name": "TMU Pre-Vet Club", "school": "uwaterloo"}, 200),
        # Claimed meanwhile, or the page is down.
        ({"detail": "This claim link is invalid"}, 404),
        (None, 503),
    ],
)
def test_claim_url_refuses_a_link_the_claim_page_does_not_confirm(
    database, claim_page, shown, status
):
    claim_page.shown, claim_page.status = shown, status
    with pytest.raises(moves.ClaimUrlRefused) as refused:
        _claim_url("tmuprevet")
    assert refused.value.status == "unverified"


def test_claim_url_prints_why_it_gave_no_link(database, claim_page, monkeypatch, capsys):
    database.tables["clubs"][0]["created_by"] = "user-1"
    monkeypatch.setattr(moves, "EmulatorDevice", lambda: object())
    assert moves.main(["claim-url", "tmuprevet"]) == 1
    printed = json.loads(capsys.readouterr().out)
    assert printed["status"] == "claimed"
    logged = (moves.LOG_DIR / f"{moves._today()}.jsonl").read_text()
    assert "claim/" not in logged


@pytest.mark.parametrize(
    "text, ok",
    [
        (f"Hey! Claim your club here:\nhttps://tmu.wat2do.io/claim/{TOKEN}", True),
        # A typo, a dropped character, the link not on its own line, or a second link.
        (f"Hey! Claim your club here:\nhttps://tmu.wat2do.io/claim/{TOKEN[:-1]}", False),
        (f"Hey! Claim your club here: https://tmu.wat2do.io/claim/{TOKEN}", False),
        (f"See wat2do.io\nhttps://tmu.wat2do.io/claim/{TOKEN}", False),
        (f"https://tmu.wat2do.io/claim/{TOKEN}", False),
    ],
)
def test_composer_checks_the_claim_link_is_the_last_line(text, ok):
    field = Node(
        text=text, description="", resource_id="row_thread_composer_edittext", bounds=(0, 0, 1, 1)
    )
    header = Node(
        text="TMU Pre-Vet Club", description="", resource_id="header_title", bounds=(0, 0, 1, 1)
    )
    device = SimpleNamespace(
        screen=lambda: [header, field],
        find=lambda pattern, nodes: next(n for n in nodes if n.labelled(pattern)),
    )
    shown = moves.composer(device, SimpleNamespace(url=f"https://tmu.wat2do.io/claim/{TOKEN}"))
    assert shown["url_ok"] is ok
    assert shown["thread_header"] == "TMU Pre-Vet Club"


def test_account_status_stores_todays_read_and_keeps_its_screen(monkeypatch, tmp_path):
    from services.instagram_emulator.account_status import AccountStatus, Item

    seen = AccountStatus(
        "Your profile meets all our guidelines",
        "You don't have removed content or messages",
        (Item("Features", "ok"), Item("Content and message removals", "warning")),
        b"png",
    )
    monkeypatch.setattr(moves, "read_account_status", lambda device, user, account: seen)
    monkeypatch.setattr(moves, "user", lambda: 3)
    monkeypatch.setattr(moves, "ACCOUNT_STATUS_DIR", tmp_path / "status")
    written = []

    class _Upsert:
        def upsert(self, row, on_conflict):
            written.append((row, on_conflict))
            return self

        def execute(self):
            return SimpleNamespace(data=[])

    monkeypatch.setattr(moves, "get_sb", lambda: SimpleNamespace(table=lambda name: _Upsert()))

    answer = moves.account_status(object(), _args())

    (row, conflict) = written[0]
    assert conflict == "school_id,checked_on"
    assert row["school_id"] == 7 and row["account"] == "wat2do.tmu"
    assert row["status"] == answer["status"] == "restricted"
    assert row["items"] == [
        {"name": "Features", "state": "ok"},
        {"name": "Content and message removals", "state": "warning"},
    ]
    assert (tmp_path / "status" / row["checked_on"] / "tmu.png").read_bytes() == b"png"


# --- Instagram's action limit -------------------------------------------------------

TRY_AGAIN_LATER = [
    Node("Try Again Later", "", (100, 940, 980, 1000), "igds_alert_dialog_headline"),
    Node(
        "We restrict certain activity to protect our community. Let us know if you think we "
        "made a mistake.",
        "",
        (100, 1040, 980, 1150),
        "igds_alert_dialog_subtext",
    ),
    Node("OK", "", (100, 1200, 980, 1300), "igds_alert_dialog_primary_button"),
]


class _Limited(_Screen):
    """The edit screen's Done answered with Instagram's "Try Again Later" dialog, which Back
    closes."""

    def __init__(self):
        super().__init__(list(TRY_AGAIN_LATER))
        self.backs = 0

    def screenshot(self):
        return b"png"

    def back(self):
        self.backs += 1
        self.nodes = [OK]

    def challenge(self):
        return moves.challenge_on(self.nodes)


def test_a_shot_of_try_again_later_rests_the_account_and_stops_every_tap(tmp_path, capsys):
    """2026-12-05: five accounts saw "Try Again Later" on saving a post edit, and nothing
    rested them, so each hit it five times."""
    answer = moves.shot(_Limited(), SimpleNamespace())
    assert answer["stop"].startswith("STOP: Instagram showed 'Try Again Later'")
    # Said on stderr too: the agent greps a shot's stdout for the elements.
    assert "STOP" in capsys.readouterr().err
    assert answer["elements"][0]["text"] == "Try Again Later"
    assert moves.notification.paused_until("tmu") is not None
    assert moves.notification.resting()["tmu"]["shown"] == "Try Again Later"
    # The run's adb refuses every tap from here on.
    assert (tmp_path / moves.RESTING_MARKER).read_text() == "Try Again Later"


def test_back_looks_for_the_limit_before_it_closes_the_dialog(monkeypatch):
    """The sitting prompt says `ig back` records a challenge, but its look came after Back
    had closed the dialog, so it never did."""
    device = _Limited()
    monkeypatch.setattr(moves, "EmulatorDevice", lambda: device)
    assert moves.main(["back"]) == 0
    assert device.backs == 1
    assert moves.notification.paused_until("tmu") is not None


def test_a_calm_screen_rests_nothing(tmp_path):
    device = _Limited()
    device.nodes = [OK]
    answer = moves.shot(device, SimpleNamespace())
    assert "stop" not in answer
    assert moves.notification.paused_until("tmu") is None
    assert not (tmp_path / moves.RESTING_MARKER).exists()


def test_a_resting_account_keeps_its_song_for_one_try_after_the_rest(carousel):
    carousel.waiting["music_attempts"] = 1
    moves.notification.pause("tmu", "Try Again Later")
    result = _record(["song", "--failed", "Try Again Later on saving the edit"])
    assert result == {
        "recorded": "song",
        "status": "pending",
        "tries": moves.PUBLISHING.music_attempts - 1,
        "rests": True,
    }
    (song,) = carousel.songs
    assert song[:3] == ("b1", "pending", moves.PUBLISHING.music_attempts - 1)
    assert song[3]["error"].startswith("Rested: Try Again Later")


def test_a_resting_account_posts_and_shares_nothing(monkeypatch, capsys):
    moves.notification.pause("tmu", "Try Again Later")
    monkeypatch.setattr(moves, "EmulatorDevice", _Calm)
    for move in ("post", "finish", "stories", "prepare", "caption"):
        assert moves.main([move]) == 1
        assert "Refused" in json.loads(capsys.readouterr().out)["error"]


@pytest.mark.parametrize(
    ("automatically", "slug", "status", "shown"),
    [
        (False, "tmu", "ready_for_review", False),
        (False, "tmu", "published", True),
        (False, "testu", "ready_for_review", True),
        (True, "tmu", "ready_for_review", True),
    ],
)
def test_a_sitting_never_sees_a_draft_that_waits_for_a_person(
    monkeypatch, automatically, slug, status, shown
):
    monkeypatch.setenv("WAT2DO_SITTING_SCHOOL", slug)
    monkeypatch.setattr(
        moves,
        "PUBLISHING",
        moves.PUBLISHING.model_copy(update={"post_drafts_automatically": automatically}),
    )
    monkeypatch.setattr(moves, "_batches", lambda **_filters: [{"id": "b1", "status": status}])
    monkeypatch.setattr(moves, "_slides", lambda _batch_id: 3)
    assert (moves._todays_draft() is not None) is shown
