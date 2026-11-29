"""The Claude run log every headless Claude Code run appends to (``services.claude_code``,
``rust/src/claude.rs``), mirrored in ``rust/src/constants.rs``."""

# Under the home folder: one ``<local date>.jsonl`` per day.
CLAUDE_RUNS_DIRECTORY = ".local/state/wat2do/claude-runs"
# Day files older than this are deleted.
CLAUDE_RUNS_KEEP_DAYS = 30
