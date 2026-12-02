//! Running Claude Code headless as a scoped local agent (`services/claude_code.py`).
//!
//! A prompt on stdin, an optional system prompt, only the named tools, no MCP
//! servers or saved session, and a JSON schema the answer must match. Claude Code's folder for the run under
//! `~/.claude/projects` is removed afterwards. A run Claude turns away because
//! the account's usage limit is reached fails with [`Limited`].
//!
//! Every run appends one line of numbers (job, model, login, cost, tokens, turns,
//! duration, outcome; never the prompt or answer) to
//! `~/.local/state/wat2do/claude-runs/<local date>.jsonl`, the log Python's runs
//! share and `maintain_wat2do.py claude-usage` adds up.

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{ExitStatus, Stdio};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use anyhow::{Result, anyhow, bail};
use chrono::{DateTime, Datelike, Local, NaiveDate, NaiveTime, TimeDelta, TimeZone, Utc};
use regex::Regex;
use serde_json::{Map, Value, json};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

use crate::constants::{CLAUDE_RUNS_DIRECTORY, CLAUDE_RUNS_KEEP_DAYS};
use crate::launch_agents::home;
use crate::time_zones::Tz;

pub struct Agent<'a> {
    /// Names the agent in its errors, such as "Ingestion agent".
    pub name: &'static str,
    /// Names the agent in the run log, such as "ingestion".
    pub job: &'static str,
    pub model: &'a str,
    /// Claude Code's `--effort` (low to max); None leaves the model's default.
    pub effort: Option<&'a str>,
    /// Replaces Claude Code's own system prompt, for a run that needs none of its tools.
    pub system_prompt: Option<&'a str>,
    pub tools: &'a [&'a str],
    pub allowed_tools: &'a [&'a str],
    pub schema: &'a Value,
    pub timeout: Duration,
    pub env: HashMap<String, String>,
}

/// Claude turned the run away (HTTP 429) because the account's usage limit is
/// reached. Every run fails this way until the limit resets, whatever it was given.
#[derive(Debug)]
pub struct Limited {
    pub agent: &'static str,
    /// Claude Code's words, such as "You've hit your 5-hour limit · resets 5:10am (America/Toronto)".
    pub message: String,
    /// When the limit lifts, if the message says.
    pub resets_at: Option<DateTime<Utc>>,
}

impl std::fmt::Display for Limited {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "{} hit Claude's usage limit ({})",
            self.agent, self.message
        )
    }
}

impl std::error::Error for Limited {}

/// Run one agent in `workdir` and return its answer, which matches the schema.
pub async fn run_agent(
    prompt: &str,
    workdir: &Path,
    agent: Agent<'_>,
) -> Result<Map<String, Value>> {
    let result = run(prompt, workdir, &agent).await;
    remove_run_folder(workdir);
    result
}

async fn run(prompt: &str, workdir: &Path, agent: &Agent<'_>) -> Result<Map<String, Value>> {
    let started = Instant::now();
    let (result, printed) = match launch(prompt, workdir, agent).await {
        Ok((status, printed)) => (answer(agent.name, status, &printed), printed),
        Err(error) => (Err(error), Value::Null),
    };
    let limited = result
        .as_ref()
        .is_err_and(|error| error.downcast_ref::<Limited>().is_some());
    let line = run_line(
        agent,
        &printed,
        result.is_ok(),
        limited,
        started.elapsed(),
        Utc::now(),
    );
    record_run(
        &home().join(CLAUDE_RUNS_DIRECTORY),
        Local::now().date_naive(),
        &line,
    );
    result
}

