//! `wat2do-instagram`: the daily Instagram carousels' background jobs.
//!
//! `curate` has Claude draft every school's carousel; `prepare-draft` claims one
//! school's ready draft for today and draws its slides, for the sitting agent
//! to post by hand in the Instagram app when it is that school's turn,
//! `record-post` records that post and `release-draft` hands back a prepared
//! draft never posted. While `post_through_api` is on, `publish-all` posts every
//! school's ready draft for today at once each morning instead (the sittings
//! then finish them), and `publish-draft` posts one school's (`ig post`);
//! `publish-batch` posts one batch the
//! API already claimed (the admin's Publish button starts it); `refresh-slide`
//! draws a posted carousel's slide again after a club corrected its event and
//! rebuilds the caption (the notification agent's `ig fix-slide`); `stats`
//! refreshes expiring tokens and reads every account's followers and posts;
//! `install-schedule` runs curate, and publish-all while it is on, daily through
//! macOS LaunchAgents that keep no logs (publish-all keeps its own).

use std::fs::OpenOptions;
use std::path::PathBuf;
use std::process::ExitCode;

use anyhow::Context;
use chrono::Utc;
use clap::{Parser, Subcommand};
use fs2::FileExt;
use serde_json::{Value, json};
use wat2do::api::routes::instagram_publishing::batches;
use wat2do::controlbox::INSTAGRAM_PUBLISHING;
use wat2do::instagram_publishing::meta::GRAPH_HOST;
use wat2do::instagram_publishing::publishing::{Prepared, Publisher};
use wat2do::instagram_publishing::selection::DraftSelection;
use wat2do::instagram_publishing::{
    curation, drafts, error_message, job_error, morning, quality, schedule, stats, temp_directory,
    tokens,
};

#[derive(Parser)]
#[command(about = "Draft, publish and measure the daily Instagram carousels")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Read every school's candidate packet without saving anything
    Candidates,
    /// Validate and save one account's editorial choices
    Save { selection_file: PathBuf },
    /// Have Claude draft every school's carousel for today
    Curate,
    /// Publish one school's ready draft for today
    PublishDraft { school: String },
    /// Publish every school's ready draft for today through the Graph API at
    /// once (the morning post), for the sittings to finish
    PublishAll {
        /// Only print which schools would post and why the others would not
        #[arg(long)]
        plan: bool,
    },
    /// Claim one school's ready draft for today and draw its slides, for the
    /// sitting agent to post by hand in the Instagram app
    PrepareDraft { school: String },
    /// Record the carousel posted by hand from a prepared draft (the JSON
    /// prepare-draft printed, saved to a file)
    RecordPost {
        prepared_file: PathBuf,
        /// The post's link, when known; else the newest carousel since preparing
        #[arg(long)]
        permalink: Option<String>,
    },
    /// Hand a prepared draft that was never posted back to review
    ReleaseDraft { batch_id: uuid::Uuid },
    /// Publish one batch the API claimed for publishing
    PublishBatch { batch_id: uuid::Uuid },
    /// Draw a posted carousel's slide for one event again and rebuild its caption
    RefreshSlide { batch_id: uuid::Uuid, event_id: i32 },
    /// Refresh expiring tokens, then read every account's followers and posts
    Stats,
    /// Validate and store the account_key=token lines of a private file
    ImportTokens { token_file: PathBuf },
    /// Run curate, and publish-all while drafts post through the API, daily
    /// through LaunchAgents
    InstallSchedule,
    /// Test the live curation prompt and draft audit against a fixed packet;
    /// rerun after every change to them or to the promotion rules
    QualityTest {
        /// How many times each run is repeated
        #[arg(long, default_value_t = 3)]
        runs: usize,
        /// Where the HTML report goes (default ~/Desktop/carousel-quality-test.html)
        #[arg(long)]
        out: Option<PathBuf>,
    },
}

