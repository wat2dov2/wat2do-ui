import os
import subprocess
import time
from pathlib import Path

SHIM = Path(__file__).resolve().parents[3] / "services" / "instagram_sessions" / "adb"


def _timed(tmp_path: Path, *args: str) -> tuple[float, str]:
    fake = tmp_path / "fake-adb"
    fake.write_text('#!/bin/sh\necho "$@"\n')
    fake.chmod(0o755)
    env = {**os.environ, "WAT2DO_ADB": str(fake), "WAT2DO_ADB_SERIAL": "emulator-5554"}
    started = time.monotonic()
    out = subprocess.run([str(SHIM), *args], env=env, capture_output=True, text=True, check=True)
    return time.monotonic() - started, out.stdout.strip()


def test_taps_and_swipes_wait_a_human_pause_first(tmp_path):
    waits = [_timed(tmp_path, "shell", "input", "tap", "1", "2")[0] for _ in range(3)]
    assert all(0.75 <= wait <= 3.2 for wait in waits)
    assert len({round(wait, 2) for wait in waits}) > 1  # random, not one fixed rhythm


def test_typed_text_waits_a_shorter_pause(tmp_path):
    wait, said = _timed(tmp_path, "shell", "input", "text", "hi")
    assert 0.2 <= wait <= 1.5
    assert said == "-s emulator-5554 shell input text hi"


def test_reads_never_wait(tmp_path):
    wait, _ = _timed(tmp_path, "exec-out", "screencap", "-p")
    assert wait < 0.5


def test_an_input_sent_while_another_runs_is_refused(tmp_path):
    """2026-12-02: two tool calls sent at once tapped from screens the other changed."""
    fake = tmp_path / "slow-adb"
    fake.write_text('#!/bin/sh\nsleep 1\necho "$@"\n')
    fake.chmod(0o755)
    env = {
        **os.environ,
        "WAT2DO_ADB": str(fake),
        "WAT2DO_ADB_SERIAL": "emulator-5554",
        "WAT2DO_SITTING_DIR": str(tmp_path),
    }
    first = subprocess.Popen(
        [str(SHIM), "shell", "input", "tap", "1", "2"], env=env, stdout=subprocess.PIPE, text=True
    )
    time.sleep(0.3)
    second = subprocess.run(
        [str(SHIM), "shell", "input", "tap", "3", "4"], env=env, capture_output=True, text=True
    )
    assert second.returncode == 1 and "Refused" in second.stderr
    # Reads never wait for the lock.
    read = subprocess.run(
        [str(SHIM), "exec-out", "screencap", "-p"], env=env, capture_output=True, text=True
    )
    assert read.returncode == 0
    assert first.wait(timeout=10) == 0
    assert first.stdout and "shell input tap " in first.stdout.read()
    # Once the first is done, the next input goes through and the lock is gone.
    third = subprocess.run(
        [str(SHIM), "shell", "input", "tap", "5", "6"], env=env, capture_output=True, text=True
    )
    assert third.returncode == 0 and not (tmp_path / ".adb-input").exists()


def test_a_tap_lands_a_few_pixels_from_the_point_given(tmp_path):
    """2026-12-02: both challenged sittings tapped Like and Repost at the very same pixels."""
    points = set()
    for _ in range(4):
        _, said = _timed(tmp_path, "shell", "input", "tap", "540", "2026")
        words = said.split()
        assert words[:5] == ["-s", "emulator-5554", "shell", "input", "tap"]
        x, y = int(words[5]), int(words[6])
        assert abs(x - 540) <= 8 and abs(y - 2026) <= 8
        points.add((x, y))
    # Never off the 1080 x 2400 screen.
    _, said = _timed(tmp_path, "shell", "input", "tap", "0", "2399")
    x, y = (int(v) for v in said.split()[5:7])
    assert 0 <= x <= 8 and 2391 <= y <= 2399
    assert len(points) > 1
    # Anything but a plain tap at two numbers goes through as given.
    _, said = _timed(tmp_path, "shell", "input", "swipe", "540", "1700", "540", "900", "300")
    assert said.endswith("input swipe 540 1700 540 900 300")
    _, said = _timed(tmp_path, "shell", "input tap 63 2026; sleep 0.12; input tap 63 2026")
    assert said.endswith("input tap 63 2026; sleep 0.12; input tap 63 2026")