/// Start Claude Code, hand it the prompt and wait for what it prints.
async fn launch(prompt: &str, workdir: &Path, agent: &Agent<'_>) -> Result<(ExitStatus, Value)> {
    let name = agent.name;
    let failed = |error: std::io::Error| anyhow!("{name} failed ({})", error.kind());
    let mut command = Command::new("claude");
    command.arg("-p").args(["--model", agent.model]);
    if let Some(effort) = agent.effort {
        command.args(["--effort", effort]);
    }
    if let Some(system_prompt) = agent.system_prompt {
        command.args(["--system-prompt", system_prompt]);
    }
    let mut child = command
        .args(["--tools", &agent.tools.join(",")])
        .arg("--allowedTools")
        .args(agent.allowed_tools)
        .args(["--permission-mode", "dontAsk"])
        .arg("--strict-mcp-config")
        .arg("--no-session-persistence")
        .args(["--output-format", "json"])
        .args(["--json-schema", &agent.schema.to_string()])
        .current_dir(workdir)
        .env_clear()
        .envs(agent.env.iter().filter(|(key, value)| {
            // ~/.claude named explicitly answers "Not logged in"; only an unset
            // CLAUDE_CONFIG_DIR reaches the default login (2026-12-02).
            !(key.as_str() == "CLAUDE_CONFIG_DIR" && is_default_login(value))
        }))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(failed)?;
    let mut stdin = child.stdin.take().expect("stdin is piped");
    stdin.write_all(prompt.as_bytes()).await.map_err(failed)?;
    drop(stdin);
    let output = tokio::time::timeout(agent.timeout, child.wait_with_output())
        .await
        .map_err(|_| anyhow!("{name} failed (timed out)"))?
        .map_err(failed)?;
    // Claude Code prints its result as JSON even when the run failed.
    let printed = serde_json::from_slice(&output.stdout).unwrap_or_default();
    Ok((output.status, printed))
}

/// The schema-shaped answer in what Claude Code printed, or why there is none.
fn answer(name: &'static str, status: ExitStatus, printed: &Value) -> Result<Map<String, Value>> {
    if let Some(limited) = limited(name, printed, Utc::now()) {
        return Err(limited.into());
    }
    if !status.success() {
        bail!("{name} failed (exit {})", status.code().unwrap_or(-1));
    }
    match printed.get("structured_output") {
        Some(Value::Object(answer)) => Ok(answer.clone()),
        _ => bail!("{name} gave no answer"),
    }
}

/// The run log's line for one run: only numbers and names, never what the agent read
/// or said. Claude Code's own duration when it printed one, otherwise the wall time.
fn run_line(
    agent: &Agent<'_>,
    printed: &Value,
    ok: bool,
    limited: bool,
    elapsed: Duration,
    now: DateTime<Utc>,
) -> Value {
    let usage = |name: &str| {
        printed
            .pointer(&format!("/usage/{name}"))
            .and_then(Value::as_u64)
    };
    let config_dir = match agent.env.get("CLAUDE_CONFIG_DIR") {
        Some(directory) => {
            let home = home().to_string_lossy().into_owned();
            match directory.strip_prefix(&home) {
                Some(rest) if !home.is_empty() => format!("~{rest}"),
                _ => directory.clone(),
            }
        }
        None => "default".to_owned(),
    };
    let mut line = json!({
        "at": now.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        "job": agent.job,
        "model": agent.model,
        "config_dir": config_dir,
        "cost_usd": printed.get("total_cost_usd").and_then(Value::as_f64),
        "input_tokens": usage("input_tokens"),
        "output_tokens": usage("output_tokens"),
        "cache_creation_input_tokens": usage("cache_creation_input_tokens"),
        "cache_read_input_tokens": usage("cache_read_input_tokens"),
        "num_turns": printed.get("num_turns").and_then(Value::as_u64),
        "duration_ms": printed
            .get("duration_ms")
            .and_then(Value::as_u64)
            .unwrap_or(elapsed.as_millis() as u64),
        "ok": ok,
    });
    if limited {
        line["limited"] = Value::Bool(true);
    }
    line
}

/// Append one line to `<directory>/<today>.jsonl`. The first line of a day also
/// deletes the day files older than `CLAUDE_RUNS_KEEP_DAYS`. Never fails the run:
/// a log that cannot be written only warns.
fn record_run(directory: &Path, today: NaiveDate, line: &Value) {
    let path = directory.join(format!("{today}.jsonl"));
    let new_day = !path.exists();
    let written = std::fs::create_dir_all(directory).and_then(|()| {
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)?;
        writeln!(file, "{line}")
    });
    if let Err(error) = written {
        tracing::warn!("Could not write {}: {error}", path.display());
        return;
    }
    if new_day {
        prune_runs(directory, today);
    }
}

/// Delete the day files more than `CLAUDE_RUNS_KEEP_DAYS` before `today`.
fn prune_runs(directory: &Path, today: NaiveDate) {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return;
    };
    let oldest = today - TimeDelta::days(CLAUDE_RUNS_KEEP_DAYS);
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let day = name
            .strip_suffix(".jsonl")
            .and_then(|day| day.parse::<NaiveDate>().ok());
        if day.is_some_and(|day| day < oldest) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// The usage limit Claude turned the run away for, when the run ended on HTTP 429.
