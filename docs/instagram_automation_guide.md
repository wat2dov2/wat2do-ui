# Instagram Automation Commands

The active collection path uses Instagram notifications on a physical Android phone running Automate.
Automate triggers the GitHub "Handle notification" workflow, which records each exact post URL in the notification ledger.
When Instagram collapses several posts into one digest, the GitHub processing job submits a high-priority job to the Mac's shared browser worker before recording notification media.
A database trigger adds each recorded post to `public.ingestion_items`, the ingestion queue.
An always-on launchd processor on the Mac, `wat2do-ingest process` (Rust, `rust/src/ingestion`), wakes on a Postgres notification from the queue, reads each new post logged out (no account, cookie or session ID), and then runs a Claude Haiku agent through `claude -p`, which follows `~/wat2do-data/prompts/ingestion/prompt.md` and writes events and positions itself through a database login scoped to those tables.
The Brave worker likes and natively reposts the original event posts selected in newly published Instagram carousels.
Digest expansion, manual profile listing, the follow crawl's Following reads, and engagement share two worker-owned tabs in one registered Brave window, with credentials remaining inside the browser.
Brave never opens individual posts for ingestion.

## Repair an existing poster or scraped video

New scraped videos are copied to owned S3 storage and played on event and position detail views, with their images retained as posters.
Previously processed posts remain deduplicated during ordinary scraping, so deploying video support does not redownload historical posts or rerun AI extraction.
Use the targeted media repair command for an existing event or position.
It uses the same S3 storage, limits, and rendition rules as new uploads.
Configure the intended database, the `STORAGE_*` media settings (endpoint, keys, bucket and public base URL), and discovery revalidation settings in the command's environment before applying a repair.

```sh
cd backend
python scripts/repair_stored_media.py image --event-id 29122
python scripts/repair_stored_media.py instagram-image --event-id 29122 --fetch
python scripts/repair_stored_media.py video --event-id 29122
```

All repair commands default to a preview and require exactly one `--event-id` or `--position-id`.
An image preview reads the owned asset and reports its dimensions and proposed rendition size without uploading or updating the database.
A missing Instagram poster or video preview without provider data reports the exact original post that must be retrieved.
Supply `--post-json /path/to/post.json` to reuse one exact-post provider object, or add `--fetch` to explicitly retrieve only that original post through the configured Apify adapter.
The provider lookup can incur its normal charge; the command never starts a broad scrape or AI extraction.

```sh
python scripts/repair_stored_media.py video --event-id 29122 --fetch
python scripts/repair_stored_media.py video --event-id 29122 --post-json /path/to/post.json --apply
python scripts/repair_stored_media.py image --position-id 123 --apply
```

Review the preview before adding `--apply`.
Missing Instagram poster repairs use the verified original post’s cover artwork and preserve any poster already saved on the event or position.
Downloaded event artwork is resized to the shared rendition width before the stored-image size limit is checked, so a large original does not silently lose its poster.
Video repairs verify the exact source post, skip an existing stored video, and refuse carousels whose original slide association cannot be proven.
Reports omit signed provider CDN query strings.
Image repairs write a new immutable URL instead of replacing a cached file in place.
Each update is conditional on the selected row retaining the original media reference, and successful updates refresh that school's discovery data.
Existing assets remain available to other references and cached pages.

## Android notification phone

