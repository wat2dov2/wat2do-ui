//! Running Claude Code headless as a scoped local agent (`services/claude_code.py`).
//!
//! A prompt on stdin, an optional system prompt, only the named tools, no MCP
//! servers or saved session, and a JSON schema the answer must match. Claude Code's folder for the run under
//! `~/.claude/projects` is removed afterwards. A run Claude turns away because
//! the account's usage limit is reached fails with [`Limited`].
//!
//! Every run appends one line of numbers (job, model, login, cost, tokens, turns,
//! duration, outcome, the kinds of tool calls refused; never the prompt or answer) to
//! `~/.local/state/wat2do/claude-runs/<local date>.jsonl`, the log Python's runs
//! share and `maintain_wat2do.py claude-usage` adds up.
//!
//! A run its login turns away for the usage limit (or because it is logged out) runs
//! once more on the other login in `CLAUDE_LOGINS`, and `CLAUDE_LOGINS_FILE`
//! remembers the turned-away login until its reset, so later runs go straight to the
//! healthy one. Python's runs read and write the same file.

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

use crate::constants::{
    CLAUDE_LOGGED_OUT_ANSWERS, CLAUDE_LOGIN_HOLD_SECONDS, CLAUDE_LOGINS, CLAUDE_LOGINS_FILE,
    CLAUDE_RUNS_DIRECTORY, CLAUDE_RUNS_KEEP_DAYS,
};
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

/// The login has no credentials, or they expired (`CLAUDE_LOGGED_OUT_ANSWERS`); a person
/// must /login.
#[derive(Debug)]
struct LoggedOut {
    agent: &'static str,
}

impl std::fmt::Display for LoggedOut {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} failed (Claude Code is not logged in)", self.agent)
    }
}

impl std::error::Error for LoggedOut {}

/// What a run answered, and the tool calls it was refused ([`denied_shapes`]).
#[derive(Debug)]
pub struct Answered {
    pub answer: Map<String, Value>,
    pub denied: Vec<String>,
}

/// Run one agent in `workdir` and return its answer, which matches the schema.
/// The agent's `CLAUDE_CONFIG_DIR` is the preferred login; a limited or logged-out
/// login hands the run to the other one ([`login_order`]).
pub async fn run_agent(
    prompt: &str,
    workdir: &Path,
    agent: Agent<'_>,
) -> Result<Map<String, Value>> {
    Ok(run_agent_with_denials(prompt, workdir, agent).await?.answer)
}

/// [`run_agent`] for an agent whose answer cannot be taken at its word when a tool call
/// was refused.
pub async fn run_agent_with_denials(
    prompt: &str,
    workdir: &Path,
    agent: Agent<'_>,
) -> Result<Answered> {
    run_agent_from(&home(), prompt, workdir, agent).await
}

/// `run_agent_with_denials` with the run log and the logins file under `home`.
async fn run_agent_from(
    home: &Path,
    prompt: &str,
    workdir: &Path,
    agent: Agent<'_>,
) -> Result<Answered> {
    let runs = home.join(CLAUDE_RUNS_DIRECTORY);
    let Some(preferred) = login_of(&agent.env) else {
        let result = run(prompt, workdir, &agent, &runs).await;
        remove_run_folder(workdir);
        return result;
    };
    let file = home.join(CLAUDE_LOGINS_FILE);
    let mut turned_away = Vec::new();
    for login in login_order(preferred, &read_holds(&file, Utc::now()), Utc::now()) {
        let attempt = Agent {
            env: on_login(&agent.env, login),
            ..agent
        };
        let result = run(prompt, workdir, &attempt, &runs).await;
        remove_run_folder(workdir);
        match result {
            Err(error) if error.is::<Limited>() || error.is::<LoggedOut>() => {
                hold_login(&file, login, &error, Utc::now());
                turned_away.push(error);
            }
            Ok(answer) => {
                release_login(&file, login);
                return Ok(answer);
            }
            Err(error) => return Err(error),
        }
    }
    Err(soonest_limit(turned_away))
}