fn limited(agent: &'static str, answer: &Value, now: DateTime<Utc>) -> Option<Limited> {
    if answer.get("api_error_status").and_then(Value::as_u64) != Some(429) {
        return None;
    }
    let message = answer
        .get("result")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    Some(Limited {
        agent,
        resets_at: reset_time(&message, now),
        message,
    })
}

/// "resets 5:10am (America/Toronto)" when the reset is within a day, otherwise
/// "resets Nov 8, 5am (America/Toronto)", with the year when it is another year's.
static RESETS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"resets (?:(?P<month>[A-Z][a-z]{2}) (?P<day>\d{1,2}), (?:(?P<year>\d{4}), )?)?(?P<hour>\d{1,2})(?::(?P<minute>\d{2}))?(?P<half>[ap]m) \((?P<zone>[^)]+)\)",
    )
    .expect("valid regex")
});

const MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/// When the limit in Claude Code's message lifts: the end of the minute it names,
/// since the message leaves out seconds.
fn reset_time(message: &str, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    let found = RESETS.captures(message)?;
    let zone: Tz = found["zone"].parse().ok()?;
    let hour: u32 = found["hour"]
        .parse()
        .ok()
        .filter(|hour| (1..=12).contains(hour))?;
    let hour = hour % 12 + if &found["half"] == "pm" { 12 } else { 0 };
    let minute = match found.name("minute") {
        Some(minute) => minute.as_str().parse().ok()?,
        None => 0,
    };
    let time = NaiveTime::from_hms_opt(hour, minute, 0)?;
    let local_now = now.with_timezone(&zone);
    let date = match found.name("month") {
        Some(month) => {
            let month = MONTHS.iter().position(|name| *name == month.as_str())? as u32 + 1;
            let year = match found.name("year") {
                Some(year) => year.as_str().parse().ok()?,
                None => local_now.year(),
            };
            NaiveDate::from_ymd_opt(year, month, found["day"].parse().ok()?)?
        }
        None => {
            // Today's, or tomorrow's once today's is over an hour gone (one that
            // just passed is today's: the message rounds down to the minute).
            let today = local_now.date_naive();
            let an_hour_ago = (local_now - TimeDelta::hours(1)).naive_local();
            if today.and_time(time) < an_hour_ago {
                today.succ_opt()?
            } else {
                today
            }
        }
    };
    let reset = zone.from_local_datetime(&date.and_time(time)).earliest()?;
    Some(reset.with_timezone(&Utc) + TimeDelta::minutes(1))
}

/// Only what Claude Code itself needs; no application secrets.
pub fn claude_environment() -> HashMap<String, String> {
    ["PATH", "HOME", "USER", "LOGNAME", "LANG", "TMPDIR"]
        .into_iter()
        .filter_map(|name| {
            std::env::var(name)
                .ok()
                .map(|value| (name.to_owned(), value))
        })
        .collect()
}

fn claude_projects() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".claude/projects")
}

fn folder_name(path: &str) -> String {
    path.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

/// Delete the folder Claude Code keeps for a run, named after its working directory.
pub fn remove_run_folder(workdir: &Path) {
    let real = std::fs::canonicalize(workdir).unwrap_or_else(|_| workdir.to_path_buf());
    let _ = std::fs::remove_dir_all(claude_projects().join(folder_name(&real.to_string_lossy())));
}

/// Delete working and Claude Code folders that interrupted runs never cleaned up.
pub fn remove_leftovers(prefix: &str) {
    let marker = folder_name(prefix);
    for (directory, needle) in [
        (std::env::temp_dir(), prefix.to_owned()),
        (claude_projects(), marker),
    ] {
        let Ok(entries) = std::fs::read_dir(&directory) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let matches = if directory == claude_projects() {
                name.contains(&needle)
            } else {
                name.starts_with(&needle)
            };
            if matches {
                let _ = std::fs::remove_dir_all(entry.path());
            }
        }
    }
}

