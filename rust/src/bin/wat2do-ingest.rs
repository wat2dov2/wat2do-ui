//! `wat2do-ingest`: event and position ingestion through the database queue
//! `public.ingestion_items`.
//!
//! Notified Instagram posts join the queue when GitHub records them; `enqueue`
//! adds one by hand. `process` is the Mac's always-on processor, and
//! `scrape-directories` runs the Haiku directory agents; `install-schedule`
//! installs both as macOS LaunchAgents. `directory-dry-run` prints what one
//! directory source's agent would queue without writing anything; `read-discord` reads the
//! clubs' Discord announcements once. `label-dry-run` shows what the Sonnet
//! labeler would decide for recent (or chosen) events, and where it would put them on the map,
//! without writing anything. `career-labels` reads what the career tier has not labelled yet.
//! `source-checks` shows which sources are gone and what that hides, writing nothing.

use clap::{Parser, Subcommand};
use serde::Serialize;
use wat2do::ingestion::processor::process_queue;
use wat2do::ingestion::stop::Stop;
use wat2do::ingestion::{
    career_labels, directories, discord, items, labels, post_sweep, schedule, source_checks,
};

#[derive(Parser)]
#[command(about = "Turn queued sources into events and positions")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Stay running and turn queued sources into events and positions
    Process {
        /// Drain what is queued now, then exit
        #[arg(long)]
        once: bool,
    },
    /// Run the directory agents and queue what they find
    ScrapeDirectories {
        /// Run only these directory sources (by id) and no club directory
        #[arg(long = "source")]
        sources: Vec<i64>,
    },
    /// Read one directory source (registered or not) and print what it would queue or
    /// list, writing nothing; the agent's files stay in `--out`
    DirectoryDryRun {
        #[arg(long)]
        school: String,
        #[arg(long)]
        name: String,
        #[arg(long)]
        url: String,
        /// The other `directory_sources` columns of a source not registered yet, as JSON
        #[arg(long, default_value = "{}")]
        columns: String,
        #[arg(long)]
        out: std::path::PathBuf,
    },
    /// Read the clubs' Discord announcements our server follows once, as the processor does
    /// every few minutes, and queue what is new or changed
    ReadDiscord {
        /// Print what it would queue, writing nothing
        #[arg(long)]
        dry_run: bool,
    },
    /// Queue Instagram post URLs for one school
    Enqueue {
        #[arg(long)]
        school: String,
        #[arg(long = "url", required = true)]
        urls: Vec<String>,
    },
    /// Show queue counts
    Status,
    /// Show the post sweep's night pass plan (read only): school order, handles per tier
    /// and the estimated finish, for the window open now or the next one
    SweepNightPlan,
    /// Label the most recently listed events to come (or the `--event` ones) with the
    /// Sonnet labeler and print each one's labels now and Sonnet's, with where Sonnet's
    /// map location would be placed, writing nothing
    LabelDryRun {
        #[arg(long, default_value_t = 30)]
        limit: usize,
        /// Label these events (by id) instead, if still to come
        #[arg(long = "event")]
        events: Vec<i32>,
    },
    /// Label the events to come and open positions the career tier has not read as they are
    /// now, up to one run's worth (`controlbox/premium.json` `career_labels`; nothing while
    /// that is switched off)
    CareerLabels {
        /// Print what the next batch would get, switched on or off, writing nothing
        #[arg(long)]
        dry_run: bool,
        /// Keep the labels of a finished run instead, switched on or off: a file with one
        /// JSON object a line. Safe to repeat
        #[arg(long, conflicts_with = "dry_run")]
        load: Option<std::path::PathBuf>,
    },
    /// Show where the source checks stand, every source that is missing or gone, and what
    /// that hides or would hide, writing nothing
    SourceChecks {
        /// Also ask this many posts and this many pages whose turn it is next, and print
        /// what each answers; the posts count toward what Instagram lets this address read
        #[arg(long, default_value_t = 0)]
        ask: usize,
    },
    /// Install both macOS LaunchAgents
    InstallSchedule,
}

