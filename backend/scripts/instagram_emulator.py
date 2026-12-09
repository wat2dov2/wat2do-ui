#!/usr/bin/env python3
"""Keep the Instagram app's Android emulator running on the Mac.

``run`` stays running: it boots the virtual device whenever adb cannot see it, and
stops it when Android has answered no shell command for
``unresponsive_restart_seconds``, which happens after long uptimes: Android hangs
while adb still lists the device, so nothing else would ever restart it (on
2026-11-18 it hung from 06:30 to 19:50 and no notification or carousel got through).
It also restarts it, holding the emulator's lock so no job is cut off mid-step, once
qemu has used at least ``spin_excess_cpu_percent`` more of the Mac's CPU than Android
used of its own, with Android at most ``spin_guest_cpu_percent``, for
``spin_restart_seconds`` straight: with ``-gpu host`` qemu's render threads can get
stuck spinning in ``EglContext::~EglContext`` (on 2026-11-25 qemu ran at 480-630% for
about 9 hours while Android sat mostly idle). A healthy qemu uses about what Android
does, so the gap catches even one stuck thread (2026-11-29: 158% against Android's
23% for 14 hours, which a fixed 300% never caught).
It also restarts it, under the lock too, once qemu's memory footprint reaches
``memory_restart_gigabytes``: qemu leaks with ``-gpu host``, and from 2026-12-08 17:09 to
00:53 it grew from 10 to 39 GB on the 16 GB Mac, filling swap until every job
on it slowed down.
It also restarts it, under the lock too, once Android has reached no Instagram server
for ``offline_restart_seconds``: on 2026-11-27 its network interfaces stayed down for
hours (through four restarts) while it answered every shell command, and every story
posted then stayed on the phone. Mobile data and Wi-Fi are turned back on as soon as the
network is found down, before the restart.
Every restart under the lock keeps holding it until the new Android reaches Instagram,
and restarts it again, at most ``boot_network_restarts`` times, when it has not
``boot_network_wait_seconds`` after its boot: on 2026-12-09 two restarts came back with
no network interface and the next jobs failed for 15 minutes.
Any other emulator that answers is left alone, even one someone started by hand.
``install-schedule`` installs it as a macOS LaunchAgent that keeps no logs.
``may-log-in --account <account>`` says whether a school account may be logged in on the
emulator again (``services/instagram_emulator/logins.py``); every add-account login,
by a person or an agent, asks it first, since a login into an account still behind
Instagram's checkpoint cuts off every account on its Android user.
"""

from __future__ import annotations

import argparse
import ctypes
import os
import signal
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

BACKEND_DIRECTORY = Path(__file__).resolve().parents[1]
if str(BACKEND_DIRECTORY) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIRECTORY))

from core.launch_agents import install_launch_agent  # noqa: E402
from services.instagram_emulator import logins  # noqa: E402
from services.instagram_emulator.device import (  # noqa: E402
    CONTROL,
    EmulatorDevice,
    EmulatorError,
    emulator_command,
    exclusive,
    log_restart,
)

LAUNCH_AGENT_LABEL = "io.wat2do.instagram-emulator"
_BOOT_POLL_SECONDS = 5
_NETWORK_POLL_SECONDS = 5


def launch_agent_payload() -> dict[str, Any]:
    return {
        "Label": LAUNCH_AGENT_LABEL,
        "ProgramArguments": [sys.executable, str(Path(__file__).resolve()), "run"],
        "WorkingDirectory": str(BACKEND_DIRECTORY),
        "KeepAlive": True,
        # Standard, not Background: launchd runs a Background agent and its children (qemu, adb) at the lowest
        # CPU priority, beside Spotlight's indexers, and on 2026-11-23 a busy Mac starved Android until it rebooted.
        "ProcessType": "Standard",
        "StandardOutPath": "/dev/null",
        "StandardErrorPath": "/dev/null",
    }