Notifications come from a physical Android phone and from the Mac's Android emulator (below).
Log the phone's Instagram app into the school accounts being collected, keeping each device to three accounts or fewer and adding devices for more capacity.
Automate's Android `NotificationListenerService` flow observes each Instagram notification and sends a `new_instagram_post` repository dispatch to GitHub.
The dispatch carries the notification's recipient ID, push ID, push category, and Instagram action.
A collapsed `subscription_daily_digest` notification is forwarded unchanged so the workflow's Rust job (`wat2do-browser process-notification`, `rust/src/instagram_notifications/process_notification.rs`) remains the single owner of media materialization.
The repository and its Actions logs are public, and GitHub prints every `env:` value in each step's log.
So the workflow processes only `post` and `subscription_daily_digest` notifications, names any other run by its push category alone (a direct message's title is its sender), and never puts a payload in an `env:` block, a log line or an artifact: the processing step reads it from the event file (`$GITHUB_EVENT_PATH`) and hands it to the binary as `NOTIFICATION_JSON`.

### Emulator notifications

Instagram also pushes many of the school accounts' notifications to the Mac's Android emulator, where the worker keeps the accounts active.
The emulator records them in a local file and starts the workflow for each new post and daily digest, alongside the phones, and for each direct message, request, mention and comment (below).
`jobs/record_instagram_notifications.py run` (LaunchAgent `io.wat2do.notification-recorder`, installed with `install-schedule` from the runtime checkout) appends one JSON line per notification to `~/.local/state/wat2do/notification-log/notifications.jsonl`, rotated at `file_max_bytes` with `file_backup_count` old files kept (`controlbox/notification_recording.json`).
A line holds `recorded_at`, `posted_at`, `android_user`, `recipient_id`, `account` (the school's username once a notification has named it), Instagram's push `category`, the Android `channel` and every `extras` value that JSON can carry.
A direct message, recognized by its push category or channel (`direct_message_markers`), Android's message category or a conversation's style, keeps only its category, Android user, recipient and times, with `direct_message: true`; its sender, title and text never reach the file.
Group summaries only repeat the notifications under them and are skipped.

Each new notification whose push category is in `dispatch_push_categories` (`post`, `subscription_daily_digest`), and that carries a recipient and push ID, is sent through `gh api` as the phones' `new_instagram_post` repository dispatch to `github_repo` (`services/notification_dispatch.py`).
No check is made against the phones: the workflow records each recipient and push ID once, so a notification both devices send is processed once.
Each is sent once per recipient and push ID; one that cannot be sent waits in `dispatch.json` beside the log and is tried again, oldest first, `send_spacing_seconds` apart, after a pause that doubles from `retry_first_seconds` to `retry_longest_seconds`, and one GitHub refuses `refusals_before_drop` times is dropped.
A direct message is dispatched only to the notification agent, without its text (see "Direct messages, mentions and comments").

The listener is `NotificationReader.java` (`services/instagram_emulator`), a root `app_process` program that registers with Android's notification service as a system listener for every Android user at once; it never dismisses or opens a notification, never taps the emulator and never holds the emulator's lock.
Only running Android users get notifications. Stock Android keeps at most three users running, stopping the least recently used background user whenever the worker switches another to the front, and stops any background user after 30 minutes; with four users that left one stopped at every moment, and the churn stalled Android and had the worker restart the emulator many times a day.
So the emulator runs with `-writable-system` and a static overlay on its product partition (`services/instagram_emulator/users_overlay`, installed by `scripts/install_emulator_users_overlay.sh` under the emulator lock) sets `config_multiuserMaximumUsers` to 6 (the emulator's own limit is four), `config_multiuserMaxRunningUsers` to 6 and `config_backgroundUserScheduledStopTimeSecs` to -1, so every user stays running; `pm get-max-users` answers 6 and `dumpsys activity users` shows `mMaxRunningUsers:6`.
The overlay lives in the writable system's scratch space: an emulator booted without the flag, or a new AVD, needs the script run again.
As a safety net, every `start_users_every_seconds` the recorder still starts each Android user in `android_user_by_school` that has stopped with `am start-user -w`, in the background, never switched to the front; the pushes Instagram held back for it arrive within a minute or two.
A starting reader prints the notifications still showing, so each notification is written once per recipient and push ID (or Android's key and post time when no push started it), remembered in `state.json` for `remember_days`.
When the emulator restarts, as the worker has it do every morning, or adb goes away, the reader ends, and the recorder starts it again once the emulator has booted, waiting a pause that doubles from `reconnect_first_seconds` to `reconnect_longest_seconds`; a reader quiet for `quiet_restart_minutes` is started again too.
A lock (`recorder.lock`) keeps one recorder running, and its own status lines go to `recorder.log` in the same folder.
To watch it live: `tail -f ~/.local/state/wat2do/notification-log/notifications.jsonl | jq -c '{posted_at, account, category}'`.

## Shared Brave browser worker

Keep Brave running with the school accounts logged in and available under More > Switch accounts.
Open one Instagram tab for the worker to use as its primary tab.
The first registered Instagram tab is reserved for account switching and serialized likes/reposts.
Digest queries, manual profile listings and Following reads use the second tab only.
After a logout, the worker logs back in by clicking a saved wat2do profile on Instagram's logged-out page, `login_recovery_interval_seconds` after its last attempt, doubled for each other attempt within `login_recovery_backoff_window_seconds` and never more than `login_recovery_max_interval_seconds` (an attempt that only timed out in Brave does not count); there is no daily cap. A password prompt is answered with the account's Keychain password (`login_keychain_service`) and an emailed security code from `login_code_email`; a refused password or other challenge holds that account for a person, and the next attempt tries the other saved profiles. A school account missing from the switcher is logged in from the `login_from_school` account (or, when that one cannot log in today, from whichever account Brave shows) through Switch accounts, "Log into an Existing Account", at most once a day per account and `account_login_daily_limit` a day in all; a login counts only once its password is about to be entered. Failed Process Notifications runs are rerun every `notification_retry.json` `interval_minutes` once the worker can run them (`wat2do-browser retry-failed-notifications`).
When Brave holds no other saved account, Switch accounts opens a bare login form instead of the chooser, and the worker logs in through that form.
A missing `login_from_school` account is logged back in first, under the same limits.
The healthy worker maintains `parallel_tabs` Instagram tabs in that same window (two by default), including when the queue is empty.
It checks pool health on startup, before batches, and every `tab_health_interval_seconds` while idle.
It persists their exact tab IDs and recreates closed worker tabs inside their registered existing window, even if every worker tab was closed.
It adopts existing Instagram tabs from that registered window up to the configured total and closes surplus Instagram tabs under the human-authorized resize policy.
Tabs in other windows or moved to another site are preserved.
A closed primary is recreated at the beginning of the registered window rather than silently promoting a retrieval tab.
Viewport preparation first checks the exact tab in the background and leaves tab selection and window bounds untouched when its renderer is ready.
Cold or repaired tabs may initialize only while Brave and their registered window are already foreground, restoring the previous tab selection afterward without activating another app or window.
When foreground initialization is required, pending jobs remain queued during the maintenance pause; bring that window forward briefly, resume the worker, and explicitly retry any failed job after inspecting it.
Primary account and engagement preparation verifies the desktop layout before reading controls and widens only an already foreground registered window to `primary_minimum_viewport_width` when needed, including the difference between outer window bounds and the page viewport.
Logged-in identity comes from the visible Profile navigation control, including compact navigation, rather than a viewed organizer's avatar or its position on the screen.
Each viewport activation, single sample, and restoration is bounded by `viewport_warm_timeout_seconds`; page waits release the shared transport.
This initialization does not run on every steady-state retrieval.
Disabled action controls receive bounded readiness polling before a single guarded click, and completion polling tolerates temporary disabled states without toggling the action again.
Surplus closure first attempts request settlement; if cancellation cannot be confirmed, the worker closes that exact surplus document and verifies its tab ID is absent before continuing.
This closure never applies to a retained primary tab or substitutes for cancellation before account switching.
Pool maintenance never clears a recovery pause.
It pins that tab for each operation and fails if the tab closes or changes to another site.
It never launches Brave, creates a separate browser profile, or logs into an account.
An authorized human completes login, two-factor prompts, and security challenges.
In Brave, enable View > Developer > Allow JavaScript from Apple Events.
This permission lets the worker switch accounts, verify the active username and recipient, resolve notification digests, and operate visible post controls in the authenticated tab.
The installed worker also needs macOS Automation permission to control Brave Browser.
Its LaunchAgent runs the installed copy `~/.local/libexec/wat2do/wat2do-browser`, so macOS asks about `wat2do-browser`: approve the prompt on its first browser job, or enable its Brave Browser entry under System Settings > Privacy & Security > Automation, then resume the worker.
Until then the worker pauses with a message that says exactly this.
`install` replaces that copy only when the worker's own sources changed (`rust/browser-worker-sources.txt`), and each replaced copy needs this approval once; rebuilding the checkout for anything else keeps the approval.
`install` refuses a binary built from uncommitted sources or outside `~/wat2do-runtime`, and puts the previous binary back if the LaunchAgent could not be replaced.
The daily notification retry (`install-retry-schedule`, after `install`) runs the same copy, never replaces it, and shares that permission.
If the prompt times out, the worker pauses before further jobs; after granting permission, inspect the failed job, resume the worker, and explicitly retry that job.
Browser cookie values, including `sessionid` and CSRF values, never leave the browser.

The worker waits for account controls to load and retries once from the intended account’s public profile when page readiness or an account switch gets stuck.
If recovery fails, a notification fails before its media ledger entry is created and can be rerun.
Saved chooser labels may remain stale after an Instagram account rename.
`school_switcher_username_overrides` contains only those observed chooser labels; the current username and recipient must still match exactly after switching.
Every engagement action verifies both the intended account and post before clicking, then checks the resulting action state.
An already liked or reposted post is left in that state.
Native reposting requires an explicit readable active/inactive state on Instagram's own control.
If that control is absent or lacks a readable state, the job reports `unsupported` without clicking it or substituting a Story share.
Other ambiguous controls fail without an engagement click.

`backend/controlbox/instagram_browser.json` owns the browser deadlines, queue polling, source polling, action pacing, and enabled actions.
The persistent queue lives under `$XDG_STATE_HOME/wat2do/instagram-browser`, or `~/.local/state/wat2do/instagram-browser` when `XDG_STATE_HOME` is unset.
All notification callers and the worker must run as the same macOS user with the same state-directory configuration.
The CLI's global `--state-directory` option supports isolated diagnostics; changing it on the worker alone does not redirect notification clients to that queue.
The queue stores public identities, post URLs, actions, sanitized results, and scheduling state.
Do not delete its database to clear an error: that also removes deduplication history and the activation watermark.

The notification workflow runs the Rust binary `wat2do-browser`, built from the run's own checkout by `scripts/notification-binary.sh`.
The binary records the source it was built from: the committed files listed in `rust/browser-worker-sources.txt`, tests excluded.
Each runner keeps copies in its tool cache (`$RUNNER_TOOL_CACHE/wat2do-notification-<os>-<arch>/bin/<fingerprint>`), outside the disposable checkout; the Mac keeps the `binaries_to_keep` most recently used, so reruns of older commits reuse theirs, and Ubuntu runners restore theirs from the Actions cache by the same fingerprint.
The binary is built before the job reads any credential, and its third-party actions are pinned by commit.
When the source changed, the job builds it again (`cargo build --release --locked`, incremental in the runner's `rust-target` directory on the Mac) before processing anything.
A missing `cargo`, a failed build, too little free disk or a binary that still does not match the checkout fails the job loudly, before any media is recorded, so the notification can be rerun.
`backend/controlbox/notification_workflow.json` owns the disk reserve, the build cache's size cap (above it the cache is cleared and rebuilt), the build's parallelism and the build and processing deadlines.
The job reads `DATABASE_URL` from the Mac's `~/wat2do-data/config/backend.env` and masks it before use.

SQLite contention and temporary storage failures use the bounded storage controls in `instagram_browser.json`.
Optional diagnostic publication cannot invalidate a committed queue transition.
Storage recovery must preserve authentication holds, operator pauses, and uncertainty about engagement clicks.
The worker's operational log rotates within `worker_log_max_bytes` and `worker_log_backup_count`, including when it is supervised by launchd.
If log storage fails, one sanitized warning identifies the continuous failure episode without repeatedly dumping tracebacks into launchd's stderr log.
Keep scheduled tasks on the installed revision; never fast-forward or replace the live worker checkout during draft generation.
Code and runtime updates belong to maintenance with the existing installation and capture locks, an owned admission pause, no running jobs, and worker health readback.

Digest callers wait through the installer's temporary pause within their original deadline, including while its service restarts.
Other recovery and operator holds still return immediately for inspection.
The resume command preserves an active installation hold or a safety reason written after the operator's status read.

### Queue priority and school ordering

The worker checks the high-priority digest queue before every browser action.
A digest arriving during retrieval stops new retrieval claims and waits for active requests to settle.
The worker then prioritizes digests before resuming retrieval.
Public post/profile jobs run concurrently on the registered secondary tabs, leaving the primary tab reserved.
One independent worker heartbeat stays fresh throughout startup, pool maintenance, preparation, and continuous retrieval streams.
Digest jobs can run concurrently only for the same recipient and account; account switches and engagement remain serialized.
All pool tabs settle their pending requests before the primary tab switches accounts, and secondary tabs reload to verify the resulting identity before a digest query.
Manual profile listing comes after digests and before engagement; Following reads come last, one at a time.
No account switch or click is interrupted halfway through to start another job.
An exclusive browser lock covers each complete operation, and a separate worker lock prevents duplicate workers.
Every completion is conditional on the original running claim's attempt and start time.
Late successes, failures, and retry callbacks cannot overwrite a newer claim or release its admission holds.
Digest submissions return their receipt in the same transaction that admits the job.
Duplicate waiters share the original pending submission's expiry rather than extending its lifetime; completed results can still be reused.
An expired caller can cancel only its original pending submission, preserving a newer retry of the same digest.
The source collector runs separately so a slow database read does not hold up ready digest jobs.
Notification collection, publishing collection, and diagnostic publication fail independently, so one source failure cannot suppress the other queues.
Apple Event transport is serialized within each call deadline while asynchronous page requests remain parallel.
Native event execution has a separate short timeout, so a stalled command cannot consume every waiting tab's transport budget.
Native navigation is spaced through its own gate, which waits outside the transport lock so other tabs can read and settle.
Queries prove their terminal result and settled request state in one atomic browser read before returning; successful operations do not repeat cancellation through the busy transport.
Each query declares whether it only reads.
When the primary tab cannot confirm cancellation of its own read-only query (a digest or a post lookup), the worker abandons that request instead of pausing for a person, because a read cannot change anything and its late result lands in its own request object.
Beyond that, a digest or retrieval job never pauses the worker over an unconfirmed cancellation, wherever in the job it happens; the job fails and retries instead.
Uncertain sends, likes and reposts still pause the worker, as do logouts that need a person.
A like or repost whose page request cannot be cancelled in time (a busy Mac stalls Brave) pauses the worker only until every worker tab settles: the worker tries settling them again every `cancellation_confirm_retry_seconds`, resumes by itself once they do, and never replays the failed engagement.
A like or repost whose click may or may not have gone through ("engagement completion is uncertain" or "dispatch is uncertain") pauses the worker for `uncertain_engagement_hold_seconds`; then the worker settles its tabs the same way and resumes by itself, again without replaying the engagement.
Only idempotent reads, inventory, and cleanup retry within `bridge_retry_limit`; uncertain engagement clicks are never replayed.
Navigation uses the pinned tab's native URL setter, so blank or unresponsive page JavaScript cannot block the navigation needed to recover it.
Retrieval tabs open their actual post/profile targets before readiness checks; digest preparation uses the verified account's public profile instead of relying on a blank home feed.
Each retrieval reloads only its assigned target and verifies the batch account before publishing its result, so an unavailable first target cannot block unrelated slots.
Retrieval failures expose only fixed reason labels and valid HTTP status codes in diagnostics; response bodies and exception text stay inside the browser.
Primary initialization recovers a blank normal page through the existing public-profile bootstrap before checking the logged-in navigation identity.
Login, suspension, and challenge routes retain their recovery hold; loading documents wait within the same readiness deadline.
An unresponsive secondary read tab may be retired only by closing its exact registered document and verifying absence.
A failed secondary cleanup stops new claims and defers settlement to the batch coordinator after all active futures drain.
The coordinator confirms settlement or closes and verifies absence of that exact secondary document before repairing the slot and retrying within its read budget.
Confirmed authentication recovery errors retain their pause even if cleanup also fails.
Secondary cleanup uses `secondary_cleanup_timeout_seconds`, so one frozen read tab cannot hold every healthy slot for the primary cleanup deadline.
Primary engagement and account-switch uncertainty still require verified recovery.
Startup preserves an inspection pause for any interrupted real engagement; an interrupted read-only inspection does not create action uncertainty.
Fresh public-data refreshes receive a fresh retry budget, and safe automatic retries are requeued atomically without exposing a terminal failure to waiting callers.

Engagement work is grouped by school.
The worker stays with the selected school while it has eligible queued posts, then selects the oldest waiting post from another school.
One engagement job owns one school/account/post and performs the configured like and repost actions after a single navigation.
Notification digests take priority between posts.
Retrieval yields after an eligible engagement reaches `engagement_max_wait_seconds`, allowing likes/reposts to progress even with a continuous retrieval backlog.
Active requests settle before any account switch or engagement begins; no action is interrupted halfway through.
Failed or unsupported engagement jobs remain visible for operator inspection and are not automatically retried.
An uncertain native click or unverified completion also pauses further browser admission for inspection.
Conflicting repost states and action toolbars that borrow another post's permalink fail before clicking.
The durable queue’s `excluded_accounts` setting holds jobs for explicitly excluded school accounts across all job types without deleting or consuming them.
Profile listings respect the same exclusions.

### Notification posts and the ingestion queue

The notification workflow records exact post URLs in the production notification ledger.
A database trigger adds each post to `public.ingestion_items` with status `fetch`, keyed by its `https://www.instagram.com/p/<shortcode>/` URL, and marks the ledger row succeeded; the ledger is the notification's receipt.
A trigger on the queue sends a Postgres notification for every new or changed row, and the Mac's processor listens for them (`LISTEN ingestion_items`); it catches up on everything waiting whenever it starts or reconnects.
Its fetch lanes (`fetch_lanes` in `backend/controlbox/ingestion.json`) read each post's public page logged out with a browser-like TLS fingerprint and no cookies, then write the caption, owner, post time, coauthors, tagged users and media links onto the row and mark it `ready`.
A page with no post is read once more and then marked `gone`, which is how deleted posts are ignored.
A login wall, HTTP 429 or server error pauses every fetch lane for `fetch_block_pause_seconds`, twice as long after each further refusal in a row up to `fetch_block_longest_pause_seconds`; the row waits as long, and the try counts toward its attempts, since a login wall can also be one post's own.
Ready rows go to the Haiku agents; each row ends `done` or `not_event` and stays, so a post is never processed twice.
When Claude's usage limit turns an agent away (HTTP 429), or `agent_failure_streak` agent runs fail in a row, the row goes back without spending an attempt and every agent waits until the reset Claude names, or for `agent_pause_seconds`.

Queue a post by hand:

```sh
cd backend
cargo run --release --manifest-path ../rust/Cargo.toml --bin wat2do-ingest -- enqueue --school utsc --url https://www.instagram.com/p/SHORTCODE/
cargo run --release --manifest-path ../rust/Cargo.toml --bin wat2do-ingest -- status
```

`wat2do-browser retrieve --school <slug> --url <url>` accepts the same post URLs, and also a profile.
A profile needs the login to list, so the Brave worker lists at most `profile_post_limit` recent posts on its second tab and adds each one to the ingestion queue.
Use actual club handles rather than an illustrative profile URL.
`wat2do-browser retry --job-id <id>` lists an idle profile again.
Public profile listing reuses the currently logged-in account without switching to the school's account; digest expansion and engagement still require the exact intended school account.
A login, challenge or suspended-account page pauses browser work for human recovery.
Reload worker code only when its current job has finished, preserving the spool and pause state.

### Following reads for the follow crawl

`wat2do-browser following --school <slug> --crawl <id> --username <handle> [--user-id <id>] [--max-id <cursor>]` queues one page of an account's Following list, and `wat2do-browser status --job-id <id>` returns it; the follow crawl (below) is the only caller.
The worker reads the page on its second tab, as the account whose visit it is (`brave_visit_minutes` in `controlbox/instagram_account_guard.json`; the first tab switches to the next saved account through Switch accounts when a visit is over, and never logs one in by password), with the page's own `fetch` of `/api/v1/friendships/<user_id>/following/?count=<following_page_size>&max_id=<cursor>` and the web app's `x-ig-app-id` header, the request Instagram's own Following dialog makes.
Without a user ID it first looks the account up with `/api/v1/users/web_profile_info/?username=<handle>`, as profile listings do.
Only each listed account's username, display name, ID and privacy leave the tab, with the next page's cursor; a listed account without a valid name and ID is dropped and counted in the page's `invalid`.
Only a plain answer that the account is gone or private to this viewer (HTTP 404, "user not found", "not authorized to view user") makes a list `hidden`.
Following reads run one at a time, never more often than an hour divided by `following_requests_per_hour`, so the hour's reads are spread evenly: a list's next page also waits a random pause between `following_page_delay_min_seconds` and `following_page_delay_max_seconds` after the last read, and a new list one between `following_list_delay_min_seconds` and `following_list_delay_max_seconds` (`controlbox/instagram_browser.json`).
They read 50 accounts a page (the size the October prototype read safely), up to 1800 reads an hour per account, at least two seconds apart (raised from 60 to 900, then 1800, on 2026-11-11 at Tony's request; 868 of 868 reads succeeded in the hour before).
A refusal or login wall holds only these reads and backs off, and `wat2do-browser pause-following` stops them alone.
They skip the logged-out page check other batches make, so each read is one request to Instagram.
An HTTP 429, a login wall, a feedback or spam block, a failed status or any other 4xx on a Following read holds only Following reads, with the same doubling backoff as other holds, which only a success after a quiet recovery window resets; digests, listings and engagement go on, and a real logout still pauses everything through their own checks.
`wat2do-browser pause-following` stops Following reads alone (the crawl simply waits) and `resume-following` lets them run again; `status` shows `following.paused`, `held_until`, `reads_last_hour` and `visit` (the account Brave last read as, and since when).
A cancelled Following read stays cancelled: queueing the same page again returns it, and only `retry --job-id` reruns it.
`excluded_accounts` never holds a Following read, since it runs as no particular school's account; Brave never switches to an excluded account for one.
While the worker's Lightpanda lane serves any account, it reads these pages in those accounts' sessions beside Brave, each account at this pace (see Lightpanda sessions below).
Finished reads are deleted after `following_result_retention_seconds`, since each page carries a list of accounts the crawl takes within seconds.

### Eligible event posts

The collector reads the existing publishing batches, selected publish items, and each event's original `source_url` from the database.
Only fully published carousels qualify.
Draft selections, removed draft slides, unpublished batches, and non-Instagram source URLs do not enter the engagement queue.
It resolves the school's enabled publishing account and notification `recipient_id` from existing records, selecting public identity fields only and never loading or decrypting publishing tokens.
Missing or mismatched account configuration is skipped and checked again on a later poll.

The first collection saves its activation time locally.
Only carousels published at or after that time are eligible, so installation does not engage a historical backlog.
Activation is registered in the database once and restored if the local queue is recreated.
Later polls select only batches not delivered to the current queue generation, in deterministic timestamp/id pages from the original activation time.
This catches a batch whose final publication update arrives after another batch with a newer timestamp.
The selected original post URLs are frozen atomically in the database before the first enqueue, then saved locally.
Concurrent collectors use the same immutable selection; the delivery generation is acknowledged only after all local enqueues commit.
Recovered queues replay those saved sources even if the event's URL changes or its record is deleted.
Existing completed batches without a source receipt use their original local engagement jobs only when every selected source can be recovered faithfully; otherwise that batch is skipped for repair while other batches continue.
Queue deduplication by account and original post makes an interrupted collection safe to repeat.
Completed batches are acknowledged after all local enqueues commit, so their metadata is omitted from later cloud responses.
An interrupted acknowledgement reuses the local completion marker without reloading event items.
Apply the browser source delivery migration before installing this worker version; collection failures are surfaced until the required schema is available.

### Worker operations

Keep the Mac checkout's existing ignored `backend/.env` configured for the intended database environment, including `DATABASE_URL`.
In the commands below, `wat2do-browser` stands for `cargo run --release --quiet --manifest-path rust/Cargo.toml --bin wat2do-browser --`, run from the runtime checkout (`~/wat2do-runtime`).
Install the persistent worker, then check its heartbeat, queue counts by school/state, source collector status, and recent failures:

```sh
wat2do-browser install
wat2do-browser status
```

Run `install` again after moving the runtime checkout: it copies the new binary only when the worker's sources changed, then restarts the LaunchAgent.

The installed LaunchAgent is `io.wat2do.instagram-browser.worker`.
Its stdout and stderr logs are stored with the queue state.
Installation pauses admission and refuses replacement while jobs are running.
It flushes the replacement configuration before stopping the service and restores the previous configuration and service if replacement fails.
Replacement waits for launchd to finish unloading the previous service.
If service recovery remains uncertain, the previous configuration is preserved and browser processing stays paused for inspection.
Inspect service startup failures with:

```sh
launchctl print gui/$(id -u)/io.wat2do.instagram-browser.worker
```

For a foreground worker managed by the terminal instead of the installed service:

```sh
wat2do-browser worker
```

`worker --once` processes one bounded queued batch and does not collect source posts.
`worker --no-collect` runs the executor without periodic carousel collection.
The worker requires an already running Brave tab and a macOS user session.
It does not replace the Android notification dispatcher or GitHub runner.

Inspect a post's native controls through the queue without liking, saving, or reposting it:

```sh
wat2do-browser inspect \
  --school '<school_slug>' \
  --url '<original_instagram_post_url>'
wat2do-browser status --job-id '<job_id_from_inspect>'
```

Inspection still switches the browser to the school's account and navigates to the post.
The command returns queued job IDs immediately, so check each job's status after the worker has processed it.
Inspection uses one post job and checks all configured engagement actions without clicking.
Inspection jobs do not suppress later real engagement on the same post.

To collect eligible published selections immediately, run:

```sh
wat2do-browser sync
```

This only reads the database and appends work to the local queue.
A running worker can execute the resulting like and native repost jobs.
There is no manual command to enqueue live engagement for arbitrary posts.

Before manually logging into or fixing an account in the shared tab, pause new browser work and wait until `status` shows no running jobs:

```sh
wat2do-browser pause
wat2do-browser status
```

Pausing lets the current operation finish and prevents both digest and engagement jobs from starting.
Source polling can continue to append queued work while paused.
After resolving the account or browser issue, resume the worker:

```sh
wat2do-browser resume
```

After inspecting an uncertain action's browser state and job result, explicitly retry a failed, unsupported, or cancelled job:

```sh
wat2do-browser status --job-id '<job_id>'
wat2do-browser retry --job-id '<job_id>'
```

Retries inspect the current state before attempting an engagement click.
To remove a pending action from execution without deleting its deduplication record:

```sh
wat2do-browser cancel --job-id '<job_id>'
```

Cancellation does not interrupt an operation already running in the browser.

### Notification integration and rollout

CacheEntID workflows always target the single browser-capable Mac runner and wait when it is offline instead of falling back to Ubuntu.
Deploy the queued notification integration to the GitHub workflow's checkout and install the browser worker on the same Mac user before relying on priority scheduling.
The browser lock remains the same lock used by older direct-resolution workflows, so those versions still serialize with the worker during rollout.
Priority scheduling applies only once notification callers submit through the shared queue.
An older direct-resolution workflow waiting on the lock does not participate in queue priority.

The "Handle notification" workflow submits a collapsed digest to the shared worker's queued resolver automatically.

## Android phone setup

Install Instagram and Automate on the physical Android phone through Google Play.
An authorized human must complete Instagram login, two-factor prompts, security challenges, and Automate flow import.
Keep the phone to three accounts or fewer and do not add them to a shared Accounts Center.
Import the established Automate notification listener flow and grant Automate notification access when Android asks.
The flow dispatches each Instagram notification to the "Handle notification" workflow.

For each logged-in Instagram account, enable USB debugging, open the consolidated `All profiles you follow` screen on the phone, and run the existing bell configuration against the phone's serial from `adb devices`:

```sh
cd backend
python scripts/automate_bell_notifications.py --device '<adb_serial>'
```

`backend/scripts/setup_isolated_runners.sh` preserves existing runner registrations and checks their service installation.
It downloads into a private staging directory, validates the archive against the official release checksum, and reports partial setup as a repair error.
`backend/controlbox/runner_setup.json` owns the pinned runner release, command and download deadlines, retry limit, and diagnostic log retention.
Fresh installations receive those log controls in the runner's `.env` file.
Apply the same log controls to an existing runner's `.env` and restart its service only after its active workflow finishes.

The manual bell setup script uses `instagram_bell_setup.json` for command deadlines, UI waits, verification attempts, and the overall run deadline.
It uses the configured Android SDK path and requires an explicit device when multiple devices are connected.
Temporary UI dumps are isolated per call.
Repeated dump failures stop the run, and an account counts as successful only after the notification setting is verified as All.
Unconfirmed changes are reported as failures for inspection rather than retried through blind taps.

## Carousel draft selection and artwork

A daily Claude job owns event selection, carousel order, sticker choices, caption introduction, and cover copy.
`wat2do-instagram curate` (`rust/src/instagram_publishing`, binary `wat2do-instagram`) runs one Claude Code agent per school that has no draft for today, in parallel (`curation.rs`, prompt in `~/wat2do-data/prompts/instagram_publishing/curation_prompt.md`).
Each agent gets only Read access to a private folder holding the school's candidate packet and downscaled posters, and no application secrets.
Its structured answer is validated as a `DraftSelection` (`selection.rs`) and saved with `save_review_draft` (`drafts.rs`); a rejected answer is retried once with the reason.
Schools with no eligible events get an empty draft without an agent.
A packet holds only the events added since the account's last carousel, plus events their clubs asked for in our DMs; an event collected earlier never comes back to fill a carousel, so a school whose collection stops gets no carousel instead of recycled events.
Networking events are candidates like any other.
A carousel with fewer than `minimum_event_slides` (2) event slides is never posted: a sitting's `ig prepare`, the API's morning post and `ig post` all leave it in review, and the Publish button refuses it.
Its picks carry over to the next day's draft and lead it, until there are enough to post.
An event that has passed, or starts within `minimum_lead_hours`, is not carried over, and leaves a draft at the moment it is posted, together with the cover's line, which may name it.
The `wat2do-instagram candidates` and `wat2do-instagram save <selection.json>` commands remain for manual review.
Every registered school receives a candidate packet and may save a review draft, even before an Instagram publishing account is connected.
The school directory is the generation roster; connected account `enabled` controls publication only.
Unconnected drafts keep `instagram_user_id` null, never a fabricated account ID.
When an account is connected later, the publishing claim validates its credentials and binds the identity atomically before any media is uploaded.
Candidate packets expose `publishing_connected` so the agent can distinguish missing accounts from reauthorization failures without blocking editorial work.
There is no embedded OpenAI API call or GitHub draft-generation workflow.
The publishing controlbox retains artwork bounds, eligibility windows, publishing limits and the fixed sticker list (`sticker_labels`, by school language).
The service validates event IDs, distinct labels, capitalization, and text bounds before writing a draft.
Draft selection has no event-count quota, but it is selective.
It favors cool, exciting, high-status events students would brag about attending: formals, galas, parties, concerts, big shows, varsity games, trips, prestigious speakers or companies, and events with polished artwork.
It leaves out boring and low-status events, such as meetings, elections, study sessions, routine club meetings, generic workshops, information sessions, executive recruitment, bake sales and plainly promoted events, unless the event itself is clearly exciting.
Picks are ranked by status and energy first and artwork second, so the coolest, best-looking event is the first slide; never by date, club or packet order.
Review the actual poster before relying on artwork quality; an image URL alone is not evidence.
Clubs that asked not to be posted are rows in `public.instagram_excluded_clubs`, keyed by lowercase Instagram handle without `@`.
A sitting's `ig opt-out` adds a row when a club asks in our DMs; add one by hand when a club asks anywhere else.
Each candidate packet carries those handles as `excluded_clubs`, the curation prompt forbids picking their events, and the outro leaves them out.
The prompt also never picks religious or political events (causes, protests, vigils, strikes, Model UN, anything hosted by an activist, advocacy or partisan group), and the outro leaves out the Politics & Advocacy and Religion & Spirituality categories.
An admin can still add such an event to a draft by hand, so check before adding one manually.
Order retained events for engaging review, without filling slots or discarding good events to fit the publishing limit.
The publishing limits apply when the carousel is posted.

Sticker choices are saved in `instagram_publish_batches.sticker_selections` by event ID, so adding, removing or reordering a draft's events preserves them.
Migration `20261002010000_instagram_sticker_copy.sql` converts retired preset IDs into readable labels without changing published images.
Claude picks sticker labels only from the controlbox's fixed `sticker_labels` list for the school's language (given in `packet.json`), aiming for three to four distinct benefits or practical details per event; curation refuses any other label, so stickers stay consistent instead of reading as one-off AI copy. Admin edits in the carousel drawer are not limited to the list.
Prioritize price, included or explicitly free food, prizes, learning, networking and entry requirements over generic hype.
Use `Free Entry` as the default price label unless the event states a cost, as requested by the human; this editorial default does not change the event's stored price.
When an event sells tickets without giving a price, use neither entry label.
Use `Reg. Required` for required registration and capitalize each word, preserving acronyms.
Each label must fit at most two lines of twelve characters each; abbreviate naturally rather than inventing or truncating facts.
Do not invent perks to reach three stickers; record when the available event information supports fewer.
Avoid relative dates that become stale while a draft waits; nobody checks the copy again before the carousel goes up.
Events curation did not pick get their stickers from a separate Claude call when the daily curation ends, so one added by hand shows them in the preview as soon as the draft is saved.
A slide still without stickers gets them right before the carousel is drawn, from Claude or, when that call fails, from the event's price, food and registration.
The carousel then goes up by itself in its school's sitting; an admin can edit or publish it from the admin's Instagram page before that.

Cover copy must describe the events actually selected for that carousel.
Name two to four selected events or clearly identifiable activities using accurate titles, club names, subjects, companies or activity details where useful.
For a single-event carousel, describe that event specifically.
Use one or two compact sentences in the school's configured language, ideally 120-180 characters and never more than the 280-character cover limit.
Avoid umbrella copy such as “useful workshops,” “career exploration,” “creative breaks” or “campus connection” that obscures what the events are.
Do not repeat the headline, event count, school or date already rendered on the cover.
Each named highlight and perk must be supported by a selected event's title and full description, with selected event IDs recorded in the editorial evidence.

An events cover shows the number of the school's events added in the 24 hours before `window_end` (at least the carousel's size) over "NEW EVENTS TO EXPLORE", whatever the window; its look is fixed (Tony, 2026-12-05: "the cover shouldn't change at all").
Only the caption says the events were added since the window's first day.

An outro slide, headed "MORE NEW EVENTS" (Tony, 2026-12-24), follows the event slides in every carousel.
It lists the upcoming events from the batch's whole window from `window_start` (where the last posted carousel's window ended) to `window_end`, that did not get a slide of their own, soonest first.
It lays them out as a two-column grid of miniature event cards, each with the poster, club, title, date, time and location.
The grid holds ten cards; when there are more events, the last cell becomes a "+N more" card pointing to the school's site.
When there are none, the outro points to the school's site instead.
The admin drawer previews the outro from the batch's `other_events`, and a published batch keeps the posted image in `published_outro_url`.

When clubs recruited in the same window, the very last slide, after the outro, is headed "NEW CLUB POSITIONS" (Tony, 2026-12-24).
It uses the outro's grid with one card per recruiting post: the poster, the club's handle, the first roles, the last day to apply and how many more roles the post has.
A post's positions share its `source_url`, so they are one card; more than ten posts leave the last cell to a "+N clubs" card pointing to the school's positions page.
It lists the active positions added from `window_start` to `window_end`, so each post is shown once (`rust/src/api/routes/instagram_publishing/positions.rs`).
Only student clubs' posts count (`clubs.organizer_kind`), never those of a club in `instagram_excluded_clubs` or of a club with Politics & Advocacy or Religion & Spirituality among its categories.
A role with a deadline is listed only while that date is tomorrow or later in the school's zone when the carousel posts; the soonest deadline comes first and posts without one last.
With no such post there is no slide, and positions alone never make a carousel: the cover, its number, the caption and `minimum_event_slides` count events only.
The admin drawer previews the slide from the batch's `position_posts`, and a published batch keeps the posted image in `published_positions_url`.
A full carousel is eleven images: the cover, `maximum_event_slides` (eight) events, the outro and the positions.
The Graph API takes up to twenty (v25.0, tested 2026-12-24: twenty reached `FINISHED`, 21 were refused).
Meta's guide says twenty too, but its error list still has a refusal for more than ten (code 100, subcode 2207028).
So a carousel Instagram refuses with its positions slide is offered once more without it, in the same run and with new containers, since a child already used in another carousel container is refused.
It is never offered again when the first may be up (no answer, or trouble on Meta's side, once it was asked to publish) or when Meta refused the account itself (suspected spam, the daily limit, a restriction, the token).
A positions slide that cannot be drawn is left out the same way, and the morning post's line in `publish-all.jsonl` says why (`positions_left_out`).

The event artwork and cover share school colors and the translucent doodle field.
Event frames are inset on all four sides, and the former comment footer remains white with only the selected stickers.
The ten sticker silhouettes and ten colors double the former visual variety.
Similar labels share a silhouette and color across events, including registration, food and entry cost.
Other labels use their normalized text to choose a consistent style.
A compact staggered row fills the 130px white footer, with shuffled positions and varied tilt instead of a fixed two-left/two-right arrangement.
The event poster fills the card width using a centered crop, with space reserved below for stickers.
Preview and published images use the same deterministic layout.
Labels render as explicit padded lines within their silhouette.
The renderer no longer requests maps or club hiring data.

### Daily publishing schedule

Two switches in `backend/controlbox/instagram_publishing.json` decide how a draft goes up.
`post_drafts_automatically` is on (since 2027-01-01): every draft with at least `minimum_event_slides` events posts itself.
Off, nothing below posts by itself: an admin picks each school's events and presses Publish on the admin's Instagram page, and the school's sitting then finishes that carousel.
`post_through_api` is off (Tony, 2027-01-01: "I prefer we use the emulator"): each school's sitting posts its draft by hand in the Instagram app.
On, the LaunchAgent `io.wat2do.instagram.publish` runs `wat2do-instagram publish-all` at `publish_hour`:`publish_minute` (9:35 a.m. Toronto) and puts every ready draft up through the Graph API at once, and sittings post what it left with `ig post`.
To switch, edit the file in the runtime checkout, build `wat2do-instagram` and run `install-schedule` (next paragraph); the emulator worker restarts itself on the changed file between two visits.

The `io.wat2do.instagram.curate` LaunchAgent on the Mac mini runs `wat2do-instagram curate` daily at each of the `curation_hours`, at `curation_minute`, in `backend/controlbox/instagram_publishing.json` (9 a.m., then 11 a.m., 1 p.m. and 3 p.m. Toronto).
Install or update it with `cargo run --release --bin wat2do-instagram -- install-schedule` in `rust/` of the runtime checkout; the same command installs the 9:35 `io.wat2do.instagram.publish` LaunchAgent while both switches are on, and removes it otherwise.
It runs `cargo run --release` against the checkout that installed it, from its `backend/` folder (for `backend/.env`).

Posting happens in each school's daily sitting (`backend/services/instagram_sessions/sitting.py`, in which Claude also does everything after the post and drafts the DM replies): from `controlbox/instagram_sessions.json` `start_hour`:`start_minute` (9:30 a.m. Toronto, so the first carousel is up around 9:35) the emulator worker gives every school account with anything left to do a Claude sitting (a school with no draft and nothing to finish gets none), schools with a ready draft first, biggest wat2do audience first.
No sitting takes a draft while a curation run still writes and audits the day's drafts.
The sitting claims the draft with `ig prepare`, which runs `wat2do-instagram prepare-draft <school>`, posts it in the app and records the post with `ig record post` (`record-post`); `ig release` (`release-draft`) hands back one that never went up.
While another school still has a draft to post, a sitting only posts, with the place, club tags, song and caption set before Share; the like, GIF, story and repost follow in the school's later sitting, once every school's post is up.
A school whose post failed `sitting_attempts` times gets no more sittings that day: its draft stays in review, its picks carry over and the watchdog turns red.
A draft is claimed only while it is still `ready_for_review`, so admins have until that school's sitting to edit it or publish it by hand.
`prepare-draft` prints one JSON line: `none`, `too_few_events`, `skipped` with the claim's error, `failed` when a slide could not be drawn, or `prepared` with the caption and the slides.
Curation and posting share a file lock (`$TMPDIR/wat2do-instagram-carousels.lock`), so a post waits for a curation run that is still writing drafts.
A draft a later curation run saves goes up in its school's sitting too, unless the school has already had it that day.
The admin's Publish button claims the batch in the API, which then starts `wat2do-instagram publish-batch <id>` from the binary beside `wat2do-api` as a detached process; a process that cannot start or crashes marks the batch failed.
Posting draws each slide through the website's render route (`INSTAGRAM_SLIDE_RENDER_URL` and `INSTAGRAM_SLIDE_RENDER_SECRET`) and stores the JPEGs in media storage; the sitting then posts them in the app, and the Publish button and the morning post through the Graph API.
launchd runs a missed curation once the Mac wakes, and a skipped day is not lost: the next draft window starts at the last successful cutoff.
`curate` keeps no logs and exits non-zero when any school fails; each later run retries them, since it skips schools already drafted today.
The model, parallel agents, attempts, timeout and poster size are the `curation_*` controlbox settings.
The jobs use the checkout's production configuration without printing or persisting credentials.
They do not refresh tokens; the daily account stats run does (see below).

The `candidates` and `save` commands never select events themselves and never publish them.
Each selection JSON contains `account_key`, the candidate packet's timezone-aware `window_end`, `caption_intro`, `cover_body`, and ordered `picks` with `event_id` and `sticker_labels`.
Use an empty `picks` list when no eligible event meets the editorial quality bar, and record the exclusions.
The database's existing daily account key prevents replacing or duplicating an existing draft.
Readback uses the same service as the admin review page.
Failed or interrupted batches are reported for admin recovery and never treated as completed drafts.
Completed accounts and empty checkpoints are skipped on later runs.

### Music on published carousels

Instagram's API publishes a carousel without music, so the Mac adds a song from the Instagram app on the Android emulator after it is live.
Admins keep the song list in the Songs tab of the Instagram publishing admin page, typed loosely the way they would say it, such as "the weeknd after hours".
Publishing stores the live post's `permalink` and sets the batch's `music_status` to `pending`.
Right after its sitting posts a carousel, `ig finish` adds the song (`services/instagram_publishing/music.py` `finish`).
A carousel posted outside a sitting (the Publish button) brings its school's sitting forward in the emulator worker (`io.wat2do.instagram.worker`, `jobs/run_instagram_worker.py install-schedule`) while it is younger than `music_max_age_hours`, a failed try waiting `music_retry_minutes` before the next, up to `music_attempts` tries.
While a sitting is due, unfollows and follows already under way stop before their next profile.
A sitting whose account the app cannot switch to rests with its account and holds up nothing else.
The follow crawl (`services/instagram_follow/crawl.py`) runs around the clock in its own thread of the same process, restarted after `rest_seconds` if it ever stops, and never touches the emulator: it reads Following lists through the browser worker's Following reads (above), one read outstanding per school and as many schools at once as `wat2do-browser status` reports `following.readers` (Brave's one, and one per Lightpanda account that can read, up to `max_sessions`), checking on a waiting read `crawl_poll_seconds` after queueing it and doubling the gap up to `crawl_poll_max_seconds` (1 and 2 seconds since 2026-11-11, so each read is collected within about two seconds of finishing).
A school's crawl first reads the school account's own Following list to its end (by its `recipient_id`, or its name when that is unset); every public account it follows is a seed.
It then reads each seed's whole list, at most `crawl_list_page_limit` pages deep, until `crawl_miss_streak` seeds in a row add no new candidate, and an account whose follow failed is retried only after `follow_retry_hours`.
A public account the school does not follow and has no row for becomes a pending `crawl` candidate when its handle or name carries one of `school_names` as a word, or once `crawl_mutual_follow_threshold` of the school's followed clubs follow it; `found_via` names those clubs.
Handles and names split into words at dots, underscores, hyphens, spaces, apostrophes and digits, and words written apart may spell a name written as one ("Ted Rogers", "tedrogers"); only the school's slug and names of six letters or more may also start or end a run-together word (`utmmsa`, `laurieritalianclub`), so short names such as "mac", "dal", "otu" or "queen" match only a word of their own.
A private account is never a candidate: it is almost always a member, and the scorer cannot read it.
Sightings are kept across crawls in `~/.local/state/wat2do/instagram-follow-crawl/sightings.sqlite3` until the account becomes a candidate; each new crawl first forgets those no crawl has seen for `crawl_sighting_retention_days`.
The crawl never runs out: schools whose first crawl has not finished and all the others get every other read, the crawls under way of each taking turns before the school whose last crawl finished longest ago starts again, and every crawl starts over from the school's own Following list, so each school is crawled again in turn and clubs created since its last crawl are found.
Each crawl takes the school's seeds in a new random order, so a crawl that `crawl_miss_streak` ends early still reaches clubs the last one never did, and crawl after crawl covers them all.
A page that fails to read is read again, up to `crawl_seed_attempts` times, and never counts as a miss; a cancelled read gives its seed up (the school's own list rests the crawl instead); a Brave hold or pause only keeps the crawl waiting, and a read still waiting after `crawl_read_timeout_seconds` while Brave holds nothing rests that school's crawl, whose read is still collected, so the other schools go on.
Local state from an older crawler is finished and replaced by a fresh crawl on its next turn.
New candidates are scored in the background, one scoring run at a time.
`ig finish` opens the live post, likes it and reposts it, then edits it: More actions, Edit, Add audio.
On the first try only (`gif_comments`), it also comments a GIF: Haiku names a well-known movie or TV scene that fits the carousel's first event (`~/wat2do-data/prompts/instagram_publishing/gif_query_prompt.md`, null for none or for religious, political or grief events), the app searches GIPHY from the comment composer's GIF button, and Haiku looks at the numbered results (`gif_pick_prompt.md`) and picks a real movie or show clip or none. Tapping a result posts it at once, so nothing is tapped unless one was picked; a GIF failure never holds up the song.
Instagram's Repost label never changes and a second tap takes the repost back, so the job reads the check mark drawn inside the Repost icon from a screenshot and taps only when it is missing; the one-time "You reposted" note is closed.
It searches the songs in random order.
For each search, Claude Haiku (`music_model`, prompt in `~/wat2do-data/prompts/instagram_publishing/music_prompt.md`) reads the visible tracks and picks the one the admin meant, or none so the next song is tried.
The suggested clip is kept, the edit is saved with Done, and the batch records `added` with the track.
When Instagram has none of the songs the edit is discarded and the batch records `failed`.
An emulator error discards the edit and leaves the batch `pending`; it is tried again no sooner than `music_retry_minutes` later, until `music_attempts` runs out.
The admin drawer shows the outcome and links the live post.

The emulator is kept running by the `io.wat2do.instagram-emulator` LaunchAgent (`scripts/instagram_emulator.py install-schedule`), which boots the virtual device in `controlbox/instagram_emulator.json` whenever adb cannot see it.
It also stops the emulator, to boot it again, once Android has answered no `adb shell` command for `unresponsive_restart_seconds`: after long uptimes Android hangs while adb still lists the device, and on 2026-11-18 that left it hung from 06:30 to 19:50 with no notification, carousel song or story getting through.
It restarts it too, holding the emulator's lock so no job is cut off mid-step, once qemu has used at least `spin_excess_cpu_percent` more of the Mac's CPU (100 is one core) than Android used of its own, with Android at most `spin_guest_cpu_percent`, for `spin_restart_seconds` straight; a healthy qemu uses about what Android does, so the gap catches even one stuck render thread.
It restarts it the same way once qemu's memory footprint (resident plus compressed) reaches `memory_restart_gigabytes`, since qemu leaks memory with `-gpu host`.
Each of these restarts, and the emulator worker's own (the daily reclaim below and failed switches), holds the lock until the new Android reaches Instagram, at most `boot_network_wait_seconds` after its boot (mobile data and Wi-Fi turned on halfway), and restarts it again, at most `boot_network_restarts` times, when it has not, since a boot can come back with no network interface at all (2026-12-09, twice after a memory restart); all of them go through `restart_until_online` in `services/instagram_emulator/device.py`, which logs each one in `~/.local/state/wat2do/instagram-emulator-restarts.log`.
With `-gpu host`, qemu's render threads can get stuck spinning in `EglContext::~EglContext` (libgfxstream_backend): on 2026-11-25 qemu ran at 480-630% for about 9 hours while Android sat mostly idle, and the Mac throttled itself for heat.
qemu's CPU is its cumulative CPU time from `ps`, and Android's comes from its `/proc/stat`, both sampled at every check; a busy Android (booting, playing video) explains a busy qemu and never counts.
A stop sends the console's `emu kill` and kills qemu outright if it has not exited `stop_wait_seconds` later, since the console can answer OK while qemu keeps running; qemu is found by its virtual device and port, so one started by hand is watched and stopped too.
Every restart, the worker's or this one, is logged with its reason in `~/.local/state/wat2do/instagram-emulator-restarts.log`.
Every job that drives the emulator holds its lock (`exclusive()` in `services/instagram_emulator/device.py`), so a story repost and a music edit never tap at once.
Screens are read by `ScreenReader.java`, which is `uiautomator dump` kept running: `uiautomator dump` starts a Java runtime and connects to Android's accessibility service on every read (about 2.5 s), while the reader connects once per hold and prints the same XML for the same active window in a few hundredths of a second.
It reads once the screen has gone `screen_settle_milliseconds` without a change, but a screen that never settles, such as a playing video, is read as it is after `screen_settle_wait_seconds`.
Every tap, swipe and Back waits a random pause between `step_delay_min_seconds` and `step_delay_max_seconds`; a tap on a control that is yet to show takes its pause before the screen is read, so the screen settles during the pause and the control is tapped where it ended up.
A wait for something to show (a post, search results, a confirmation) reads the screen every half second until it does, at most `screen_wait_seconds`, and answers any dialog covering the app on the way.
A step that fails starts Instagram afresh on that Android user (`am force-stop`) before the next one: a sheet it left open, such as a profile's notification bell, covers every link opened after it, and the app reopens on the same account.
`pm unstop` follows, since a force stop also leaves the app in Android's stopped state, getting nothing in the background (broadcasts, alarms, scheduled jobs, pushes) until it is opened again.
After switching Android users, the worker waits until one of that user's own windows has the focus and can be read, at most `user_switch_wait_seconds`: for about a dozen seconds Android's switching screen and then a blank one hold the display, nothing can be read, and a link opened then lands late.
`failures_before_rest` profiles failing in a row (`controlbox/instagram_follow.json`) end a visit's follows, and that account's follows rest for `rest_seconds` (as `failures_before_rest` failed Following reads in a row rest that school's crawl); a school account follows at most `follows_per_account_per_day` accounts a day and `follows_per_account_per_hour` within any hour, and its follows are due again only once the hour has room for a whole visit (`follows_per_visit`), so the worker never switches accounts for a follow or two.
A visit that fails outright, such as while the emulator restarts, is tried again after `idle_seconds`, and the worker keeps running.
The worker copies the committed `screen-reader.jar` to the device when a reader starts; after changing the Java source, rebuild it with `python scripts/build_emulator_jars.py`, which rebuilds every jar whose source changed (a JDK and the Android SDK's android-35 platform; the pinned d8 is downloaded and checked), and a test fails while the jar lags its source.
The reader stops when the hold ends, so the accessibility service is connected only while a job drives the app.
The virtual device runs the Google APIs system image, not the Play Store one, so adb can act as root; the Play Store and unused Google apps are disabled on every Android user so nothing updates or downloads in the background. Instagram needs Android's notification permission on every user (`adb shell pm grant --user <id> com.instagram.android android.permission.POST_NOTIFICATIONS`); without it, setting a profile's posts to All opens a "push notifications are off" dialog over the bell.
Its data partition is 10 GB, and Instagram never trims its own image cache, camera effects or downloaded models.
Once a day, on the emulator worker's first visit after `reclaim_hour` (8 a.m., before the morning's carousels publish), `reclaim_data()` stops Instagram on each Android user and deletes the folders in `instagram_cache_paths` as root; the controlbox refuses paths that hold its login, databases or settings, so no account is logged out.
It then takes the app out of the stopped state the force stop leaves (`pm unstop`), and it never clears another app's data: clearing Google Play services on users 10-12 dropped their device and push registration.
It then restarts the emulator, holding the lock until the new Android reaches Instagram like every restart, and long follow steps stop for it as they do for a song.
A device moved to another system image keeps its data only if the emulator's rebuilt data files are replaced with the old ones before the second boot; do it on a copy (`cp -c` clones the AVD for free) and keep the original until every account is confirmed.

### Account stats and token refresh

The Mac mini's `io.wat2do.instagram-account-stats` launchd timer (`infra/mac-mini`) runs the deployed release's `wat2do-instagram stats` daily at 6:00 a.m. Toronto.
It reads `INSTAGRAM_TOKEN_ENCRYPTION_KEY` from the production settings in `~/wat2do-data/config/backend.env`, so it is also where expiring tokens are refreshed (`rust/src/instagram_publishing/tokens.rs`), before the stats are read.
A token a person generated is stored with `wat2do-instagram import-tokens <file>`, whose leading lines are `account_key=token`.
It then reads every account with a working token through the Graph API, using only `instagram_business_basic`: followers, follows and post counts, the bio and first profile link, plus the newest `stats_media_limit` posts with their like and comment counts.
`instagram_account_snapshots` keeps one row per account per day, and `instagram_account_media` holds each account's newest posts, replaced on every run.
Reach, views, saves and shares need the `instagram_business_manage_insights` permission, which the stored tokens were not granted.
The admin's Social accounts page shows every account at once, with its bio and profile link as last read, `stats_history_days` of follower history and the song the emulator added to each carousel wat2do published.
The Graph API returns only an account's first profile link, so the other links in its bio (each school's Add your club, Submit an event and Submit a position pages) are checked on the profile itself.
It also flags each account whose school has received no Instagram notification for over 36 hours (`QUIET_NOTIFICATION_HOURS` in `frontend/src/features/admin/lib/socialAccounts.ts`), or never one, with a badge showing when the last one arrived, and counts them in the page header.
Such an account's phone has stopped sending notifications, so nothing new is collected for that school until a person fixes the phone.
One account's failure never stops the others, but it fails the run, which posts to Discord.

### Browser worker diagnostics

App Diagnostics has a Browser worker tab for structured queue, execution, completion, failure, pause, and resume events.
Events are persisted in the local queue before the background collector forwards them to the existing `automate_logs` table.
Safe read retries retain their failure reason in a retrying event while clearing the pending job's error fields.
Failed uploads remain local for the next collector pass, without holding the browser lock during network writes.
The admin-only log endpoint filters these events by `sender_id=instagram-browser-worker`.
Both diagnostics log tabs load once and update only when the admin clicks Refresh logs.
The worker forwards events on its existing source collection interval.
Production retains logs for seven days under the existing log retention policy.
Only allowlisted job metadata is sent; raw worker output, notification payloads, cookies, and credentials are excluded.
Existing local job history is not backfilled; lifecycle events begin when the updated worker runs.

## Direct messages, mentions and comments: the notification agent

Each direct message, message request, story mention and comment a school account gets is handled as it arrives, by one Claude session per notification (Tony's design, 2026-11-25).
The emulator's recorder sends each new notification whose push category is in `agent_push_categories` (`controlbox/notification_recording.json`) as an `instagram_interaction` repository dispatch whose payload is only `category`, `account` (the school account), `sender` (Android's title for it: the sender's display name) and `received_at`.
Reactions, likes, follows, notes and Instagram's own promotions are not dispatched.
The phones' Automate flow forwards DMs too, as `new_instagram_post`; the workflow's `route` job ends those with a notice naming only the category, as before.

The "Handle notification" workflow (`.github/workflows/handle-notification.yml`) names such a run `Handle <category> - <account>` and gives it to its `handle` job on the Mac's emulator runner (`wat2do-scraper-2`, label `wat2do-macmini-emulator`).
That runner takes one run at a time, so a burst of notifications queues on GitHub; a concurrency group would keep only the newest waiting run and cancel the others.
The job pipes the dispatch from the event file into `backend/jobs/handle_instagram_notification.py run` in `~/wat2do-runtime/backend`, so the sender never enters `env:` or the log, and the job prints only the case letter, the move names and whether it replied or claimed.

The handler (`backend/services/instagram_sessions/notification.py`):

1. Does nothing when `controlbox/instagram_dms.json` `agent_enabled` is false (the kill switch), when `agent_schools` names schools and this is not one, or while the account rests after a challenge (`~/.local/state/wat2do/notification-agent/paused.json`).
2. Waits for the emulator's lock behind the worker (the worker's follows stop between profiles while a run waits), switches the app to the account and runs Claude Code with its prompt, read afresh each run from the Mac's local `~/wat2do-data/prompts/instagram_sessions/notification_prompt.md` (never in the repository), on the sittings' model and second Claude login, at most `notification_timeout_minutes`.
3. Keeps the full report (case, moves, reply text, problems) in `~/.local/state/wat2do/notification-agent/<date>.jsonl`, owner-only.

Claude reads the thread on the emulator with `ig read` and picks one case: a repost request with the post (`ig boost`, a short `ig reply`, then `ig claim`), a repost request without it (asks for the post), a carousel request (`ig feature`), a correction (`ig correction`), an opt-out (`ig opt-out`, `ig mute`, one acknowledgement), thanks or a reaction (`ig heart`), a real question, an event already over, a partnership (points to `contact_email`), a group-only or niche event (a polite no), or nothing for every trap.
It boosts and features only what any student at the school could attend or use, and features only events with broad appeal.

The moves keep it safe whatever Claude decides:

- Every move that types or taps in a thread opens it afresh from the inbox and checks its header shows that thread (`direct.require_thread`), and refuses otherwise.
- A thread whose sender is in `public.instagram_excluded_clubs`, or whose messages ask us to stop, take something down or ask first, gets nothing but the opt-out and its one acknowledgement.
- A reply only while their newest message is newer than ours, at most `replies_per_thread_per_day` per thread a day; one heart per thread within `thread_repeat_hours`; each post boosted once; at most `replies_per_account_per_day`, `boosts_per_account_per_day` and `hearts_per_account_per_day` per account a day.
- Every move others can see waits a random `send_wait_min_seconds` to `send_wait_max_seconds`, and text is typed one character at a time and confirmed in the composer before Send. Whatever the composer held before is cleared, never sent.
- A reply is plain ASCII up to `reply_max_characters`, with no tag, no link outside wat2do.io, no email but `contact_email` and no long number.
- After each move, a challenge, an action limit or a login screen stops it and rests the account's notification handling for `challenge_pause_hours`.
- Every move logs its times and outcome, never a message's text, to `~/.local/state/wat2do/instagram-sittings/<date>.jsonl`.

`ig boost` and `ig feature` act only on a post they shared in the thread with its owner readable; both request a carousel spot (`events.carousel_requested_at`, or the post queued in `public.ingestion_items` with the request).
`ig correction` queues what the club wrote since our last message as a ready `dm` row in `public.ingestion_items`; the ingestion agent corrects only the listings it clearly refers to.
`ig opt-out` adds the sender to `public.instagram_excluded_clubs`, and `ig mute` sets our notifications of their posts, stories and reels to Off.
`ig claim` sends the club's own claim-link message; its link is never printed or logged, and `ig read` shows every claim link as `[claim link]`.
When Instagram has limited an account's messages, its threads show "You can't send messages at this time" where the composer would be, and `ig read` refuses them.

Comments on our posts are liked whatever they say but clear spam, scams, hate or anything aimed at our account, and a genuine one is pinned; Instagram keeps at most three pinned comments on a post, so `ig pin-comment` refuses a fourth before tapping anything, and no comment is ever replied to.
A correction is fixed: `ig find-event` lists the sender's club's events and the posted carousels each is on, `ig fix-event` changes only what they said was wrong through `update_event_with_occurrences` and refreshes the feeds, and `wat2do-instagram refresh-slide <batch> <event>` redraws that slide and rebuilds the caption.

The end-to-end test runs on the hidden test school `testu` (account `angrygooseinuw`): `.venv/bin/python scripts/notification_harness.py` from `backend/` has our own accounts on the same Android user message the test account in every scenario (a repost with and without the post, a feature, a niche or group-only event, a correction, opt-outs, thanks, a question, a passed event, a partnership, prompt injection, fake Meta staff, a burst, an answered thread, a stale draft and another thread left open), lets the real recorder, workflow and handler run, and checks each thread on the emulator; the report goes to `~/Desktop/notification-agent-test.html`.
It runs only while `agent_enabled` is on and `agent_schools` lets `testu` in.

To try a prompt change without touching the phone, run the dry run over recorded threads (one JSON line per school, as an inbox read writes them):
`.venv/bin/python jobs/handle_instagram_notification.py dry-run <threads.jsonl> --out <decisions.jsonl>` from `backend/`.
Its moves read the recording, apply the same refusals and only say what they would do; the decisions file holds the replies, so keep it local.

The daily sitting does no direct messages.

## Lightpanda sessions: digests and Following reads

Lightpanda is a light headless browser (about 250 MB per session instead of Brave's 1.4 GB, with no window, AppleScript or Automation approval).
Each school account logged in to it has its own owner-only cookie jar in `~/.local/state/wat2do/instagram-browser/lightpanda/<account>.json` and its own `lightpanda serve` process, driven over CDP on an owner-only Unix socket (`rust/src/lightpanda`).
At most `max_sessions` (`controlbox/instagram_lightpanda.json`) of these processes run on the Mac at once, across the worker and any `wat2do-lightpanda` command, and no two ever drive the same account (lock files in the jars' `locks/` directory).

### The worker's lane

The `wat2do-browser` worker runs a Lightpanda lane in its own thread (`rust/src/lightpanda/lane.rs`), beside Brave and untouched by Brave's pauses and holds.
It serves every account whose jar holds a login, unless that account is paused for a person (`lightpanda_paused:<account>`), in `excluded_accounts`, or held:

- With `controlbox/instagram_digest.json` `digest_engine` `"lightpanda"`, a digest for a served account is read in that account's own session, with the same query, paging, checks and `maximum_pages` as Brave. Every other digest (an account not logged in to Lightpanda, or not served right now) is read in Brave as before, switching accounts as usual. With `"brave"` (the setting today, while the lane serves the follow crawl first), Brave reads every digest; switching is a one-value change.
- A lane digest gets `lane_digest_timeout_seconds` in all, opening its session included, and Brave takes any lane digest left waiting `lane_digest_wait_seconds`, so a digest always leaves Brave time within the workflow's 300 s wait. A Following read gets `lane_following_timeout_seconds`, so a stuck one never holds its account's digests for long.
- Following reads with a known list owner ID go to whichever served account is free, each account at its own pace: at most `following_requests_per_hour` reads an hour and the same page and list pauses as Brave (`controlbox/instagram_browser.json`). Brave reads beside the lane, and alone takes the few reads whose owner must first be looked up by name, which Instagram answers only to a full browser.

The lane says what it serves in the worker's `lightpanda_lane` setting with a heartbeat; once that heartbeat is `lane_stale_seconds` old (the worker stopped, or the lane failed), Brave takes everything back.
The jobs it is running are listed in `lightpanda_jobs`: Brave's queue recovery (after a storage hiccup) leaves them to the lane while its heartbeat is fresh, and the worker forgets an earlier lane at start, so its reads are recovered then.
The lane's reads pace and hold only their own accounts (`lightpanda_account:<account>`), never Brave's Following pauses or backoff.
A session stays open while its account has work and closes after `session_idle_seconds` without a job or once `session_max_seconds` old; a waiting digest closes the longest-idle session to make room.
A 429, a login wall or any other refusal on an account's read holds that account alone, starting at `rate_limit_backoff_seconds` and doubling while it repeats, up to `rate_limit_max_backoff_seconds`.
A digest the lane cannot read holds its account the same way and goes back to Brave without spending an attempt.
When Instagram ends a session's login (its `sessionid` cookie is gone), the jar forgets the login, the account drops out of the lane, and the ramp below logs it in again.
`wat2do-browser status` shows the lane (`lightpanda.lane`, `lightpanda.held_until`) and `following.readers`, the number of Following reads that can run at once, which the follow crawl reads to decide how many schools to crawl at a time.

### Logins and the ramp

A login types the account's Keychain password (`instagram_browser.json` `login_keychain_service`) and, when Instagram asks, the code it emailed to `login_code_email`.
It spends the account's login for the day from the budget Brave uses (`account_login_daily_limit`, one per account a day, kept in the worker's `jobs.sqlite3`), and a first login, a new device to Instagram, also spends one of `new_login_daily_limit` places a day.
Each login's budget check and its record happen in one queue transaction, since the worker's Brave, its lane and `wat2do-lightpanda` all reserve from the same budget.
From the first keystroke of the password on, the login counts as sent: any failure, a wrong password, a security check or a page the login does not recognise pauses the account (`lightpanda_paused:<account>`) until a person runs `resume`; nothing is retried blindly.
The lane logs one more account in at most every `ramp_interval_minutes` (its next turn is kept in `lightpanda_ramp_at`, so a restart never brings it forward), and only while more than `ramp_reserved_logins` of the day's logins are left, so Brave's own relogins always have some: accounts whose Lightpanda login Instagram ended first, then the accounts with the most digests in the last `ramp_lookback_days`, then `ramp_last_accounts` in their listed order.
An account whose login could not even be tried (no Keychain password, no login form) is skipped for a day.

### Commands

```bash
cd backend
cargo run --release --manifest-path ../rust/Cargo.toml --bin wat2do-lightpanda -- install
cargo run --release --manifest-path ../rust/Cargo.toml --bin wat2do-lightpanda -- ramp
cargo run --release --manifest-path ../rust/Cargo.toml --bin wat2do-lightpanda -- login --account wat2do.<school>
cargo run --release --manifest-path ../rust/Cargo.toml --bin wat2do-lightpanda -- resume --account wat2do.<school>
cargo run --release --manifest-path ../rust/Cargo.toml --bin wat2do-lightpanda -- shadow [--hours 96]
cargo run --release --manifest-path ../rust/Cargo.toml --bin wat2do-lightpanda -- following --account wat2do.<school> --username <handle> --user-id <id>
```

`install` puts the release pinned in `controlbox/instagram_lightpanda.json` at `~/.local/libexec/wat2do/lightpanda` and creates the jars' directory; the lane starts once both are there, and every command refuses a binary whose version differs from the pin.
`ramp` lists the accounts logged in and the order the worker logs the rest in, and `login` logs one in by hand within the same budget.
`shadow` reads the worker's recent succeeded digest jobs read-only, replays the newest `shadow_jobs_per_account` per account (within `shadow_lookback_hours`, or `--hours`) one account at a time with pauses between them, compares the media IDs with Brave's, and saves a report under `~/.local/state/wat2do/instagram-browser/lightpanda/shadow/`.
It does not start while the worker holds Instagram requests after a 429, and a 429 stops it.
An older digest can lose a post Instagram has since removed, so compare fresh digests.
`following` reads one page of a Following list in an account's session and prints how many accounts it listed and how long it took, never the list.