/// Which of `CLAUDE_LOGINS` the environment runs on (an unset `CLAUDE_CONFIG_DIR` is
/// the default login, the first); None for any other folder, which never fails over.
fn login_of(env: &HashMap<String, String>) -> Option<&'static str> {
    let named = expand(
        env.get("CLAUDE_CONFIG_DIR")
            .map_or(CLAUDE_LOGINS[0], String::as_str),
    );
    CLAUDE_LOGINS
        .into_iter()
        .find(|login| expand(login).components().eq(named.components()))
}

/// `env` running on `login`. The default login has no `CLAUDE_CONFIG_DIR`: naming
/// ~/.claude explicitly answers "Not logged in" (2026-12-02).
fn on_login(env: &HashMap<String, String>, login: &str) -> HashMap<String, String> {
    let mut env = env.clone();
    if is_default_login(login) {
        env.remove("CLAUDE_CONFIG_DIR");
    } else {
        env.insert(
            "CLAUDE_CONFIG_DIR".to_owned(),
            expand(login).to_string_lossy().into_owned(),
        );
    }
    env
}

/// The logins to try in turn: the preferred one, then the other, leaving out any held
/// until after `now`. When every login is held, only the one whose hold ends first, so
/// the run fails with the limit that lifts soonest.
fn login_order(
    preferred: &'static str,
    holds: &HashMap<String, DateTime<Utc>>,
    now: DateTime<Utc>,
) -> Vec<&'static str> {
    let order: Vec<&'static str> = std::iter::once(preferred)
        .chain(
            CLAUDE_LOGINS
                .into_iter()
                .filter(|login| *login != preferred),
        )
        .collect();
    let held = |login: &str| holds.get(login).copied().unwrap_or(now);
    let free: Vec<&'static str> = order
        .iter()
        .copied()
        .filter(|login| held(login) <= now)
        .collect();
    if free.is_empty() {
        order
            .into_iter()
            .min_by_key(|login| held(login))
            .into_iter()
            .collect()
    } else {
        free
    }
}

/// The error to return when every login turned the run away: a usage limit over a
/// logged-out login, and of the limits the one that lifts first (an unknown reset last).
fn soonest_limit(errors: Vec<anyhow::Error>) -> anyhow::Error {
    let soonest = errors
        .iter()
        .enumerate()
        .filter_map(|(index, error)| {
            let limited = error.downcast_ref::<Limited>()?;
            Some((limited.resets_at.unwrap_or(DateTime::<Utc>::MAX_UTC), index))
        })
        .min()
        .map(|(_, index)| index);
    let mut errors = errors;
    match soonest {
        Some(index) => errors.swap_remove(index),
        None => errors.pop().expect("at least one login was tried"),
    }
}

/// Each login held in `path` and until when, leaving out holds already over; an
/// unreadable file holds nothing.
fn read_holds(path: &Path, now: DateTime<Utc>) -> HashMap<String, DateTime<Utc>> {
    let saved: Value = std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    saved
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(login, hold)| {
            let until = hold.get("until")?.as_str()?.parse::<DateTime<Utc>>().ok()?;
            (until > now).then(|| (login.clone(), until))
        })
        .collect()
}

/// Pass `login` over until its limit resets (`CLAUDE_LOGIN_HOLD_SECONDS` when the
/// reset is unknown or the login is logged out). Never fails the run.
fn hold_login(path: &Path, login: &str, error: &anyhow::Error, now: DateTime<Utc>) {
    let limited = error.downcast_ref::<Limited>();
    let until = limited
        .and_then(|limited| limited.resets_at)
        .unwrap_or(now + TimeDelta::seconds(CLAUDE_LOGIN_HOLD_SECONDS));
    let why = if limited.is_some() {
        "limited"
    } else {
        "logged out"
    };
    write_holds(
        path,
        login,
        Some(json!({
            "until": until.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
            "why": why,
        })),
    );
}