def run() -> None:
    device = EmulatorDevice()
    spin = SpinWatch()
    offline = OfflineWatch()
    emulator: subprocess.Popen[bytes] | None = None
    answered_at = time.monotonic()
    while True:
        if emulator is not None and emulator.poll() is not None:
            emulator = None
        if device.answers():
            answered_at = time.monotonic()
            process = emulator_process()
            reason = offline.check(device) or spin.check(device, process) or memory_reason(process)
            if reason:
                # Waits until no job holds the emulator, so none is cut off mid-step, and
                # holds it until the new one has booted with its network up: on 2026-12-02
                # the lock was let go before the boot, and 13 queued notification runs each
                # took it and failed on "device not found" within 80 s.
                with exclusive():
                    emulator = restart(device, emulator, reason)
                answered_at = time.monotonic()
        elif emulator is None and not device.is_online():
            # The emulator runs as this process's child until it exits.
            emulator = subprocess.Popen(
                emulator_command(), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
            )
            answered_at = time.monotonic()
        elif time.monotonic() - answered_at >= CONTROL.unresponsive_restart_seconds:
            minutes = round((time.monotonic() - answered_at) / 60)
            log_restart(f"Android answered no adb shell command for {minutes} min")
            stop(device, emulator)
            emulator = None
            answered_at = time.monotonic()
        time.sleep(CONTROL.keep_alive_check_seconds)


def restart(
    device: EmulatorDevice, emulator: subprocess.Popen[bytes] | None, reason: str
) -> subprocess.Popen[bytes]:
    """Stop the emulator, boot a fresh one and wait until Android reaches Instagram, for
    a caller that holds the emulator's lock, so the job that takes it next finds the
    network up.

    A boot can come back with no network at all: on 2026-12-09 both restarts for qemu's
    memory leak came back with no eth0 or wlan0 ("Network is unreachable"), and every
    Instagram step failed for about 15 minutes until the offline restart, which came
    back fine. So a boot whose network is not up ``boot_network_wait_seconds`` after it
    is ready is restarted again, at most ``boot_network_restarts`` times; after that the
    lock is let go and ``OfflineWatch`` restarts it as for any other outage. A boot that
    never gets ready is left to the next checks, as before.
    """
    for _ in range(CONTROL.boot_network_restarts + 1):
        log_restart(reason)
        stop(device, emulator)
        emulator, ready = boot(device)
        if not ready or network_after_boot(device):
            return emulator
        reason = (
            "Android came back with no network after a restart "
            f"(none {CONTROL.boot_network_wait_seconds} s after it booted)"
        )
    return emulator


def boot(device: EmulatorDevice) -> tuple[subprocess.Popen[bytes], bool]:
    """Start a fresh emulator and wait, at most ``restart_timeout_seconds``, until
    Android's first user runs unlocked; say whether it got there."""
    emulator = subprocess.Popen(
        emulator_command(), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
    )
    deadline = time.monotonic() + CONTROL.restart_timeout_seconds
    while time.monotonic() < deadline and emulator.poll() is None:
        if device.booted() and device.system_ready():
            return emulator, True
        time.sleep(_BOOT_POLL_SECONDS)
    return emulator, False


def network_after_boot(device: EmulatorDevice) -> bool:
    """Whether Android reaches Instagram within ``boot_network_wait_seconds`` of a boot,
    with mobile data and Wi-Fi turned on once halfway through."""
    started = time.monotonic()
    radios_on = False
    while not device.has_network():
        waited = time.monotonic() - started
        if waited >= CONTROL.boot_network_wait_seconds:
            return False
        if not radios_on and waited >= CONTROL.boot_network_wait_seconds / 2:
            _radios_on(device)
            radios_on = True
        time.sleep(_NETWORK_POLL_SECONDS)
    return True


