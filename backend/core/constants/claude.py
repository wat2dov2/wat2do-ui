"""The Claude run log every headless Claude Code run appends to (``services.claude_code``,
``rust/src/claude.rs``), mirrored in ``rust/src/constants.rs``."""

# Under the home folder: one ``<local date>.jsonl`` per day.
CLAUDE_RUNS_DIRECTORY = ".local/state/wat2do/claude-runs"
# Day files older than this are deleted.
CLAUDE_RUNS_KEEP_DAYS = 30

# The Claude Code logins every agent may run on, the preferred one first: ~/.claude is the
# default login (an unset CLAUDE_CONFIG_DIR), the other is a second account. A run its
# own login turns away for the usage limit runs again on the other one.
CLAUDE_LOGINS = ("~/.claude", "~/.claude-second")
# Under the home folder: which logins are limited or logged out, and until when.
CLAUDE_LOGINS_FILE = ".local/state/wat2do/claude-logins.json"
# How long a login is passed over when its limit gives no reset time, or it is logged out.
CLAUDE_LOGIN_HOLD_SECONDS = 3600
# How Claude Code's answer begins when a person must sign the login in again: it has no
# credentials, or they expired (first seen 2026-12-16).
CLAUDE_LOGGED_OUT_ANSWERS = (
    "Not logged in",
    "Failed to authenticate: this login reached its time limit",
)