/// Forget a hold on `login` once a run on it succeeded.
fn release_login(path: &Path, login: &str) {
    if path.exists() {
        write_holds(path, login, None);
    }
}

/// Set or drop one login's hold, replacing the file in one rename so a reader never
/// sees half of it.
fn write_holds(path: &Path, login: &str, hold: Option<Value>) {
    let mut saved: Map<String, Value> = std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    match hold {
        Some(hold) => {
            saved.insert(login.to_owned(), hold);
        }
        None => {
            if saved.remove(login).is_none() {
                return;
            }
        }
    }
    let temporary = path.with_extension(format!("json.{}.tmp", std::process::id()));
    let written = path
        .parent()
        .map_or(Ok(()), std::fs::create_dir_all)
        .and_then(|()| std::fs::write(&temporary, format!("{}\n", Value::Object(saved))))
        .and_then(|()| std::fs::rename(&temporary, path));
    if let Err(error) = written {
        tracing::warn!("Could not write {}: {error}", path.display());
    }
}

async fn run(prompt: &str, workdir: &Path, agent: &Agent<'_>, runs: &Path) -> Result<Answered> {
    let started = Instant::now();
    let (result, printed) = match launch(prompt, workdir, agent).await {
        Ok((status, printed)) => {
            let answered = answer(agent.name, status, &printed).map(|answer| Answered {
                answer,
                denied: denied_shapes(&printed),
            });
            (answered, printed)
        }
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
    record_run(runs, Local::now().date_naive(), &line);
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
        // Without what the login's owner keeps for their own sessions: CLAUDE.md, skills, hooks.
        .arg("--safe-mode")
        .arg("--no-session-persistence")
        .args(["--output-format", "json"])
        .args(["--json-schema", &agent.schema.to_string()])
        .current_dir(workdir)
        .env_clear()
        .envs(&agent.env)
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
    if printed.get("is_error").and_then(Value::as_bool) == Some(true)
        && printed
            .get("result")
            .and_then(Value::as_str)
            .is_some_and(|result| {
                CLAUDE_LOGGED_OUT_ANSWERS
                    .iter()
                    .any(|answer| result.starts_with(answer))
            })
    {
        return Err(LoggedOut { agent: name }.into());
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
    let denied = denied_shapes(printed);
    if !denied.is_empty() {
        line["denied"] = json!(denied);
    }
    line
}

/// The tool calls `dontAsk` refused, each as its tool and, for Bash, the command's first
/// word ("Bash python3", "Read"), as Python's `denied_shapes` writes them: enough to see
/// which shape an agent tripped on, never the rest of a command, which can hold the text
/// it was writing.
fn denied_shapes(printed: &Value) -> Vec<String> {
    printed
        .get("permission_denials")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_object)
        .map(|denial| {
            let tool = denial
                .get("tool_name")
                .and_then(Value::as_str)
                .unwrap_or("?");
            let word = denial
                .get("tool_input")
                .and_then(|input| input.get("command"))
                .and_then(Value::as_str)
                .and_then(|command| command.split_whitespace().next());
            match word {
                Some(word) => format!("{tool} {}", word.chars().take(40).collect::<String>()),
                None => tool.to_owned(),
            }
        })
        .collect()
}

/// Append one line to `<directory>/<today>.jsonl`. The first line of a day also
/// deletes the day files older than `CLAUDE_RUNS_KEEP_DAYS`. Never fails the run:
/// a log that cannot be written only warns.
///
/// The line goes out in one write: `writeln!` on a `Value` writes it piece by piece, so
/// runs ending in the same second mixed theirs (2026-12-22: 6 unreadable lines).
fn record_run(directory: &Path, today: NaiveDate, line: &Value) {
    let path = directory.join(format!("{today}.jsonl"));
    let new_day = !path.exists();
    let written = std::fs::create_dir_all(directory).and_then(|()| {
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)?;
        file.write_all(format!("{line}\n").as_bytes())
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

/// A folder with a leading `~/` read as the home folder.
fn expand(directory: &str) -> PathBuf {
    directory
        .strip_prefix("~/")
        .map_or_else(|| PathBuf::from(directory), |rest| home().join(rest))
}

/// Whether a `CLAUDE_CONFIG_DIR` value is the default login's folder, ~/.claude.
fn is_default_login(directory: &str) -> bool {
    expand(directory)
        .components()
        .eq(home().join(".claude").components())
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::time::Duration;

    use chrono::{DateTime, NaiveDate, Utc};
    use serde_json::{Value, json};

    use super::{
        Agent, Limited, LoggedOut, hold_login, limited, login_order, read_holds, record_run,
        release_login, reset_time, run_agent_from, run_line,
    };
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
    fn a_run_line_names_denied_tool_calls_without_their_text() {
        let schema = json!({});
        let printed = json!({
            "permission_denials": [
                {"tool_name": "Bash", "tool_input": {"command": "wat2do-sql <<'SQL'\nINSERT INTO events"}},
                {"tool_name": "Bash", "tool_input": {"command": "which wat2do-sql"}},
                {"tool_name": "Read", "tool_input": {"file_path": "/tmp/screen.png"}},
            ]
        });
        let line = run_line(
            &agent(&schema, HashMap::new()),
            &printed,
            true,
            false,
            Duration::from_secs(1),
            at("2027-01-01T19:19:00Z"),
        );
        assert_eq!(
            line["denied"],
            json!(["Bash wat2do-sql", "Bash which", "Read"])
        );
        assert!(!line.to_string().contains("INSERT"));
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
    fn runs_ending_together_keep_their_lines_whole() {
        let directory = tempfile::tempdir().unwrap();
        let today: NaiveDate = "2026-12-22".parse().unwrap();
        std::thread::scope(|scope| {
            for run in 0..8 {
                let runs = directory.path();
                scope.spawn(move || {
                    for turn in 0..50 {
                        let line = json!({"job": "curate", "run": run, "num_turns": turn});
                        record_run(runs, today, &line);
                    }
                });
            }
        });
        let log = std::fs::read_to_string(directory.path().join("2026-12-22.jsonl")).unwrap();
        assert_eq!(log.lines().count(), 400);
        for line in log.lines() {
            serde_json::from_str::<Value>(line).unwrap();
        }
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

    /// A stand-in `claude` that logs the login it ran on and prints `default` on the
    /// default login (no `CLAUDE_CONFIG_DIR`) and `second` on any other, failing (exit 1)
    /// when what it prints is an error, as Claude Code does.
    fn fake_claude(directory: &std::path::Path, default: &Value, second: &Value) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::write(directory.join("default.json"), default.to_string()).unwrap();
        std::fs::write(directory.join("second.json"), second.to_string()).unwrap();
        let script = directory.join("claude");
        let bin = directory.display();
        std::fs::write(
            &script,
            format!(
                "#!/bin/sh\ncat > /dev/null\n\
                 if [ -z \"$CLAUDE_CONFIG_DIR\" ]; then login=default; answer={bin}/default.json; \
                 else login=\"$CLAUDE_CONFIG_DIR\"; answer={bin}/second.json; fi\n\
                 echo \"$login\" >> \"$FAKE_CLAUDE_LOG\"\ncat \"$answer\"\n\
                 if grep -q '\"is_error\":true' \"$answer\"; then exit 1; fi\n"
            ),
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn fake_env(bin: &std::path::Path, log: &std::path::Path) -> HashMap<String, String> {
        HashMap::from([
            (
                "PATH".to_owned(),
                format!("{}:/bin:/usr/bin", bin.display()),
            ),
            ("FAKE_CLAUDE_LOG".to_owned(), log.display().to_string()),
        ])
    }

    fn ran(log: &std::path::Path) -> Vec<String> {
        let second = format!("{}/.claude-second", home().display());
        std::fs::read_to_string(log)
            .unwrap_or_default()
            .lines()
            .map(|line| {
                if line == second {
                    "second".to_owned()
                } else {
                    line.to_owned()
                }
            })
            .collect()
    }

    #[tokio::test]
    async fn a_limited_login_hands_the_run_to_the_other_and_is_held_until_its_reset() {
        let directory = tempfile::tempdir().unwrap();
        let (state, bin, work) = (
            directory.path().join("home"),
            directory.path().join("bin"),
            directory.path().join("work"),
        );
        for folder in [&state, &bin, &work] {
            std::fs::create_dir_all(folder).unwrap();
        }
        let log = directory.path().join("ran.log");
        // The default login hit its weekly limit; the second answers.
        let turned_away = json!({
            "is_error": true,
            "api_error_status": 429,
            "result": "You've hit your weekly limit · resets Jan 2, 2099, 5:30am (UTC)",
        });
        let healthy = json!({
            "is_error": false,
            "structured_output": {"outcome": "created"},
            "permission_denials": [
                {"tool_name": "Bash", "tool_input": {"command": "wat2do-sql -c 'SELECT 1'"}},
            ],
        });
        fake_claude(&bin, &turned_away, &healthy);
        let schema = json!({});

        for _ in 0..2 {
            let answered = run_agent_from(
                &state,
                "prompt",
                &work,
                agent(&schema, fake_env(&bin, &log)),
            )
            .await
            .unwrap();
            assert_eq!(
                Value::Object(answered.answer),
                json!({"outcome": "created"})
            );
            assert_eq!(answered.denied, ["Bash wat2do-sql"]);
        }
        // The second run went straight to the healthy login.
        assert_eq!(ran(&log), ["default", "second", "second"]);
        let file = state.join(".local/state/wat2do/claude-logins.json");
        let saved: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(
            saved,
            json!({"~/.claude": {"until": "2099-01-02T05:31:00Z", "why": "limited"}})
        );
        let runs = std::fs::read_dir(state.join(".local/state/wat2do/claude-runs"))
            .unwrap()
            .flatten()
            .map(|entry| std::fs::read_to_string(entry.path()).unwrap())
            .collect::<String>();
        let lines: Vec<Value> = runs
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(
            lines
                .iter()
                .map(|line| (
                    line["config_dir"].as_str().unwrap(),
                    line.get("limited").is_some()
                ))
                .collect::<Vec<_>>(),
            [
                ("default", true),
                ("~/.claude-second", false),
                ("~/.claude-second", false)
            ]
        );
    }

    #[tokio::test]
    async fn a_login_whose_time_ran_out_hands_the_run_to_the_other() {
        let directory = tempfile::tempdir().unwrap();
        let (state, bin, work) = (
            directory.path().join("home"),
            directory.path().join("bin"),
            directory.path().join("work"),
        );
        for folder in [&state, &bin, &work] {
            std::fs::create_dir_all(folder).unwrap();
        }
        let log = directory.path().join("ran.log");
        // What Claude Code printed on 2026-12-16 for an expired login.
        let expired = json!({
            "is_error": true,
            "api_error_status": null,
            "result": "Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again",
        });
        let healthy = json!({ "structured_output": { "ok": true } });
        fake_claude(&bin, &expired, &healthy);
        let schema = json!({});
        let answered = run_agent_from(
            &state,
            "prompt",
            &work,
            agent(&schema, fake_env(&bin, &log)),
        )
        .await
        .unwrap();
        assert_eq!(answered.answer.get("ok"), Some(&json!(true)));
        assert_eq!(ran(&log), ["default", "second"]);
    }

    #[tokio::test]
    async fn both_logins_limited_is_limited_and_a_logged_out_one_keeps_the_limit() {
        let directory = tempfile::tempdir().unwrap();
        let (state, bin, work) = (
            directory.path().join("home"),
            directory.path().join("bin"),
            directory.path().join("work"),
        );
        for folder in [&state, &bin, &work] {
            std::fs::create_dir_all(folder).unwrap();
        }
        let log = directory.path().join("ran.log");
        let soon = json!({
            "is_error": true,
            "api_error_status": 429,
            "result": "You've hit your 5-hour limit · resets Jan 2, 2099, 5am (UTC)",
        });
        // What Claude Code 2.1.333 printed on 2026-12-05 for a login with no credentials.
        let logged_out = json!({
            "is_error": true,
            "api_error_status": null,
            "result": "Not logged in · Please run /login",
        });
        fake_claude(&bin, &soon, &logged_out);
        let schema = json!({});
        let error = run_agent_from(
            &state,
            "prompt",
            &work,
            agent(&schema, fake_env(&bin, &log)),
        )
        .await
        .unwrap_err();
        let limited = error
            .downcast_ref::<Limited>()
            .expect("still a usage limit");
        assert_eq!(limited.resets_at, Some(at("2099-01-02T05:01:00Z")));
        assert_eq!(ran(&log), ["default", "second"]);
        let holds = read_holds(
            &state.join(".local/state/wat2do/claude-logins.json"),
            Utc::now(),
        );
        assert_eq!(holds.len(), 2);
        // Both held: one run, on the login whose hold ends first (the logged-out one's
        // hour), and it is still turned away.
        run_agent_from(
            &state,
            "prompt",
            &work,
            agent(&schema, fake_env(&bin, &log)),
        )
        .await
        .unwrap_err();
        assert_eq!(ran(&log), ["default", "second", "second"]);
    }

    #[test]
    fn login_order_prefers_the_configured_login_and_skips_held_ones() {
        let now = at("2026-11-07T09:00:00Z");
        let (soon, late) = (at("2026-11-07T09:05:00Z"), at("2026-11-09T09:00:00Z"));
        let held = |pairs: &[(&str, DateTime<Utc>)]| {
            pairs
                .iter()
                .map(|(login, until)| ((*login).to_owned(), *until))
                .collect::<HashMap<_, _>>()
        };
        assert_eq!(
            login_order("~/.claude", &held(&[]), now),
            ["~/.claude", "~/.claude-second"]
        );
        assert_eq!(
            login_order("~/.claude-second", &held(&[]), now),
            ["~/.claude-second", "~/.claude"]
        );
        assert_eq!(
            login_order("~/.claude", &held(&[("~/.claude", soon)]), now),
            ["~/.claude-second"]
        );
        assert_eq!(
            login_order(
                "~/.claude",
                &held(&[("~/.claude", late), ("~/.claude-second", soon)]),
                now
            ),
            ["~/.claude-second"]
        );
    }

    #[test]
    fn holds_end_at_the_reset_and_a_success_releases_them() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("state/claude-logins.json");
        let now = at("2026-11-07T09:00:00Z");
        let limited = Limited {
            agent: "Ingestion agent",
            message: String::new(),
            resets_at: None,
        };
        hold_login(&file, "~/.claude", &limited.into(), now);
        hold_login(
            &file,
            "~/.claude-second",
            &LoggedOut { agent: "x" }.into(),
            now,
        );
        let holds = read_holds(&file, now);
        assert_eq!(holds["~/.claude"], at("2026-11-07T10:00:00Z"));
        release_login(&file, "~/.claude");
        assert_eq!(
            read_holds(&file, now).into_keys().collect::<Vec<_>>(),
            ["~/.claude-second"]
        );
        assert!(read_holds(&file, at("2026-11-07T11:00:00Z")).is_empty());
        std::fs::write(&file, "not json").unwrap();
        assert!(read_holds(&file, now).is_empty());
    }
}