/// Whether a `CLAUDE_CONFIG_DIR` value is the default login's folder, ~/.claude.
fn is_default_login(directory: &str) -> bool {
    let home = home();
    let default = home.join(".claude");
    let named = directory.strip_prefix("~/").map_or_else(
        || std::path::PathBuf::from(directory),
        |rest| home.join(rest),
    );
    named.components().eq(default.components())
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::time::Duration;

    use chrono::{DateTime, NaiveDate, Utc};
    use serde_json::{Value, json};

    use super::{Agent, limited, record_run, reset_time, run_line};
    use crate::launch_agents::home;

    fn at(text: &str) -> DateTime<Utc> {
        text.parse().unwrap()
    }

    #[test]
    fn a_run_turned_away_with_429_is_limited_until_the_reset() {
        // What Claude Code printed when the 5-hour limit was hit on 2026-11-07.
        let answer = json!({
            "type": "result",
            "subtype": "success",
            "is_error": true,
            "api_error_status": 429,
            "result": "You've hit your 5-hour limit · resets 5:10am (America/Toronto)",
        });
        let limited = limited("Ingestion agent", &answer, at("2026-11-07T09:29:45Z")).unwrap();
        assert_eq!(limited.resets_at, Some(at("2026-11-07T10:11:00Z")));
        assert_eq!(
            limited.to_string(),
            "Ingestion agent hit Claude's usage limit \
             (You've hit your 5-hour limit · resets 5:10am (America/Toronto))"
        );
    }

    #[test]
    fn only_a_429_is_a_limit() {
        for answer in [
            json!({"is_error": true, "api_error_status": 500, "result": "API Error: 500"}),
            json!({"is_error": true, "api_error_status": null, "result": "Prompt is too long"}),
            json!({"is_error": false, "result": "", "structured_output": {"outcome": "nothing"}}),
            json!(null),
        ] {
            assert!(
                limited("Ingestion agent", &answer, at("2026-11-07T09:29:45Z")).is_none(),
                "{answer}"
            );
        }
    }

    #[test]
    fn a_limit_without_a_readable_reset_has_no_reset_time() {
        let answer = json!({"is_error": true, "api_error_status": 429, "result": "Rate limited"});
        let limited = limited("Directory agent", &answer, at("2026-11-07T09:29:45Z")).unwrap();
        assert_eq!(limited.resets_at, None);
    }

    #[test]
    fn reset_times_are_read_in_their_own_time_zone() {
        for (message, now, reset) in [
            // Within a day: today's time.
            (
                "resets 5:10am (America/Toronto)",
                "2026-11-07T09:29:45Z",
                "2026-11-07T10:11:00Z",
            ),
            (
                "resets 3pm (America/Toronto)",
                "2026-11-07T15:00:00Z",
                "2026-11-07T20:01:00Z",
            ),
            // Tomorrow's once today's is over an hour gone.
            (
                "resets 2am (America/Toronto)",
                "2026-11-07T04:00:00Z",
                "2026-11-07T07:01:00Z",
            ),
            // One that just passed is still today's.
            (
                "resets 5:10am (America/Toronto)",
                "2026-11-07T10:10:30Z",
                "2026-11-07T10:11:00Z",
            ),
            // Over a day away, with the date, and the year when it is another year's.
            (
                "resets Nov 14, 9am (America/Toronto)",
                "2026-11-07T09:00:00Z",
                "2026-11-14T14:01:00Z",
            ),
            (
                "resets Jan 2, 2027, 5:30am (UTC)",
                "2026-12-30T00:00:00Z",
                "2027-01-02T05:31:00Z",
            ),
        ] {
            assert_eq!(
                reset_time(message, at(now)),
                Some(at(reset)),
                "{message} at {now}"
            );
        }
    }

    #[test]
    fn unreadable_reset_times_are_none() {
        for message in [
            "You've hit your limit",
            "resets soon (America/Toronto)",
            "resets 5:10am (Mars/Olympus_Mons)",
            "resets 13pm (America/Toronto)",
            "resets Foo 3, 5am (America/Toronto)",
        ] {
            assert_eq!(
                reset_time(message, at("2026-11-07T09:00:00Z")),
                None,
                "{message}"
            );
        }
    }

    fn agent<'a>(schema: &'a Value, env: HashMap<String, String>) -> Agent<'a> {
        Agent {
            name: "Ingestion agent",
            job: "ingestion",
            model: "claude-haiku-5-5",
            effort: None,
            system_prompt: None,
            tools: &[],
            allowed_tools: &[],
            schema,
            timeout: Duration::from_secs(60),
            env,
        }
    }

    #[test]
    fn a_run_line_keeps_the_numbers_and_never_the_words() {
        let schema = json!({});
        let env = HashMap::from([(
            "CLAUDE_CONFIG_DIR".to_owned(),
            format!("{}/.claude-second", home().display()),
        )]);
        // The shape Claude Code prints with --output-format json.
        let printed = json!({
            "type": "result",
            "is_error": false,
            "result": "Saved the event from the caption",
            "structured_output": {"outcome": "created"},
            "total_cost_usd": 0.0421,
            "num_turns": 7,
            "duration_ms": 18_250,
            "usage": {
                "input_tokens": 12,
                "output_tokens": 840,
                "cache_creation_input_tokens": 9_100,
                "cache_read_input_tokens": 51_000,
            },
            "modelUsage": {"claude-haiku-5-5": {"costUSD": 0.0421}},
        });
        let line = run_line(
            &agent(&schema, env),
            &printed,
            true,
            false,
            Duration::from_secs(19),
            at("2026-11-29T15:04:05.678Z"),
        );
        assert_eq!(
            line,
            json!({
                "at": "2026-11-29T15:04:05Z",
                "job": "ingestion",
                "model": "claude-haiku-5-5",
                "config_dir": "~/.claude-second",
                "cost_usd": 0.0421,
                "input_tokens": 12,
                "output_tokens": 840,
                "cache_creation_input_tokens": 9_100,
                "cache_read_input_tokens": 51_000,
                "num_turns": 7,
                "duration_ms": 18_250,
                "ok": true,
            })
        );
    }

    #[test]
    fn a_run_that_printed_nothing_logs_its_wall_time_and_a_limit_is_marked() {
        let schema = json!({});
        let silent = run_line(
            &agent(&schema, HashMap::new()),
            &Value::Null,
            false,
            false,
            Duration::from_millis(600_000),
            at("2026-11-29T15:04:05Z"),
        );
        assert_eq!(silent["config_dir"], "default");
        assert_eq!(silent["duration_ms"], 600_000);
        assert_eq!(silent["cost_usd"], Value::Null);
        assert_eq!(silent["ok"], false);
        assert!(silent.get("limited").is_none());
        let turned_away = json!({"api_error_status": 429, "total_cost_usd": 0, "num_turns": 1});
        let limited = run_line(
            &agent(&schema, HashMap::new()),
            &turned_away,
            false,
            true,
            Duration::from_secs(1),
            at("2026-11-29T15:04:05Z"),
        );
        assert_eq!(limited["limited"], true);
        assert_eq!(limited["cost_usd"], 0.0);
    }

    #[test]
    fn runs_append_to_the_day_file_and_a_new_day_prunes_old_ones() {
        let directory = tempfile::tempdir().unwrap();
        let runs = directory.path().join("claude-runs");
        let day = |text: &str| text.parse::<NaiveDate>().unwrap();
        record_run(&runs, day("2026-10-01"), &json!({"job": "old"}));
        record_run(&runs, day("2026-10-30"), &json!({"job": "kept"}));
        std::fs::write(runs.join("notes.txt"), "not a day file").unwrap();
        record_run(
            &runs,
            day("2026-11-29"),
            &json!({"job": "ingestion", "ok": true}),
        );
        record_run(
            &runs,
            day("2026-11-29"),
            &json!({"job": "directory", "ok": false}),
        );
        let mut names: Vec<String> = std::fs::read_dir(&runs)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        assert_eq!(names, ["2026-10-30.jsonl", "2026-11-29.jsonl", "notes.txt"]);
        let lines: Vec<Value> = std::fs::read_to_string(runs.join("2026-11-29.jsonl"))
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(
            lines,
            [
                json!({"job": "ingestion", "ok": true}),
                json!({"job": "directory", "ok": false})
            ]
        );
    }

    #[test]
    fn a_run_log_that_cannot_be_written_is_ignored() {
        let directory = tempfile::tempdir().unwrap();
        let blocked = directory.path().join("file");
        std::fs::write(&blocked, "").unwrap();
        record_run(
            &blocked.join("claude-runs"),
            "2026-11-29".parse().unwrap(),
            &json!({"job": "ingestion"}),
        );
    }

    #[test]
    fn naming_the_default_login_folder_means_the_default_login() {
        let home = home();
        assert!(crate::claude::is_default_login("~/.claude"));
        assert!(crate::claude::is_default_login(&format!(
            "{}/.claude",
            home.display()
        )));
        assert!(crate::claude::is_default_login(&format!(
            "{}/.claude/",
            home.display()
        )));
        assert!(!crate::claude::is_default_login("~/.claude-second"));
    }
}