/// One line of JSON with sorted keys, as the Python script printed it.
fn print_json(value: &impl Serialize) -> anyhow::Result<()> {
    println!(
        "{}",
        wat2do::pyjson::dumps(&serde_json::to_value(value)?, None)
    );
    Ok(())
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    wat2do::install_tls();
    tracing_subscriber::fmt()
        .with_env_filter(
            // sqlx warns about every claim that waits on a row lock; only its errors matter.
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "warn,sqlx=error".into()),
        )
        .with_writer(std::io::stderr)
        .init();
    match Cli::parse().command {
        Command::Process { once } => {
            // Database connections are scarce; queries are short, so lanes share a few.
            let pool = wat2do::db::connect(6).await?;
            let stopping = Stop::default();
            let on_signal = stopping.clone();
            tokio::spawn(async move {
                let _ = tokio::signal::ctrl_c().await;
                on_signal.set();
            });
            print_json(&process_queue(pool, !once, stopping).await?)
        }
        Command::ScrapeDirectories { sources } => {
            let pool = wat2do::db::connect(4).await?;
            print_json(&directories::scrape_directories(&pool, &sources).await?)
        }
        Command::DirectoryDryRun {
            school,
            name,
            url,
            columns,
            out,
        } => {
            let pool = wat2do::db::connect(1).await?;
            let source = directories::Source {
                school,
                name,
                url,
                ..serde_json::from_str(&columns)?
            };
            println!(
                "{}",
                serde_json::to_string_pretty(&directories::dry_run(&pool, source, &out).await?)?
            );
            Ok(())
        }
        Command::ReadDiscord { dry_run: true } => {
            let pool = wat2do::db::connect_read_only(1).await?;
            println!(
                "{}",
                serde_json::to_string_pretty(&discord::dry_run(&pool).await?)?
            );
            Ok(())
        }
        Command::ReadDiscord { dry_run: false } => {
            let pool = wat2do::db::connect(1).await?;
            print_json(&discord::read_announcements(&pool).await?)
        }
        Command::Enqueue { school, urls } => {
            let pool = wat2do::db::connect(2).await?;
            let queued = items::queue_instagram(&pool, &urls, &school).await?;
            print_json(&serde_json::json!({ "queued": queued }))
        }
        Command::Status => {
            let pool = wat2do::db::connect(2).await?;
            print_json(&items::counts(&pool).await?)
        }
        Command::SweepNightPlan => {
            let pool = wat2do::db::connect(1).await?;
            let control = wat2do::controlbox::post_sweep();
            let night = control
                .night
                .as_ref()
                .ok_or_else(|| anyhow::anyhow!("post_sweep.json has no night pass"))?;
            let (start, end) = post_sweep::coming_night(night, chrono::Utc::now())
                .ok_or_else(|| anyhow::anyhow!("the night window could not be read"))?;
            let rows = post_sweep::night_plan(&pool, start).await?;
            let days: Vec<i64> = control
                .schedule
                .iter()
                .map(|tier| tier.newest_post_within_days)
                .collect();
            let names = post_sweep::night_tier_names(&days, night.unknown_after_tiers);
            let ramp = post_sweep::Ramp::night(&control, night);
            let rate = ramp.reads_per_minute(ramp.start_step);
            println!(
                "{}",
                post_sweep::night_plan_report(&rows, &names, start, end, rate, night.by_school)
            );
            Ok(())
        }
        Command::LabelDryRun { limit, events } => {
            let pool = wat2do::db::connect_read_only(2).await?;
            println!(
                "{}",
                serde_json::to_string_pretty(&labels::dry_run(&pool, &events, limit).await?)?
            );
            Ok(())
        }
        Command::CareerLabels {
            load: Some(file), ..
        } => {
            let pool = wat2do::db::connect(1).await?;
            print_json(&serde_json::to_value(
                career_labels::load(&pool, &file).await?,
            )?)
        }
        Command::CareerLabels { dry_run: true, .. } => {
            let pool = wat2do::db::connect_read_only(1).await?;
            println!(
                "{}",
                serde_json::to_string_pretty(&career_labels::dry_run(&pool).await?)?
            );
            Ok(())
        }
        Command::CareerLabels { dry_run: false, .. } => {
            let pool = wat2do::db::connect(2).await?;
            print_json(&serde_json::json!({
                "enabled": wat2do::controlbox::PREMIUM.career_labels.enabled,
                "labelled": career_labels::run_once(&pool).await?,
            }))
        }
        Command::SourceChecks { ask } => {
            let pool = wat2do::db::connect_read_only(1).await?;
            println!(
                "{}",
                serde_json::to_string_pretty(&source_checks::dry_run(&pool, ask).await?)?
            );
            Ok(())
        }
        Command::InstallSchedule => schedule::install_schedule(&schedule::launchctl()?),
    }
}