/// One line of JSON with sorted keys, as the Python job printed it.
fn print_json(value: &Value) {
    println!("{}", wat2do::pyjson::dumps_sorted(value, None));
}

fn has(counts: &std::collections::BTreeMap<String, i64>, key: &str) -> bool {
    counts.get(key).is_some_and(|count| *count > 0)
}

/// Refuses to post a draft nobody published on the admin page while
/// `post_drafts_automatically` is off (Tony, 2026-12-24: he looks through the
/// events himself). The page's button runs `publish-batch`, which never asks.
fn drafts_post_themselves() -> anyhow::Result<()> {
    anyhow::ensure!(
        INSTAGRAM_PUBLISHING.post_drafts_automatically,
        "Drafts wait for a person: publish this one on the admin's Instagram page"
    );
    Ok(())
}

/// Refuses to post a draft through the Graph API by itself while the sittings
/// post in the Instagram app (`post_through_api` off; Tony, 2027-01-01: "I
/// prefer we use the emulator").
fn drafts_post_through_the_api() -> anyhow::Result<()> {
    drafts_post_themselves()?;
    anyhow::ensure!(
        INSTAGRAM_PUBLISHING.post_through_api,
        "Drafts go up in the Instagram app during each school's sitting \
         (post_through_api is off): prepare-draft claims one"
    );
    Ok(())
}

/// Curation and publishing take turns, so a publish run never misses a draft
/// that is still being written.
async fn carousel_lock() -> anyhow::Result<std::fs::File> {
    let path = temp_directory().join("wat2do-instagram-carousels.lock");
    tokio::task::spawn_blocking(move || {
        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .with_context(|| format!("could not open {}", path.display()))?;
        file.lock_exclusive()?;
        anyhow::Ok(file)
    })
    .await?
}