def stop(device: EmulatorDevice, emulator: subprocess.Popen[bytes] | None) -> None:
    """Stop the emulator through its console, and kill its qemu process if it has not
    exited ``stop_wait_seconds`` later. The next check boots a fresh one.

    The console's kill is not enough on its own: Android may be too hung to take it, and
    on 2026-11-25 it answered OK while qemu, stuck in its render threads, kept running.
    The process is found by its virtual device, so one started by hand is stopped too.
    """
    process = None if emulator is not None else emulator_process()
    try:
        device.adb("emu", "kill")
    except EmulatorError:
        pass
    if emulator is not None:
        try:
            emulator.wait(timeout=CONTROL.stop_wait_seconds)
        except subprocess.TimeoutExpired:
            emulator.kill()
            emulator.wait()
        return
    if process is None:
        return
    deadline = time.monotonic() + CONTROL.stop_wait_seconds
    while time.monotonic() < deadline:
        if not _running(process.pid):
            return
        time.sleep(1)
    try:
        os.kill(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass


def _running(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


@dataclass(frozen=True)
class EmulatorProcess:
    pid: int
    cpu_seconds: float


def emulator_process() -> EmulatorProcess | None:
    """The qemu process running the configured virtual device, whoever started it, and
    the CPU time all its threads have used. The ``emulator`` launcher execs into qemu,
    so the keep-alive's own child is this process."""
    try:
        listing = subprocess.run(
            ["ps", "-axww", "-o", "pid=,time=,command="],
            capture_output=True,
            text=True,
            timeout=CONTROL.adb_timeout_seconds,
            check=False,
        ).stdout
    except (OSError, subprocess.TimeoutExpired):
        return None
    for line in listing.splitlines():
        fields = line.split(maxsplit=2)
        if len(fields) == 3 and _runs_device(fields[2].split()):
            try:
                return EmulatorProcess(int(fields[0]), _cpu_seconds(fields[1]))
            except ValueError:
                return None
    return None


def _runs_device(arguments: list[str]) -> bool:
    return (
        Path(arguments[0]).name.startswith("qemu-system-")
        and _option(arguments, "-avd") == CONTROL.avd_name
        and _option(arguments, "-port") == CONTROL.serial.removeprefix("emulator-")
    )


def _option(arguments: list[str], name: str) -> str | None:
    if name not in arguments[:-1]:
        return None
    return arguments[arguments.index(name) + 1]


def _cpu_seconds(cpu_time: str) -> float:
    """Seconds from ps's CPU time: "397:33.44" (minutes:seconds) on macOS,
    "[days-]hours:minutes:seconds" elsewhere."""
    days, _, clock = cpu_time.rpartition("-")
    seconds = 0.0
    for part in clock.split(":"):
        seconds = seconds * 60 + float(part)
    return seconds + int(days or 0) * 86_400


@dataclass(frozen=True)
class AndroidCpu:
    """Android's own CPU counters, in clock ticks summed over its cores."""

    busy: int
    total: int
    cores: int


def android_cpu(device: EmulatorDevice) -> AndroidCpu | None:
    try:
        lines = device.adb("shell", "cat", "/proc/stat").splitlines()
    except EmulatorError:
        return None
    cores = sum(1 for line in lines if line.startswith("cpu") and line[3:4].isdigit())
    summary = next((line for line in lines if line.startswith("cpu ")), None)
    if summary is None or not cores:
        return None
    # user nice system idle iowait irq softirq steal; guest time is inside user and nice.
    try:
        ticks = [int(value) for value in summary.split()[1:9]]
    except ValueError:
        return None
    if len(ticks) < 5:
        return None
    return AndroidCpu(busy=sum(ticks) - ticks[3] - ticks[4], total=sum(ticks), cores=cores)


@dataclass(frozen=True)
class _Sample:
    at: float
    process: EmulatorProcess
    android: AndroidCpu


class SpinWatch:
    """Notices qemu burning the Mac's CPU on work Android is not doing.

    Each check samples qemu's CPU time and Android's own counters; a stretch where every
    interval between checks had qemu at ``spin_excess_cpu_percent`` or more above Android
    and Android at ``spin_guest_cpu_percent`` or less is a spin, and once it has lasted
    ``spin_restart_seconds`` the check says why the emulator needs a restart. A busy
    Android (booting, playing video) explains a busy qemu, so it never counts.
    """

    def __init__(self) -> None:
        self._last: _Sample | None = None
        self._start: _Sample | None = None

    def check(self, device: EmulatorDevice, process: EmulatorProcess | None) -> str | None:
        """Why the emulator should restart now, or None while it is not spinning."""
        android = android_cpu(device) if process is not None else None
        sample = (
            None
            if process is None or android is None
            else _Sample(time.monotonic(), process, android)
        )
        last, self._last = self._last, sample
        if sample is None or last is None or not _spinning(last, sample):
            self._start = None
            return None
        self._start = self._start or last
        if sample.at - self._start.at < CONTROL.spin_restart_seconds:
            return None
        start, self._start, self._last = self._start, None, None
        qemu, android_percent = _percents(start, sample)
        return (
            f"qemu used {qemu:.0f}% CPU while Android used {android_percent:.0f}% for "
            f"{round((sample.at - start.at) / 60)} min (render threads spinning)"
        )


def memory_reason(process: EmulatorProcess | None) -> str | None:
    """Why the emulator should restart now, or None while qemu's memory footprint is
    under ``memory_restart_gigabytes``."""
    footprint = None if process is None else memory_footprint(process.pid)
    if footprint is None or footprint < CONTROL.memory_restart_gigabytes * 2**30:
        return None
    return f"qemu's memory footprint reached {footprint / 2**30:.1f} GB (memory leak)"


class _RusageInfo(ctypes.Structure):
    """The start of macOS's ``rusage_info_v0`` (``<sys/resource.h>``)."""

    _fields_ = [
        ("uuid", ctypes.c_uint8 * 16),
        ("user_time", ctypes.c_uint64),
        ("system_time", ctypes.c_uint64),
        ("pkg_idle_wkups", ctypes.c_uint64),
        ("interrupt_wkups", ctypes.c_uint64),
        ("pageins", ctypes.c_uint64),
        ("wired_size", ctypes.c_uint64),
        ("resident_size", ctypes.c_uint64),
        ("phys_footprint", ctypes.c_uint64),
        ("proc_start_abstime", ctypes.c_uint64),
        ("proc_exit_abstime", ctypes.c_uint64),
    ]


def memory_footprint(pid: int) -> int | None:
    """A process's physical footprint in bytes, as Activity Monitor's Memory column and
    ``top``'s MEM show it: resident plus compressed memory, which ``ps``'s RSS leaves
    out (qemu at a 14 GB footprint had an RSS of 0.4 GB). None off macOS or when the
    process is gone."""
    try:
        libproc = ctypes.CDLL("/usr/lib/libproc.dylib")
    except OSError:
        return None
    info = _RusageInfo()
    if libproc.proc_pid_rusage(pid, 0, ctypes.byref(info)) != 0:
        return None
    return int(info.phys_footprint)


class OfflineWatch:
    """Times how long Android has reached no Instagram server; once that is
    ``offline_restart_seconds``, the check says why the emulator needs a restart."""

    def __init__(self) -> None:
        self._since: float | None = None

    def check(self, device: EmulatorDevice) -> str | None:
        """Why the emulator should restart now, or None while its network works."""
        now = time.monotonic()
        if device.has_network():
            self._since = None
            return None
        if self._since is None:
            self._since = now
            _radios_on(device)
        if now - self._since < CONTROL.offline_restart_seconds:
            return None
        minutes = round((now - self._since) / 60)
        self._since = None
        return f"Android had no network for {minutes} min"


def _radios_on(device: EmulatorDevice) -> None:
    """Turn mobile data and Wi-Fi back on: the emulator reaches the internet through its
    emulated carrier, so data left off keeps it offline across restarts. Each command
    does nothing when that radio is already on."""
    for radio in ("data", "wifi"):
        try:
            device.adb("shell", "svc", radio, "enable")
        except EmulatorError:
            pass


def _spinning(earlier: _Sample, later: _Sample) -> bool:
    if earlier.process.pid != later.process.pid:
        return False
    qemu, android = _percents(earlier, later)
    return (
        qemu - android >= CONTROL.spin_excess_cpu_percent
        and android <= CONTROL.spin_guest_cpu_percent
    )


def _percents(earlier: _Sample, later: _Sample) -> tuple[float, float]:
    """qemu's and Android's CPU use between two samples, in percent of one core."""
    seconds = later.at - earlier.at
    qemu = (
        (later.process.cpu_seconds - earlier.process.cpu_seconds) / seconds * 100
        if seconds > 0
        else 0.0
    )
    ticks = later.android.total - earlier.android.total
    android = (
        (later.android.busy - earlier.android.busy) / ticks * later.android.cores * 100
        if ticks > 0
        else 0.0
    )
    return qemu, android


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("run", help="Boot the emulator whenever it is not running or hung")
    commands.add_parser("install-schedule", help="Keep run alive through a LaunchAgent")
    may_log_in = commands.add_parser(
        "may-log-in", help="Exit 0 when the account may be logged in on the emulator again"
    )
    may_log_in.add_argument("--account", required=True)
    args = parser.parse_args()
    if args.command == "may-log-in":
        blocked = logins.login_blocked(args.account)
        if blocked is not None:
            print(f"Do not log {args.account} in on the emulator: {blocked}")
            return 1
        print(f"{args.account} may be logged in on the emulator")
        return 0
    if args.command == "install-schedule":
        install_launch_agent(
            Path.home() / "Library/LaunchAgents" / f"{LAUNCH_AGENT_LABEL}.plist",
            launch_agent_payload(),
            timeout=CONTROL.adb_timeout_seconds,
            poll_interval_seconds=1,
        )
        print(f"Installed {LAUNCH_AGENT_LABEL}")
        return 0
    run()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