#[tokio::main]
async fn main() -> anyhow::Result<ExitCode> {
    wat2do::install_tls();
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,sqlx=error".into()),
        )
        .with_writer(std::io::stderr)
        .init();
    let command = Cli::parse().command;
    if let Command::InstallSchedule = command {
        schedule::install_schedule(&schedule::launchctl()?)?;
        return Ok(ExitCode::SUCCESS);
    }
    if let Command::QualityTest { runs, out } = &command {
        let out = out.clone().unwrap_or_else(|| {
            PathBuf::from(std::env::var("HOME").unwrap_or_default())
                .join("Desktop/carousel-quality-test.html")
        });
        let passed = quality::run_quality_test(*runs, &out).await?;
        println!("{} {}", if passed { "PASS" } else { "FAIL" }, out.display());
        return Ok(if passed {
            ExitCode::SUCCESS
        } else {
            ExitCode::FAILURE
        });
    }
    let settings = wat2do::settings::settings()?;
    let key = settings.instagram_token_encryption_key.as_str();
    let db = wat2do::db::connect(4).await?;
    let failed = match command {
        Command::InstallSchedule | Command::QualityTest { .. } => unreachable!("handled above"),
        Command::Candidates => {
            let packets = drafts::list_draft_candidates(&db, Utc::now()).await?;
            print_json(&packets.iter().map(drafts::Packet::to_json).collect());
            false
        }
        Command::Save { selection_file } => {
            let selection = DraftSelection::from_json(&std::fs::read_to_string(selection_file)?)?;
            let (outcome, batch_id) = drafts::save_review_draft(&db, &selection).await?;
            let batch = batches::get_batch(&db, batch_id).await.map_err(job_error)?;
            print_json(
                &json!({"outcome": outcome.as_str(), "batch": serde_json::to_value(batch)?}),
            );
            false
        }
        Command::Curate => {
            let _lock = carousel_lock().await?;
            let outcomes = curation::curate_all(&db).await?;
            print_json(&json!(outcomes));
            has(&outcomes, "failed")
        }
        Command::PublishDraft { school } => {
            // Like publish-batch: what happened is printed; a nonzero exit means a crash.
            drafts_post_through_the_api()?;
            let _lock = carousel_lock().await?;
            let storage = wat2do::storage::shared()?;
            let outcome = Publisher::new(&db, settings, storage)
                .publish_draft(&school, Utc::now())
                .await?;
            print_json(&outcome.to_json());
            false
        }
        Command::PublishAll { plan } => {
            // Taken only while listing: a draft still being written is waited
            // for, while each post's own claim keeps a sitting's or an admin's
            // post of the same draft from going up twice.
            if !plan {
                drafts_post_through_the_api()?;
            }
            let lock = carousel_lock().await?;
            let ready = morning::ready_drafts(&db, Utc::now()).await?;
            drop(lock);
            let storage = wat2do::storage::shared()?;
            let publisher = Publisher::new(&db, settings, storage);
            let rests = morning::AccountRests::read();
            let log = morning::log_path();
            let started = Utc::now();
            if !plan {
                morning::append(
                    &log,
                    &json!({"run": "started", "at": started, "drafts": ready.len()}),
                );
            }
            let lines = morning::publish_all(&publisher, ready, &rests, started, plan, &log).await;
            let failed = lines.iter().any(|line| {
                line["outcome"]["status"]
                    .as_str()
                    .is_some_and(|status| status == "failed" || status == "error")
            });
            if !plan {
                morning::append(
                    &log,
                    &json!({"run": "finished", "at": Utc::now(), "failed": failed}),
                );
            }
            print_json(&json!(lines));
            failed
        }
        Command::PrepareDraft { school } => {
            // Like publish-draft: what happened is printed; a nonzero exit means a crash.
            drafts_post_themselves()?;
            let _lock = carousel_lock().await?;
            let storage = wat2do::storage::shared()?;
            let outcome = Publisher::new(&db, settings, storage)
                .prepare_draft(&school, Utc::now())
                .await?;
            print_json(&outcome.to_json());
            false
        }
        Command::RecordPost {
            prepared_file,
            permalink,
        } => {
            let prepared: Prepared =
                serde_json::from_str(&std::fs::read_to_string(prepared_file)?)?;
            let storage = wat2do::storage::shared()?;
            let recorded = Publisher::new(&db, settings, storage)
                .record_post(&prepared, permalink.as_deref())
                .await;
            match recorded {
                Ok(permalink) => {
                    print_json(&json!({"status": "published", "permalink": permalink}));
                    false
                }
                Err(error) => {
                    print_json(&json!({"status": "error", "error": error_message(&error)}));
                    true
                }
            }
        }
        Command::ReleaseDraft { batch_id } => {
            let storage = wat2do::storage::shared()?;
            let released = Publisher::new(&db, settings, storage)
                .release(batch_id)
                .await?;
            print_json(&json!({"released": released, "batch_id": batch_id}));
            !released
        }
        Command::PublishBatch { batch_id } => {
            // A failed publish is recorded on the batch; a nonzero exit means a crash.
            let storage = wat2do::storage::shared()?;
            let status = Publisher::new(&db, settings, storage)
                .publish_batch(batch_id)
                .await?;
            print_json(&json!({"status": status}));
            false
        }
        Command::RefreshSlide { batch_id, event_id } => {
            let storage = wat2do::storage::shared()?;
            let refreshed = Publisher::new(&db, settings, storage)
                .refresh_slide(batch_id, event_id)
                .await?;
            print_json(&serde_json::to_value(refreshed)?);
            false
        }
        Command::Stats => {
            let now = Utc::now();
            let tokens = tokens::refresh_expiring_tokens(&db, key, GRAPH_HOST, now).await?;
            let accounts = stats::snapshot_accounts(&db, key, GRAPH_HOST, now).await?;
            print_json(&json!({"tokens": tokens, "accounts": accounts}));
            has(&tokens, "failed") || has(&accounts, "failed")
        }
        Command::ImportTokens { token_file } => {
            tokens::import_token_file(&db, key, &token_file).await?;
            false
        }
    };
    Ok(if failed {
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    })
}
