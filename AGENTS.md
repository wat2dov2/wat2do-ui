# AGENTS.md

Read by Cursor, OpenAI Codex, Google Antigravity (v1.20.3+), Claude Code, and any
other tool that honors the `AGENTS.md` standard. **Read this file before acting on
any instruction in this repo.** These are non-negotiable engineering standards, not
suggestions. They override default behavior and apply to every change you make.

Detailed, file-scoped conventions live in `.claude/rules/*.mdc` (architecture,
imports, backend, react, types, i18n, etc.). This file is the behavioral contract
that sits above them: *how* you work. Those files are *what* the code looks like.

Tool-specific loaders also point here:
- `CLAUDE.md` imports this file for Claude Code.
- `.cursor/rules/codebase-first.mdc` keeps Cursor's project rules aligned with
  this file.
- `.claude/rules/codebase-first.mdc` makes the same policy visible in Claude's
  project-rule surface.

This file is the single source of truth. If a tool-specific file conflicts with
this file, this file wins.

## Agent standards

### Writing

- Never use the em dash "—".
  Use plain dash "-" instead.
- When writing commit messages, NEVER auto-add your agent name as co-author.
- Never manually modify `CHANGELOG.md` files or any files that are marked as
  auto-generated.
- When writing or substantially editing long Markdown files, put each full
  sentence on its own line.
  Preserve normal Markdown structure, but avoid wrapping multiple sentences onto
  one physical line.

### Technical decisions

When making technical decisions, do not give much weight to development cost.
Instead, prefer quality, simplicity, robustness, scalability, and long-term
maintainability.

### Instagram notification ingestion direction

Collect Instagram notifications through the official Instagram app on a physical
Android phone running Automate, whose `NotificationListenerService` flow triggers
the GitHub "Handle notification" workflow (`.github/workflows/handle-notification.yml`) directly, and on the Mac's emulator.
`backend/jobs/record_instagram_notifications.py` (LaunchAgent `io.wat2do.notification-recorder`) appends each notification the emulator gets to `~/.local/state/wat2do/notification-log/notifications.jsonl` and sends each new `post` and `subscription_daily_digest` one as the same `new_instagram_post` repository dispatch the phones send (`services/notification_dispatch.py`, `controlbox/notification_recording.json`).
Each new notification in `agent_push_categories` (direct messages, message requests, story mentions, comments) goes out instead as an `instagram_interaction` dispatch carrying only its category, school account, sender's name and time, never its text, for the notification agent (below).
It does not check whether a phone already sent a notification; the workflow records each recipient and push ID once.
A stopped Android user gets no notifications, so every `start_users_every_seconds` it starts each user that holds an account and has stopped, in the background (`am start-user -w`, never switched to the front).
Beyond that it only listens: no tap, never the emulator's lock.
A direct message's line in the file keeps only its push category, Android user, recipient and times, never its sender or text.
Budget no more than three Instagram accounts per device and scale horizontally by
adding devices.
The workflow records exact post URLs in the notification ledger, and a
database trigger adds each post to `public.ingestion_items`, the only ingestion queue.
A finished row keeps the reader's own reason in `result_note`, so a missed event can be traced to the rule that turned its post down.
The repository and its Actions logs are public: the workflow's binary processes only `post` and `subscription_daily_digest` notifications, its `route` job hands an `instagram_interaction` dispatch to the notification agent's job and ends every other category (the phones' direct messages included) with a notice naming only the category, and a notification payload (a message's text, a sender's name) never enters an `env:` block, a run name, a log line or an artifact.
The Mac's always-on processor reads each queued post logged out, with no account,
cookie or session ID, then owns extraction and database writes.
The processor is Rust (`rust/src/ingestion`, binary `wat2do-ingest`); its LaunchAgent `io.wat2do.ingestion.process` runs `cargo run --release` against the runtime checkout, so a kickstart builds and runs that checkout's code; its prompts are read from the local prompts folder on every agent run (see Agent prompts below), so a prompt edit needs no kickstart.
It runs a Claude Haiku agent that follows `ingestion/prompt.md` and writes only events, event dates and positions through the scoped `wat2do_ingest_agent` login.
Before any agent sees a fetched Instagram post, the caption presort (`rust/src/ingestion/presort.rs`, Tony, 2026-11-29: about 70% of posts ended `not_event` and each cost a full agent run) sends the captions of up to `controlbox/ingestion.json` `presort_batch_size` posts in one Claude call with no tools (`presort_model`, system prompt `ingestion/presort.md`), once the batch is full or its first post has waited `presort_wait_seconds`.
A post it skips ends `not_event` with its post stored, exactly like one whose agent found nothing; a kept post becomes `ready` for its agent.
Any failure keeps the whole batch, a usage limit also pauses the agents, and fetches wait while the agents do, so no post is dropped or reaches an agent unsorted when Claude is back.
Only Instagram posts are sorted, never one a club asked us to feature, and a post with almost no caption is kept without asking; posts wait in memory still claimed at `fetch`, so one the processor never settled is fetched and sorted again once its claim runs out.
`presort_enabled` turns it off (the control box is built in, so that takes a kickstart of `io.wat2do.ingestion.process`).
Haiku decides what is an event and its details, but Sonnet decides its labels (Tony, 2026-11-29: "I want Haiku to still filter out events vs non-event posts, but Sonnet to decide the labels"): the agent never sets `competition`, `employers_on_campus`, `free_food_on_campus`, `sports_game`, `campus_season_ids` or `promotable` (Tony, 2026-11-30: no duplicate labels), so they stay null until Sonnet labels the event (null shows in none of the For food, For career or Competitions rows, but counts as promotable in the featured row); its `category` is only a first guess, so no event shows uncategorized, and its `food` is only what the caption or poster says attendees get, evidence (`food_seen`) for Sonnet, who never sees the poster.
The labeler (`rust/src/ingestion/labels.rs`, a task of the same processor) sends events to come that ingestion listed (never a submitted, ticketed or cancelled one) and that Sonnet has not labelled as they are now (`events.labelled_at` null; the trigger `unlabel_ingestion_agent_event` clears it whenever the agent writes the event), soonest first, up to `controlbox/ingestion.json` `label_batch_size` at a time, to one Claude call with no tools (`label_model`, system prompt `ingestion/label_prompt.md`, which holds those labels' rules), once the batch is full or one of its events has waited `label_wait_seconds`.
It reads each event's post text, title, the agent's summary, price, place, dates and the food the agent read off the poster, writes the labels and `labelled_at` only while what they were decided from is unchanged, and refreshes the feeds of the schools whose labels changed.
Sonnet also decides where the event is on the map (Tony, 2026-12-10: "the agent that also decides all the labels"), and the agent's `map_location` is only its first guess: each school with a building table (`frontend/src/shared/campus/buildings/<slug>.json`, embedded by `rust/src/campus_buildings.rs`) has its buildings listed in the call, and Sonnet answers a `place` of `building:<id>` (written as that building's name and the school's), a map search text for any other venue (its own street address when known, never the campus's shared mailing address), or null for an online, unannounced, private or unknown place; it never gives coordinates.
A search text never replaces a map location that already has its coordinates, and a building its school does not list or a text over the location limit keeps the agent's.
An event a call failed on, or that the answer left out, waits `label_retry_minutes`; Claude's usage limit pauses only the labeler, until it lifts; `labeler_enabled` turns it off (a kickstart, as above), and `wat2do-ingest label-dry-run --limit N` (or `--event <id>`, repeatable) prints the current and Sonnet's labels of the N most recently listed events to come (or those events), with where Sonnet's map location would land (`map_locations::preview`, its Nominatim searches taking turns with the map location workers'), without writing anything; a lookup that fails ends the dry run at that event, so a refusal (HTTP 429, 403 or 629) is never asked again.
The agent never draws a `title_svg` (Tony, 2026-11-27: only featured events have a drawn title); the API's title worker below draws featured events' titles by the rules in `ingestion/title_svg_rules.md`, and the site shows a drawing only on a featured event (`frontend/src/features/events/lib/titleSvg.ts` `eventTitleSvg`).
Each production `wat2do-api` server keeps featured events' drawings complete (`rust/src/ingestion/title_svgs.rs` `run`, with the Mac's Claude Code): every featured event to come (one the daily curation first picked for a school's carousel draft in the last week, whether or not Instagram posted it; a pick carried into a later draft or posted later keeps its first week, Tony 2026-12-12: "featured events only stay featured up to 7 days" (`curated_batch!`, Tony 2026-12-08: featuring must not wait on the Instagram post, so a draft skipped for too few slides or a resting account, or whose post failed, still features its events), or one a claimed club listed in the last week (`featured_for!`, Tony 2026-12-01: featuring must not last all term), unless its club opted out of carousels, it is not promotable, it was read from a video or its poster failed the poster check below, the events feed's featured row; `featured_events!` in `rust/src/api/events/store.rs`) whose drawing is missing, does not spell its title, or would render badly on a card is drawn again, up to `controlbox/ingestion.json` `title_svg_attempts` times, then again after `title_svg_retry_minutes`, a wait that doubles each time up to `title_svg_retry_hours`; events that are not featured are never drawn again, except the ones that top up a featured row: a visible school with fewer than `controlbox/event_discovery.json` `highlights.featured_count` featured events has its row topped up by promotable one-off or two-day events with a showable poster starting within `featured_window_days`, ranked as `pickFeaturedEvents` (`frontend/src/features/events/lib/eventHighlights.ts`) ranks them, one per club, as many as the free places and `FILL_SPARE` more, drawn after the featured events (Tony, 2026-12-10: every card in the featured row shows its drawn title, drawn before it shows). The featured row holds only events whose drawing spells their title (`drawnTitleSvg`), featured ones included, and its cards show that drawing whether or not the event is featured; the events feed carries an event's drawing only while it may be featured (`featurable_event!`: promotable, one-off or two-day, with a showable poster), so an event drawn before it stopped being promotable never tops up the row (Tony, 2026-12-12: "i thought i told you to unfeature this event"); the watchdog waits only on featured events, not on top-ups.
The worker takes "featured" only from `featured_events!` and "still on" only from `still_on_at`, the same SQL the events feed marks `featured` and lists by, so there is no second definition to drift (a database test holds the two together).
It draws at most `title_svg_lanes` events a pass, never-tried (newly featured) events first, and looks again at once while more are due, so a carousel draft's events start drawing within `title_svg_poll_seconds` of its curation however long the backlog.
After every look and every drawing it writes `~/.local/state/wat2do/ingestion/title_svgs.json`: the featured events still without a drawing the site can show, since when each has waited (kept across restarts), and why its last drawing was not kept.
The watchdog's `title_svgs` check judges that file (Tony, 2026-12-03: featured events must never sit without their drawn title): yellow when an event has waited over `controlbox/maintenance.json` `title_svg_yellow_minutes`, red past `title_svg_red_minutes`, with more than `title_svg_red_count` late, or when the file is missing or older than `title_svg_status_max_minutes` (the worker stalled).
Featured events are few, so each drawing is made by `title_svg_model` (Opus) at Claude Code's `--effort` `title_svg_effort`, within `title_svg_timeout_seconds`, on the login in `controlbox/instagram_publishing.json` `quality_claude_config_dir`.
A drawing renders badly (`rust/src/ingestion/title_svg_rendering.rs`, laid out by usvg with the Mac's fonts) when its lettering runs past its view box, a line has no font size or is stretched or squeezed far from its natural width, or dark letters have no light outline; the worker draws again any featured event whose ingestion drawing fails it.
When Claude's usage limit turns an agent away (HTTP 429), or `controlbox/ingestion.json` `agent_failure_streak` agent runs fail in a row, the row goes back without spending an attempt and every agent waits until the reset Claude names, or for `agent_pause_seconds`, so an outage never fails the queue.
Every other Claude caller also treats the limit (`claude::Limited`, Python's `ClaudeLimited`) as no answer at all: a directory run stops and the next run starts over, every sitting waits `controlbox/instagram_sessions.json` `limit_pause_minutes` and stays due, a carousel's song keeps waiting, and unscored follow candidates wait for the next run.
The same processor reads, logged out and one at a time (`controlbox/ingestion.json` `club_logo_read_delay_seconds` apart), the Instagram profile of each club that has a handle but still needs a logo (rendered by Lightpanda at `controlbox/ingestion.json` `profile_renderer`, since Instagram no longer serves profile embeds; it waits up to `profile_render_wait_ms` for the page, and an empty page counts as not rendered, never as Instagram refusing) or still carries a placeholder "@handle" name, copies its picture into media storage as the club's logo, and replaces the placeholder name with the account's real one.
Handles never read go first, newest club first, and the list is rebuilt every `club_logo_relist_minutes`, so a club that is new or just got a handle is read the same day.
A handle is read again only after `club_logo_retry_days`, or after `club_logo_failed_retry_hours` when Lightpanda did not render its page or its picture could not be stored; a club added after its handle's last read (a new follow, or a club made again for a handle read for an older one) makes the handle count as never read.
Every account a school follows that the scorer or a person approved has its club there: an approved follow row set to `followed` (the emulator's follow step) with no club links the school's club with that handle or creates one named after the account, "@handle" until the logo lane reads its real name (trigger `club_for_followed_account`), so a followed account's events always have a club and the logo lane reads it within `club_logo_relist_minutes`.
A club is never made for an account nobody approved (Tony, 2026-11-30): a row inserted as `followed`, or set to it from any other status (a reconcile or import that found the account on the school's own Following list), gets no club and stays followed while it waits for the scorer like a pending row (`candidates.unscored`, a club's own account and a school's partner excepted); the scorer's approval makes its club and its rejection unfollows it.
After each agent run the processor gives the source's events left without a club the school's club with their `ig_handle`, when there is one.
The watchdog's follows check flags followed accounts with no club and clubs of followed, publicly readable accounts still without a logo a day after they were added (`controlbox/maintenance.json` `club_logo_missing_max`): red when they are more than the profiles the logo lane read in the last 24 hours, yellow while it can still clear them within a day (old clubs that just got their handles).
A page that shows no profile counts as Instagram's login wall only when a control profile (`instagram`) does not render right after it; otherwise that handle alone has no public profile and waits its retry days.
A refused read pauses these reads with the post fetches and puts that handle back first in line, due as before.
Instagram's notifications miss many posts (2026-11-28 audit: the daily digest carried about 65% of a day's posts, bell pushes almost none, and 95% of Berkeley's followed clubs had never been read), so the same processor also sweeps every followed club itself (`rust/src/ingestion/post_sweep.rs`): every account a school that is not hidden follows, except a club that asked to be left out (`instagram_excluded_clubs.asked_by_club`, Tony 2026-11-30: muting its notifications no longer kept its posts out once the sweep read every followed account; the Hillel accounts, kept out of carousels only by our own rule, are still read), has its public profile rendered logged out the same way, digest or not, and each post since its last read (at least the last `min_post_days`, at most `max_post_days` days) joins `public.ingestion_items` like a notified post, and so does each older post in its grid, up to `older_post_days` days back, whose caption can still announce something to come (`rust/src/ingestion/older_posts.rs`, 2026-12-25: a club first read in late November had its January ski trips, announced two weeks before, never seen); the digest stays the fast path, and a post it already queued keeps its row.
A new school gets its website before its Instagram account, so until that account follows its first club the sweep reads the school's listed clubs' own accounts instead. The campus's own accounts (`organizer_kind` `campus`: faculties, career, health and business offices) are read at every school, followed or not; the view `public.instagram_swept_accounts` is the one definition of which accounts are read, for the sweep, its night report and the watchdog.
Its settings are `controlbox/post_sweep.json`, which the processor reads live like the account guard's (the runtime checkout's file is read again within seconds of a change, no restart).
How often a handle is read follows how recently it posts: each read stores the newest post in its grid (dated to the moment by its media ID, or by the day its picture's alt text names when that is later, since a scheduled post's ID holds the moment it was made) and when it is due next in `public.instagram_post_sweep`, every `read_every_hours` of the first `schedule` step whose `newest_post_within_days` it is under (12 h within 7 days, 2 days within 30, 4 within 90), else every `dormant_read_every_hours`; within a school handles never read go first (newest follows first), then the most overdue, and the schools share the reads in proportion to how many handles each has due (2026-11-29: newly followed US clubs had held every other school's overdue clubs back for a day), a page Lightpanda did not render is due again after `failed_retry_hours`, and the list is rebuilt every `relist_minutes`.
It reads in lanes, each one Lightpanda process at a time, walking a ramp of `steps` (slowest first, each a number of lanes reading `read_delay_seconds` apart): it starts at `start_step`, goes a step down once `spike_refusals` logged-out refusals come within `spike_hours` since the last change, and a step up after `calm_hours` with at most `calm_refusals`, keeping its step and the last two days' refusals in `post_sweep.json` in the ingestion state directory; whatever the step, read starts across every lane stay a minute divided by `max_reads_per_minute` apart.
Every night (`night`, 23:00 to 08:30 Toronto time, Tony 2026-11-29: every followed club read before the 9 AM carousels) every followed handle not read since the window began is due whatever its schedule (a page that did not render still waits `failed_retry_hours`; a club whose newest post is older than `quiet_after_days` is due once every `quiet_every_nights` nights, 2026-12-26: 23,425 followed clubs had outgrown the about 20,250 one night can read, and the active clubs, read last, were the ones missing the 9 AM carousels), school by school, the school whose wat2do account has the most followers in its latest `instagram_account_snapshots` row first (none last; a handle several schools follow goes with the biggest), and within a school the first `unknown_after_tiers` schedule tiers, then handles whose newest post is unknown, then the other tiers and the dormant, oldest read first.
The night walks its own `steps` from its own `start_step` under its own `max_reads_per_minute`, stepping down on the day's spike rule and up after its own `calm_hours`; the day's step is kept apart, resumes at 08:30 and counts refusals only from then, and `night.enabled` false turns the night pass off within seconds.
`wat2do-ingest sweep-night-plan` prints the coming night's school order, handles per tier and estimated finish (read-only), and `backend/jobs/maintain_wat2do.py sweep-night-report` (`services/maintenance/night_sweep.py`, LaunchAgent `io.wat2do.maintenance.night-sweep-report` at 08:35 from `install-schedule`) reports per school the followed handles read since the window began, plus the night's refusals, reads per minute and posts queued, to `~/Desktop/wat2do-reports/night-sweep-<morning>.html` and a line in `~/.local/state/wat2do/ingestion/night-sweep.jsonl`, whose newest line the watchdog's post sweep line carries.
A page with no profile counts as a refusal only when the control profile does not render right after it; a refusal pauses every logged-out read for `fetch_block_pause_seconds`, twice as long after each further refusal in a row up to `fetch_block_longest_pause_seconds`, and puts that handle back first in line.
To tell whether the sweep can replace the digests, every post a read sees is remembered once with when the sweep first saw it (`public.instagram_post_sweep_sightings`) and each hour's reads, outcomes and refusals are counted (`public.instagram_post_sweep_hours`); `backend/jobs/maintain_wat2do.py sweep-coverage` (`services/maintenance/coverage.py`) compares them, day by day, with the posts the notification ledger recorded: how many the sweep had seen before the notification or within 12 hours, the median lag, the posts only the notifications brought, refusals and reads per minute.
`controlbox/instagram_digest.json` `sweep_replaces_digests` is the digests' off switch, false until Tony decides: set, `process-notification` records no post or digest notification (so Brave reads no digest), except while the sweep had `fallback_refusals` refusals within `fallback_hours` or read fewer than `fallback_min_sweep_reads` profiles in this hour and the last, when digests are read again by themselves (`rust/src/instagram_notifications/digest_switch.rs`).
While it is set the admin social dashboard flags no account for going without post alerts (`frontend/src/features/admin/lib/socialAccounts.ts` `POST_ALERTS_RECORDED`), since the ledger then records none; the notification pull and the watchdog's recorder and account checks count the pushes the emulator hears, which the switch does not change.
Clubs' Discord announcements are a source of their own (Tony, 2027-01-01: what clubs announce on Discord was missing from the site): a channel of our own Discord server follows the announcement channels of clubs' servers, so Discord puts every message they publish there, and the same processor reads it with our bot every `controlbox/discord_announcements.json` `read_interval_seconds` (`rust/src/ingestion/discord.rs`, token `DISCORD_BOT_TOKEN`) and adds each to `public.ingestion_items` (`source` and `ingestion_source` `discord`) as a ready row under the original message's own link.
Read only channels of our own server, with the bot and Discord's official API, never with a person's Discord account.
`public.discord_servers` says whose each server is (`club_id`, and through it the school): a server nobody has given a club is added there without one, its messages wait in our channel and turn the watchdog's `discord` check red, and once it has its club everything it published is queued.
To follow another club, follow its announcement channel into one of `channel_ids` and set its server's `club_id` once the reader has listed it; when Discord refuses another follow there, make a second channel and add its ID.
Each read goes back `reread_days`, so a message its club edited is read again, and one deleted before it was read ends `gone`.
An edited message goes back to the queue through `items::read_again`, which keeps the words it was read with on the post (`read_before`): that has the agent correct the rows it made instead of finding the source "Already listed", and the rows that still show the old words get the new ones.
An announcement often has its details only behind a start.gg link, so code reads that tournament's page (`rust/src/ingestion/start_gg.rs`), as `wat2do/1.0 (+https://wat2do.ca)` and only where its robots.txt allows, and gives the agent its title, times and address; a short link (`start.gg/<name>`) leads to the organizer's newest tournament, so its page counts only when the message's own preview shows the same tournament, or has none and the message is under `short_link_hours` old.
No other link is opened: the agent reads what Discord's preview says of it.
Haiku directory agents, not code-based parsers, read the official school directories and queue finished event details; the same binary runs them (`wat2do-ingest scrape-directories`, LaunchAgent `io.wat2do.ingestion.directories`, installed with the processor by `wat2do-ingest install-schedule`).
The source read longest ago comes first (`directory_sources.read_at`), so those Claude's usage limit left out open the next run.
A source whose own address does not reach the end of `directory_horizon_days` is read at its `pages` (a date range, or numbered pages) instead: check that when adding one.
A source whose URL is a Campus Labs Engage event search (`https://<site>/api/discovery/event/search`: Michigan's Maize Pages, Calgary's SU Clubs, NYU Engage, Brock's ExperienceBU, ExploreTMU; Tony, 2026-12-07) is read through Engage's public discovery API instead of downloaded as it stands (`rust/src/ingestion/engage.rs`): the window's approved public events, `take` 100 a page a couple of seconds apart, and the site's organizations in one request, turned into one compact listing with each event's own page, local times, host and the host's Engage categories (its poster is read from the page's `og:image`, whose image host differs by region); every event names its own host, so these sources have no publishing club (`default_club_ig` NULL) and an unregistered host keeps its own name with no club; events of religious, political or university-unit hosts (by those categories), religious events and office hours never reach the agent.
`directory_sources.reads` says what a source is read for: `clubs` (what students run), `campus` (that, and what the campus runs when it passes the friend test: "would an undergraduate text a friend about it?") or `varsity` (an athletics schedule's home games).
A `campus` source's agent follows `ingestion/campus_directory_prompt.md`, told the source's `notes`, and judges what a club or student union runs by the clubs' rules and only the campus's own by the friend test; code reads the listing's `pages` a few seconds apart, never one its robots.txt leaves out (`rust/src/ingestion/robots.rs`), waits its `Crawl-delay`, which also keeps the agent from opening pages itself, and rewrites a `utc_times` listing's times in the school's time.
A club's event it finds is queued like any other; the campus's own is written by code, never by the ingestion agent, into `public.all_events` (`rust/src/ingestion/campus.rs`): hosted by one of the school's organizations, else by the source's (`default_club_id`) under the name published, once however many calendars list it, and a preview until the school's campus events are open, unless its host is a student union, whose events everyone sees; a preview a club or team has listed since goes.
A `varsity` source is an iCalendar schedule read without a model (`rust/src/ingestion/varsity.rs`): a "vs" game with a start time and a known opponent, played at one of the source's `home_places`, hosted by its team's organization when the school has one.
No event a directory reader finds is moved to next year (in 2026 `.../calendar/2026-09-08` was listed as September 2027): code drops one whose dates all lie outside the window it was looked for in, and one whose address or page states another year for that day (`rust/src/ingestion/stated_year.rs`).
`wat2do-ingest directory-dry-run --school <slug> --name <name> --url <url> --out <folder>` reads one source, registered or not (`--columns` gives the other columns of one that is not, as JSON), and prints what it would queue or list without writing anything. `scrape-directories --source <id>` (repeatable) runs only those sources, for real, and no club directory, to read a new source at once.
The same run then has Haiku club directory agents read each school's official club directory (`controlbox/ingestion.json` `club_directories`, `ingestion/club_directory_prompt.md`, `rust/src/ingestion/club_directories.rs`), one agent per listing page every `club_directory_scan_days`, each reporting the clubs on its page with the Instagram account the page shows or else the club's own page on the directory.
Code keeps only accounts the listing page shows and pages on the directory's own site, then reads up to `club_directory_pages_per_run` club pages a run, spaced out, each again only after `club_directory_recheck_days`, and takes the Instagram accounts a page links that the site's home page does not.
Every such account its school has no follow candidate row for, and no club names, is queued for following as a pending `directory` row; which pages it read and when stay in `club-directories.json` in the ingestion state directory.
wat2do lists what students run (clubs, societies, student unions and governments, student media and groups: their events and positions), varsity teams and their games, and what the campus itself runs when students would go out for it (the friend test above).
The campus's own events come from its calendars alone (`campus` and `varsity` sources) and stay previews until their school's campus events are open.
Instagram and the `clubs` sources are read for what students run: the accounts of departments, faculties, offices, services, centres, libraries, alumni, admissions and the university itself are not followed, and what they run is not listed from there; the directory prompt, the ingestion prompt and the follow scoring prompt each leave it out.
The one exception is the schools in `controlbox/ingestion.json` `university_event_schools` (OCAD University, whose clubs post too few events): there the university's own events students can attend are listed and its accounts followed too, through each prompt's `{{lists_university_events}}`.
Each club has an organizer kind (`clubs.organizer_kind`, Tony, 2026-12-12): `student_club` (the default), `student_gov` (the student union or government of the whole university, its graduate students or one of its colleges or campuses; faculty, course and residence societies stay clubs, and so do cultural "unions") or `campus` (the campus itself: varsity athletics, and the offices, career centre, residence and student life where a school lists them); a person sets the other two kinds, and no agent or importer writes them.
The organization alone decides what an event is, never where it was found (Tony, 2026-12-23): an event is institutional when its host is `campus` and no club or student union runs it too, whether Instagram, a directory or a department's calendar brought it in (`isCampusEvent` in `frontend/src/features/clubs/lib/nonClubHosts.ts`).
On the site a student union counts as a club: its events, its page and its place in every list are a club's (Tony, 2026-12-29).
The varsity teams, offices, departments and programs among the clubs of all 40 schools were set to `campus` that day by hand from their names and the follow scorer's notes, and one that turns out to be run by students is set back; one nobody is sure of stays a club.
While campus events are tried out, only the accounts the API's `CAMPUS_EVENTS_USER_IDS` lists (Tony's own) see kinds: `GET /users/me` `campus_events` tells the site, and `GET /clubs/campus?school=<slug>` gives such an account the school's hosts that are not clubs (`club_ids` the campus's, and `preview_clubs`, the offices with no public page yet) and answers 404 to every other account, while every public response stays as it was.
For them (Tony, 2026-12-23: one list, the host named, clubs protected) a campus event, one the campus runs with no club beside it (`isCampusEvent`), has the same card as a club's, with a building in place of the host's logo before its real name, and links the page it was found on like any other event (Tony, 2026-12-29); the icon says on hover, focus or tap that the host is not a club.
The events list shows at most `controlbox/event_discovery.json` `campus_events_per_day` of a day's campus events, the soonest, and folds the rest under one "N more on campus" row that opens that day (`frontend/src/features/events/lib/campusEventFolds.ts`), except while a search or filter asks for particular events; union events are neither counted nor folded.
A campus event found on a department's own calendar is an event like any other (`ingestion_source` `campus_calendar`), except that it is not open to everyone yet: `preview` on `public.all_events`, the events table since 2026-12-23.
`public.events` is a view of `all_events` without its preview events, and everything that reads or writes events names the view, so the feed, search, pages, counts, sitemaps, calendar files, emails, notifications, Instagram and the ingestion agent (which has no right to `all_events`) cannot meet one.
Only what prepares or shows preview events names `all_events`: the campus calendars' reader and the labeler, `GET /events/campus?school=<slug>`, which answers every account not listed 404, and an office's event count; never name it anywhere else.
Add an events column to `all_events` and then, last, to the view (`CREATE OR REPLACE VIEW`), and group a query by every events column it selects, since a view has no key.
Opening a school's campus events is one transaction: its `campus_events_open`, `preview = false` on its events and `approved` on its preview offices; once every school is open the view goes and the table takes its name back.
Each belongs to an organization (`club_id`), so a club's event on such a calendar is a club's event; an office no club row stands for gets one with `organizer_kind` `campus` and `status` `preview`, which `GET /clubs/campus` alone gives and every public read, the ingestion agent and the duplicate check leave out.
Their pictures are copied into our own storage as the clubs' posters are, never hotlinked, and a campus event without one shows its host's own picture, never a drawn one (`EventCardImage.tsx`; Tony, 2026-12-25), so give a new campus host its logo.
A campus event's picture comes from its own page or its listing's entry (`rust/src/ingestion/page_image.rs`; Tony, 2026-12-25: calendars often do have pictures): what the page states in its meta tags or JSON-LD, then the picture its JSON, RSS, iCalendar or card entry carries, then the pictures in the page's main part.
A site's own picture is never taken: generic paths and logo names, what its home page states, and one that differently titled events or entries share are passed over, as is anything under 400 px wide or closed by robots.txt, and an event with no picture left keeps its host's.
After each directory read the campus and union events that source listed earlier and that still have no picture are read again and given one (`campus::fill_pictures`); a picture is never replaced.
A varsity game shows a photo of its own team (Tony, 2026-12-25): schedules and their game pages carry only the site's logo, so `controlbox/team_photos.json` lists a few photos per team (school, sport as its schedule names it, `men`, `women` or `any`), each taken from the school's own athletics site, looked at one by one, cut to 3:4 and stored in `event-images`.
After each `varsity` read, a game without a picture gets the one of its team's photos whose nearest game is furthest away, so neighbouring games differ (`rust/src/ingestion/team_photos.rs`); a team that is not listed keeps the logo, since a wrong team is worse.
Nothing is downloaded, cropped or chosen by a model there: to add a team, cut its photos, look at each, store them and list their addresses.
The page adds them to a listed account's list (`preview` on the site's `Event`); they open in the drawer, but have no page, reminder or share link while campus events are tried out.
The page's filter row has a host choice (`hostScope`, Tony, 2026-12-23), kept with the other filters: Clubs only (the default), Clubs and university (the only choice that folds campus events) or University only (campus events; Tony, 2026-12-25: "University", not "Institutional"); the featured and new rows hold club events alone and no filter touches them, this choice included (Tony, 2026-12-27), a union's page is any club's, and a campus club's page is a simpler one that says the university runs it (its upcoming events and Follow; no claim, team or positions).
The host choice is obeyed whatever chip is on, so Clubs only never lists a varsity game the university alone runs: while the varsity games chip is on, a reader on Clubs only is shown Clubs and university, in the list and the dropdown alike (`resolveHostScope`, Tony, 2026-12-27), their own choice, never overwritten, is back when the chip goes off, and choosing Clubs only turns the chip off.
`varsity_games_with_clubs` in `controlbox/event_discovery.json`, off, lists varsity games under Clubs only too, and then the chip changes no choice.
Only the events a morning email's link names are listed whoever hosts them (`isInHostChoice`).
The clubs page has the same host choice, one value for both pages (Tony, 2026-12-23): it decides which organizations the directory lists, its count and its search, the building stands under an institution's name, the clubs a reader follows or manages are listed whatever it is, and an office with no page yet opens the events page on its events.
Everyone else, signed out included, sees every host as a club until the school's campus events are open to everyone: `schools.campus_events_open`, false everywhere until Tony has seen the result; `GET /schools` then names that school's hosts that are not clubs (`non_club_hosts`), which it leaves out until then, and the site draws the host choice, the icons and Clubs only for everyone from it, the server's first screen included (`openNonClubHosts`).
The numbers the landing page and a school's link preview show count what the default list shows (`defaultHostEvents`).
At an open school what Wat2Do picks and sends stays the clubs' and the unions' (Tony, 2026-12-23): an event the campus runs with no club or union beside it is never featured, on a carousel (its last slide included) or in the morning email (`public.campus_event_kept_out`, read through `campus_event_kept_out!`); while a school is closed such events appear there as they always did.
Campus events are not imported from Campus Labs Engage: its hosts' robots.txt disallow `/api/` and `/engage/api/`, where its event feed is (checked 2026-12-12 for ExploreTMU, ExperienceBU and Calgary's SU Clubs).
Businesses are never listed either, except the partners in `controlbox/partners.json` (Dip & Drink at TMU, from 2026-11-21): the ingestion prompt lists their events (never their positions) at their schools through `{{partner_accounts}}`, attributed to the partner's handle.
While a partner's event at a school is on or starts within `banner_lead_days`, that school's browse pages show it in the site banner's strip in place of the global banner, with the partner's discount code, its name and the call to action linking to the partner's Instagram post about the event (the event's page here when it has none), until it ends (`frontend/src/features/events/lib/partnerEventBanner.ts`, read from the school's cached events feed).
Partner banners are data only: a person adds a partner to `partners.json`, and no agent ever writes code or settings for a post, since the ingestion agent reads untrusted Instagram posts (Tony, 2026-11-21).
When no partner event shows and today on a school's own clock is inside its `finals_prep` display window (`controlbox/event_discovery.json` `campus_seasons`, set each term: the week up to its first exam day, the same as `exam_destress`, Tony 2026-12-23: "destress period is only like a week or so max"), its strip wishes its students luck on their exams in place of the global banner (without the school's name, Tony 2026-12-12), and its call to action opens the events page filtered to Exam de-stress (Tony, 2026-12-12; `frontend/src/features/events/lib/examSeasonBanner.ts`).
A school counts as Canadian by its IANA time zone, since schools keep no country; a school with no verified finals window shows no exam banner.
On the first `new_year_days` days of January (`controlbox/site_banner.json`, every year; Tony, 2027-01-01) the strip then only wishes a happy new year, with no link, in place of the term's first day and the global banner (`frontend/src/app/newYearBanner.ts`).
The earlier fixed pipeline (`services/scraper/pipeline.py`, `reconciler.py`, candidate matching in `dedup.py`, and the event and position writers) is vestigial and kept on purpose; do not delete it.

When Instagram collapses a notification into "account posted and N others", the
`process-post` job may expand that notification's CacheEntID through one
existing, human-authenticated browser tab before recording notification media.
CacheEntID workflow jobs submit through the browser-capable Mac runner to the
single installed worker.
The worker, the workflow's job and the rerun of failed runs are Rust (`rust/src/instagram_notifications`, binary `wat2do-browser`).
`wat2do-browser install`, run from the committed runtime checkout only, copies the binary to `~/.local/libexec/wat2do/wat2do-browser` when its source fingerprint (`rust/browser-worker-sources.txt`) changed; the LaunchAgents `io.wat2do.instagram-browser.worker` and `io.wat2do.notification-retry` (every `controlbox/notification_retry.json` `interval_minutes`, installed by `install-retry-schedule`, which never replaces the binary) run that copy, so macOS's Automation approval for Brave survives unrelated rebuilds; each replaced copy needs one approval and pauses the worker until then.
The workflow builds `wat2do-browser` from its own checkout once per source change (`scripts/notification-binary.sh`), before any credential is in its environment, and fails before recording anything when that binary is missing or stale.
Their AppleScript and page JavaScript live under `rust/src/instagram_notifications/scripts/`, and the local queue stays `~/.local/state/wat2do/instagram-browser/jobs.sqlite3`.
The worker owns two Instagram tabs in the existing Brave session.
The first tab is reserved for account switching and serialized likes/reposts; the second tab owns digest queries, manual profile listings and the follow crawl's Following reads.
When the first tab's page stops running scripts while Brave itself answers, tab upkeep loads its profile again after `PRIMARY_HANG_RESCUE_SECONDS` (`browser_session/tab_pool.rs`), since upkeep admits no job until that tab answers (2026-11-29: one hung on a post page for 12 hours and no Brave job ran).
Its queue's job kinds are `digest`, `engagement`, `retrieval` (profile listings) and `following`: one page of an account's Following list, read with the page's own `fetch` of `/api/v1/friendships/<user_id>/following/` as the account whose visit it is (below), whichever school queued it, one at a time, at least an hour divided by `following_requests_per_hour` apart and after a pause before each next page and each new list (`controlbox/instagram_browser.json` `following_*`).
An HTTP 429 on a profile listing holds only profile listings (Instagram limits that endpoint on its own), and a 429, a login wall or any other refusal on a Following read (feedback or spam blocks, any 4xx but a plain "not found" or "private", a page in place of its JSON) holds only Following reads; a 429 on any other job holds every claim.
`wat2do-browser pause-following` stops Following reads alone, and `resume-following` lets them run again; a cancelled Following read stays cancelled.
While the worker's Lightpanda lane (below) serves any account, it reads Following lists whose owner's ID is known beside Brave.
Brave never opens individual posts for ingestion.
Account switches wait for every tab request to settle, verify the notification's
intended recipient, and refresh each selected tab before querying.
Engagement remains serialized.
The browser's visible account switcher and active account identity are the source
of truth for matching recipient IDs to logged-in usernames.

Browser credentials must remain inside the browser.
Never read, copy, print, persist, rotate, or maintain `sessionid` values or browser
cookie jars, and never create a parallel pool of browser sessions.
Exception: after Instagram logs Brave out, the worker may log back in by clicking a
saved wat2do profile on Instagram's own logged-out page and accepting "Save info",
spaced by controlbox's backoff (`login_recovery_interval_seconds`, doubled for each other
attempt within `login_recovery_backoff_window_seconds`, at most
`login_recovery_max_interval_seconds`), never a daily cap: one left Brave logged out from
10:17 to 21:51 on 2026-11-13 and failed every school's digests.
A school account missing from the switcher is logged in the way a person adds one: switch to the `login_from_school` account, then Switch accounts, "Log into an Existing Account".
When Brave holds no other saved account, Switch accounts opens a bare login form instead of the chooser: a switch closes it and treats the account as missing, and adding an account logs in through that form directly.
When the `login_from_school` account is missing too, it is logged back in first the same way, and counts toward the same limits; when it cannot log in today, the account is added from whichever account Brave shows, and when its own submitted login does not finish, it is held, not the account being added.
Switch accounts' dialog is always closed before the worker reads the active account or gives up, since a modal hides the page's navigation.
A password prompt, there or after a logout, is answered with the account's password from the Mac's login Keychain (`login_keychain_service`), and an emailed security code is read from the Gmail inbox in `login_code_email` over IMAP.
Each account's password is entered at most once a day and `account_login_daily_limit` a day in all, whether it is added or logged back in after a logout, and a missing account's login starts only `account_login_spacing_seconds` after the last password went out; a login is recorded just before its password goes out, so a failure before that spends nothing.
Once a password has been submitted, a refusal, a challenge, a code that never came or a second login in a row that did not finish holds only that account (a first login that only did not finish is tried once more after its daily limit, since Instagram often finished it anyway) (its jobs fail as unavailable, `accounts_paused` in `wat2do-browser status`) until `wat2do-browser resume-account --account <name>`, and every other school keeps running; after a logout, the next recovery attempt tries the other saved profiles, so browser work never waits for a person while any saved profile can get back in.
Passwords go to the page through osascript's stdin, never a command line, log or file.
A refused password or any other challenge holds that account for a person.
A digest whose account is missing and cannot log in yet marks it missing (`accounts_missing` in `wat2do-browser status`) until its login is allowed again or a digest finds it in Brave.
`io.wat2do.notification-retry` reruns failed "Handle notification" runs: no post run while the worker is paused or down, never one whose account is held or missing (the notification agent's runs, named "Handle <category> - <account>", never use Brave and are reran whatever its state), each run at most `max_reruns_per_run` times, `rerun_spacing_minutes` apart, and at most `reruns_per_pass` a pass, since each rerun switches Brave's account and a burst of switches gets the whole session logged out.
Second exception (approved 2026-11-03): digests can be read with Lightpanda instead (`rust/src/lightpanda`, binary `wat2do-lightpanda`), one `lightpanda serve` process per school account, each with its own owner-only (0600) cookie jar in `~/.local/state/wat2do/instagram-browser/lightpanda/`.
The worker may create, keep and replace those jars and log the accounts in to them itself, typing the Keychain password and the emailed code over CDP on an owner-only Unix socket; neither, nor any jar's contents, is ever logged, copied elsewhere or put on a command line.
An account counts as logged in when its jar holds a non-empty `sessionid`.
Lightpanda logins share Brave's budget above, and first logins (a new device to Instagram) are also capped at `controlbox/instagram_lightpanda.json` `new_login_daily_limit` a day.
A wrong password, a security check or any page the login does not recognise pauses that account until a person runs `wat2do-lightpanda resume --account <account>`.
These sessions are the one parallel pool of browser sessions allowed: the worker's Lightpanda lane (`rust/src/lightpanda/lane.rs`, a thread of `wat2do-browser`) keeps each served account's session open while it has work, at most `controlbox/instagram_lightpanda.json` `max_sessions` Lightpanda processes on the Mac at once (about 250 MB each), never two for one account.
It serves every account whose jar holds a login and that is neither paused, excluded nor held, and says so in the queue with a heartbeat; Brave reads everything else, and everything once that heartbeat is `lane_stale_seconds` old.
With `controlbox/instagram_digest.json` `digest_engine` `"lightpanda"`, a served account's digests are read in its own session (with `"brave"`, today's setting, Brave reads them all), each within `lane_digest_timeout_seconds` opening included; a digest Lightpanda cannot read, or leaves waiting `lane_digest_wait_seconds`, goes to Brave.
Every served account reads Following lists at its own pace (Brave's `following_*` values, per account), so the crawl's reads spread over all of them; a 429, a login wall or a refusal holds only that account, and Brave reads Following lists beside the lane.
Brave's pauses and holds never stop the lane, Brave's queue recovery leaves the lane's running jobs to it while its heartbeat is fresh, and the lane's reads never touch Brave's Following pace or backoff; a session Instagram logged out makes its jar forget the login.
Every account that reads Following lists, in its Lightpanda session or as the account Brave shows, is also guarded on its own by the account guard (`rust/src/instagram_notifications/browser_queue_guard.rs`, `controlbox/instagram_account_guard.json`), because the crawl hammered the few accounts able to read (2026-11-26: wat2do.sfu, 21 followers, got Instagram's "Confirm you're human" checkpoint after hundreds of reads an hour and thousands of refusals, and Brave then read 400 pages in 34 minutes as wat2do.udem).
Its state is kept in the queue (`account_guard:<account>`), so a restart never forgets it: a 429, a refused read or a page in place of the list's JSON holds that account's Following reads `refusal_hold_hours`, each refusal in a row `refusal_backoff_factor` times longer up to `refusal_max_hold_hours`; each account reads at most `daily_following_reads` a day and `hourly_following_reads` an hour, scaled down by `follower_tiers` and `new_account_factor` from the daily stats runs' follower counts (an account whose size is unknown counts as the smallest and newest).
A login wall, an ended Lightpanda login, a security check at a Lightpanda login, a Brave login held for a person, or `breaker_refusal_streak` refusals in a row open the account's breaker: no Following read, digest, like, Lightpanda session or login for it (its digests fail as unavailable) until a person has cleared the checkpoint and runs `wat2do-browser account-guard --account <account> --reset` (`resume-account` and `wat2do-lightpanda resume` reset it too); `wat2do-browser account-guard` shows every account's guard.
Brave reads as one account for a visit of `brave_visit_minutes`, the account's hourly share spread evenly over the visit, then switches to the saved account (`brave_account_ids`) that read longest ago, and no account starts a visit within an hour of its last read, so every account's allowance is used and none passes its share (2026-12-22 to 2027-01-01: Brave read only as the account its last digest or like left it on and stood still once that account's day was spent, while 27 accounts had reads left).
It switches for these reads through Switch accounts only, at most once per `brave_visit_minutes` even when a switch fails, never by a password login, and not at all while a saved account is held after a refusal or within a day of a logout Brave was logged back in from, since bursts of switches have ended every account's login; it then reads on as the account it shows.
A Brave read is counted at its claim against the account it goes out as, and then bound just before it is sent to the account Brave verifiably shows (`bind_brave_reader`): when that is another one the counted account gets its read back, and the shown account must pass its own gate and is counted, or the read goes back to the queue unsent with its attempt given back, and later claims wait on that account (2026-12-07: after the morning's likes Brave showed wat2do.guelph, the primary tab still named wat2do.uqam and the reads were counted against wat2do.ubc, so every afternoon read failed as an account change and 296 clubs were skipped).
Which account Brave shows is read from the primary tab and checked against Brave's `ds_user_id` cookie: a page names the account its cookies held when it loaded, so when the cookie's ID is not the one that account was last seen with (`brave_account_ids` in the queue) the page is loaded again first, and the read tab is loaded again too when it names another account (`browser_session/tab_pool.rs` `logged_in_username`, `align_read_tab`).
This is the one control file the worker reads live: it reads it again from the checkout it was built from whenever the file changes, so the runtime checkout's values apply within seconds, with no reinstall.
At most every `ramp_interval_minutes` (kept in the queue across restarts) the lane logs one more account in, the accounts with the most digests first, within the budgets above and never spending the day's last `ramp_reserved_logins` logins, which Brave's relogins need.
Every login's budget check and record happen in one queue transaction, and from the first keystroke of a Lightpanda password on, any failure pauses that account for a person.
One Mac LaunchAgent (`backend/jobs/run_instagram_worker.py`, `io.wat2do.instagram.worker`) is the only thing that drives the emulator (`backend/services/instagram_worker.py`).
It visits one school account at a time: it picks the account with the most urgent work (a sitting that is due, then follows), switches the app to it once, and does everything that account needs before moving on.
A sitting is one school account's whole Instagram turn, done by a Claude session (`backend/services/instagram_sessions/sitting.py`, Tony's decision on 2026-11-21 after carousels waited hours for their likes and songs between the old 9:35 publish job and the worker).
Every school's ready draft for the day goes up at once through the Graph API at `controlbox/instagram_publishing.json` `publish_hour`:`publish_minute` (9:35), by the morning post (`wat2do-instagram publish-all`, below; Tony, 2026-12-04: "post all drafts at 9:35", after one sitting posting at a time put 12-03's last carousel up 10.5 hours after 9:35), so the sittings only finish what it posted.
A posted carousel (the morning post's, or the admin's Publish button's) that still waits for its like and song brings its school's sitting forward whatever the time, soonest posted first (`sitting.waiting_carousels`), retried `music_retry_minutes` after a failed try; from `controlbox/instagram_sessions.json` `start_hour`:`start_minute` (9:40, just after the morning post, so no sitting reaches a draft the post is about to claim) a school account with anything left to do also gets one sitting a day (`sitting._has_work`: a draft ready to post, work its first pass left, a story still to share, or a draft claimed and never recorded), schools with a carousel still ready to post first; a school with nothing to do gets none (through 2026-12-23 about 35 sittings a day only read that the draft was empty).
While another school's posted carousel waits too, a waiting carousel's sitting is only a first pass (`sitting.first_pass_due`, Tony 2026-12-07: the 9:35 carousels' songs and stories waited up to 2.5 hours behind whole sittings): the edit (place, club tags, song), with `ig status` planning `story_due` and `engage_due` false, so every waiting carousel gets its song before any sitting shares to the story, likes, comments a GIF or reposts (until 2026-12-25 the first pass shared the story too, and the eighth carousel waited 145 minutes for its song).
The first pass is not the day's sitting: it keeps its carousel in today's `left_for_later` in `sat.json`, and the school's later sitting, after the waiting carousels, in the order of the first passes and before the schools with only a story left, gets the story shares (`story_due`) and the like, GIF and repost of that carousel (`WAT2DO_SITTING_LEFT_FOR_LATER`, `engage_due`) once, whatever its song's state; the last carousel waiting gets its whole sitting at once. It comes even when the school already sat that day (2026-12-17: 12 carousels published after their schools' sittings never got it), and a like, GIF and repost once planned stay due for the whole sitting (`moves._keep_engagement`), so recording the song does not cancel them.
The worker holds the emulator on the account for the whole sitting and runs Claude Code (`instagram_sessions/sitting_prompt.md`, which replaced `prompt.md` on 2026-12-02 so a worker still running the older code keeps the canned-move prompt until it restarts; `controlbox/instagram_sessions.json` `model`, on the login in `claude_config_dir`, at most `sitting_timeout_minutes`) with the `ig` command (`moves.py`) and, since 2026-12-02, raw `adb` (below); the `ig` moves run as the worker's children under its hold (`WAT2DO_EMULATOR_HELD`).
In one go the sitting posts the day's draft if it is still a draft (`ig post`, which runs `wat2do-instagram publish-draft <school>`; the morning post has usually put it up already), likes, reposts, comments on, tags and sets the song of the post right away (`ig finish`), shares its events' original posts to the story (`ig stories`), then sends the claim-link follow-ups that are due (below); it answers no direct message.
Since 2026-12-02 (Tony: every emulator agent drives the emulator "raw, unrestricted") the sitting agent does the visible work by hand, like the DM agent: raw `adb` (the `adb` next to `ig`, on the run's emulator; `Bash(adb:*)`), `ig shot` screenshots it reads, and the prompt's rules, within `sitting_max_turns` turns and `sitting_max_budget_usd`.
It posts the carousel by hand too (Tony, 2026-12-02: "posts included"): `ig prepare` (`services/instagram_sessions/hand_post.py`) runs `wat2do-instagram prepare-draft <school>`, which claims today's draft (so no admin edit or other post reaches it) and draws its slides, then saves them in the sitting's folder and puts them in the gallery, cover first; the agent selects them in order in Instagram's composer, tags each slide's club, the school's place and the song there, and `ig caption` types the caption into the caption field a line at a time with a person's pauses through a unicode input method (`EmulatorDevice.type_unicode`: uiautomator2's AdbKeyboard, `assets/unicode-keyboard.apk`, checked against its SHA-256 and installed on the first use, the user's own keyboard put back after), since every caption carries emoji and accents that `adb shell input text` cannot type.
After Share, `ig record post` runs `record-post`, which records the newest carousel Instagram's API lists since the draft was prepared (or the one at `--permalink`) exactly as an API post is recorded (media ID, permalink, posted slides, song and story pending, feeds refreshed).
`ig post` (the API's `publish-draft`) is the fallback only after `ig release` (`release-draft`) has handed a draft that never went up back to review; after every sitting `hand_post.settle` records a prepared draft whose post Instagram lists, or else releases it.
Then, without opening the post again, it likes, reposts and comments a GIF it picks itself, and shares each event's original post to the story with the Featured sticker; a carousel posted through the API or by an admin gets its place, club tags and song in one edit of the post first.
`ig status` gives it the plan (`prepared_draft`, and `carousel_plan`: the link, how many minutes ago it was posted (the agent acts on no post of another age, since the app's profile can show an older one first for half an hour), the songs in play order (`music.song_order`), the place, each slide's club handle, the first event and the GIF searches to make in turn, the posts for the story), `ig sticker` makes the Featured sticker the gallery's newest photo, and `ig record post|song|gif|stories` writes what the canned moves wrote (`music_status`/`music_track`/`music_attempts`, the recent GIF searches, `story_status`/`story_error`, marked "Stopped while sharing" by `ig record stories --started` before the first share).
`ig record gif` takes `--posted` only when the open comments sheet shows a comment of ours that just went up (our name, "Author" and "seconds ago" on one row, read from the screen by the move), else `--none "<why>"`; `--posted` needs the search (`--query`), a search is remembered either way, a GIF skipped before any search (a first event the prompt keeps GIFs off) records only `--none`, and the move log keeps which it was (2026-12-02: usask's sitting recorded its search after GIPHY found nothing, and the record read as a GIF that was never posted; 2026-12-18: tmu's skip for a religious first event was refused for want of a search).
Code, not the agent, picks the GIF searches (`music.gif_searches_to_try`, from the allowed searches in `music.GIF_SEARCHES`, which the sitting prompt lists too): `gif.next_search` is the one not used lately, else the one used longest ago, and `gif.then` the next two in that order, searched in turn until one shows a clip safe to post; `ig record gif --query` remembers the planned searches made before its search too, so a search that showed nothing safe goes to the back of the rotation (2026-12-18: the agents rotated by themselves, read the oldest-first recent searches as newest first, and every sitting searched the three used last, whose results were interview clips; 3 of 5 sittings posted no GIF).
A sitting that ends with its carousel still waiting for its song and no `ig record song` counts a try anyway (`sitting._count_unrecorded_song`), so it is not retried forever. `ig finish` and `ig stories` stay as the fallback when doing it by hand keeps failing.
Every move logs when it started and ended and how it went to `~/.local/state/wat2do/instagram-sittings/<date>.jsonl`, never a message's text, and each sitting's report goes to the same file, so every step of every post can be traced afterwards.
A sitting that breaks off (Claude Code fails or times out) is tried again, at most `sitting_attempts` sittings a day.
No change to the sitting (its code, its `ig` moves, the emulator steps they use, or `sitting_prompt.md`) reaches the school accounts before `backend/scripts/sitting_harness.py` passes on the hidden test school (Tony, 2026-12-02, after the morning's carousels went up without songs, tags or stories).
It copies a carousel drawn today to testu as a ready draft, runs the real sitting on the test account under the emulator's lock (with `--prompts-dir`, on a candidate copy of the prompts folder, so a prompt change is tested before the live folder every production sitting reads has it), with `--first-pass` posts the draft first and runs a first pass then the later sitting, as the worker does while several carousels wait, checking on screen that the first pass left the like and GIF, then opens the post and the story on the emulator and checks from the screen the song, place, like, repost, club tags, GIF comment and story, along with the database row, the sitting's report, every move's errors and denied tool calls; the report, every screenshot and the sitting's own run folder (transcript included) go to `~/.local/state/wat2do/agent-tests/sitting-<time>/`, and it exits non-zero on any failed check.
The test account has no Graph API connection, so `services/instagram_sessions/test_account.py` stands in for `prepare-draft`, `record-post` and `release-draft` on a hidden school (it reuses the slides already drawn and records the post in the database); slide drawing and the Graph calls are what production exercises every morning.
It stands in for `publish-draft` too, so a test sitting's `ig post` goes up like a real one: it puts the slides in the gallery, posts them from code through the app's composer (selected in order, the caption typed) and records the post with its link, so the agent finishes a fresh carousel with no place, tags, song, like, repost or GIF.
The test school tags the place in its `hidden_school_accounts` entry (`place`), since "Test University" has no Instagram location.
Every school account's Account Status is read once a day (Tony, 2026-12-03: know every day whether Instagram restricts, or "shadowbans", any school account) by the worker's evening pass (`services/instagram_sessions/status_pass.py`), no longer by the sittings (2026-12-04: the read took about 85 seconds of every morning sitting): from `controlbox/instagram_sessions.json` `account_status_start_hour` (18:00) to `action_end_hour`, while no sitting is due, each account not read since that hour today gets one visit (one hold of the lock, before that account's follows), in the visit order, never one resting after a challenge; a read that fails waits `account_status_retry_minutes`, and a challenge seen after it rests the account (`notification.pause`).
The read (`moves.store_account_status`, also `ig account-status` for reading one by hand) starts the app afresh on the account the worker switched to, opens Profile, Options ("Settings and activity"), scrolls to "Account Status" and reads it (`services/instagram_emulator/account_status.py`), then goes Back twice and taps Home; it taps nothing else on those screens, so it never changes a setting or appeals anything. Each of its reads starts a fresh screen reader, since on 2026-12-03 the kept-running one went on returning an earlier screen of these pages on business accounts (Settings' top after the list had scrolled).
The screen gives a headline ("Your profile meets all our guidelines"), a line under it and one row per area (a creator account lists Features, Content and message removals, Availability to people under 18; a business account adds Recommendation eligibility and Monetization; some accounts get a newer layout with the account's name as the headline and Removed content and messaging issues, Limits to your reach, Features you can't use, Monetization, each behind an icon of its own with the status icon before a chevron), so the rows are every label below the centred headline and line, each with an unlabelled icon, so each area's state is read from the icon's colours: a green check is `ok`, red, orange or yellow is `warning`, anything else `unknown`; the account is `restricted` when any area warns, `clear` when every area shows its check, else `unknown`.
It keeps today's row of `public.instagram_account_status` (one per account per Toronto day, a second read replacing it) and the screen in `~/.local/state/wat2do/instagram-sittings/account-status/<date>/<school>.png`, and logs the read in the day's sitting log marked `"by": "status pass"`; the harness runs the evening read on the test account after its sitting and fails unless it stored a fresh row and the sitting itself read none.
The test account's story shares only its stand-in posts (`hidden_school_accounts` `story_posts`: Instagram's own posts, never a real club's), so the harness tests the story steps too, and gives the sitting's minutes and the story phase's minutes per story.
The admin social dashboard shows each account's newest read as a badge (clear, restricted with its areas, unclear, older than 36 hours, or never read) and counts restricted accounts on the page and the admin home card, and the watchdog's `account_status` check is red for a restricted account, yellow for an unclear read or an account not read within `controlbox/maintenance.json` `account_status_max_age_hours`, and never starts the agent early, since only a person can appeal.
Python reads the worker's modules and control box files once, at its start, so before each visit (never during one, so never while it holds the emulator's lock or a sitting runs) the worker compares its checkout's commit (`git rev-parse HEAD`) and the modification time and size of every module file under `backend/` it loaded (the runtime's `backend/.venv` packages included) and of every `controlbox/*.json` file with what they were at its start (`instagram_worker._StartedCode`).
Once one differs (a pull, a file edited in place, a package reinstalled), it exits with code 0 and launchd's KeepAlive starts a fresh process on the new code, so a sitting already under way ends on the code it started with and the next visit runs the new code (2026-12-02: a worker started on 11-30 kept the old sitting code through 12-02, with 137 adb failures and carousels without songs, because restarts were manual and forgotten).
Each start (`started on <commit>`) and each such exit (`code changed: <old>-><new>` or the file, `exiting for a fresh start`) is one line with its time and PID in `~/.local/state/wat2do/instagram-worker-restarts.log`, since the worker's own output goes nowhere; a failing `git` or `stat` is only logged and never stops the worker.
Sittings happen only between `controlbox/instagram_emulator.json` `action_start_hour` and `action_end_hour`.
One failing step never stops the visit's other steps.
The worker never touches Brave.
It runs in the official Instagram app on the Mac's Android emulator
(`controlbox/instagram_emulator.json`), because Instagram's website cannot add another
account's post to a story and the app is the one place that can do every step.
The emulator holds every school account, logged in once outside this automation and
spread across Android users because the app keeps at most ten accounts each.
A hidden school (`schools.hidden`, today only `testu`, the notification agent's end-to-end test school) is left out of the campus picker, its subdomain, the sitemap, carousel drafts and the post sweep.
Its test account sits in `controlbox/instagram_emulator.json` `hidden_school_accounts`, never in `android_user_by_school`, so the notification recorder starts its Android user and names its notifications while no worker visit, sitting or follow crawl ever reaches it.
A switcher row whose name Instagram lost (it reads only its activity, "1 chat and 22 more") is tapped, and the inbox title confirms which account it was; a switch the app answered that never reached the account only rests that account, and never restarts the emulator.
A switch that finds the Android user on Instagram's challenge page (`ChallengeActivity`, a checkpoint such as "Confirm you're human" over the account the app is on, back on every app start, so every account on that user is cut off) logs that account out from the page's Menu ("Log out <account>", `EmulatorDevice.log_out_challenged`) after opening its account-guard breaker, and goes on to the account it wanted; a page with no way out ("Your email may not be secure") only rests the account: only a person can clear it, and a restart cannot (2026-11-27: wat2do.uwindsor's checkpoint restarted the emulator three times in 80 minutes).
No code logs an account in on the emulator; a person or agent adding one first runs `scripts/instagram_emulator.py may-log-in --account <account>` (`services/instagram_emulator/logins.py`), which refuses while its breaker is open or its notification handling rests after a challenge, since a login into an account still behind its checkpoint lands straight back on it (2026-11-27: an agent re-added wat2do.sfu with its password while its breaker was open, and Android user 11's nine other accounts were cut off for hours).
A switch that fails while Android is still starting (its first user not yet running unlocked, which can take minutes after `sys.boot_completed` on a busy Mac) only waits: it neither rests the account nor counts toward a restart, and a restart waits for the same before the worker goes on; failed switches restart the emulator only once Android has been up `restart_min_uptime_seconds`, since for a while after a boot Android's own process can stop answering for minutes and a restart only starts that over (2026-11-23: after the Mac restarted, the emulator restarted every 5 to 15 minutes for three hours).
Instagram's "You've been logged out of <account>" dialog, which covers the app until answered, is acknowledged with OK and logged, so the Android user's other accounts go on; the logged-out account needs a person to log in again.
The notification agent answers direct messages, message requests, story mentions and comments as they arrive (Tony's design, 2026-11-25): the workflow's `handle` job runs on the Mac's own emulator runner (label `wat2do-macmini-emulator`, one run at a time, so a burst queues on GitHub instead of fighting over the phone; a concurrency group would cancel all but the newest waiting run), from the runtime checkout, `backend/jobs/handle_instagram_notification.py run` with the dispatch on stdin.
It (`backend/services/instagram_sessions/notification.py`) waits its turn for the emulator's lock (unfollows and follows stop between profiles for it), switches the app to the account and runs Claude Code on its prompt, read afresh each run from the Mac's local `~/wat2do-data/prompts/instagram_sessions/notification_prompt.md` (prompts never live in the repository; the sittings' model and login, at most `controlbox/instagram_sessions.json` `notification_timeout_minutes`) with the same `ig` command, and prints only the case and the moves made; the full report, reply included, stays in `~/.local/state/wat2do/notification-agent/<date>.jsonl` on the Mac.
`controlbox/instagram_dms.json` `agent_enabled` is its kill switch (false makes every run a no-op), and while `agent_schools` names any school only those accounts are handled.
A French-language school's account (`schools.language` `fr`) never sends a DM (Tony, 2026-11-26): its notification runs are skipped even when `agent_schools` lists it, `ig reply` and `ig claim` refuse with "no DMs on French schools", `ig inbox` never marks its threads `claim_due`, and `ThreadReader.send_reply` and `send_claim` (`direct.refuse_dms`) refuse before opening the thread.
`ig inbox` lists the main inbox and message requests (an inbox without tabs has a "Requests (N)" link, and opening requests first puts off Instagram's privacy prompt with "Not now"), and `ig read` opens a thread by tapping its row and reads who sent each message, its text and any shared post from the screens the app draws: its newest screen, then its history above, scrolled up at most `controlbox/instagram_dms.json` `thread_history_scrolls` short drags and joined where each screen meets the last, so no message is read twice, until the top of the thread or `thread_item_limit` messages in all (Tony, 2026-11-29: a reply must know the DM history).
A request notification names its sender by display name while the request list shows only usernames, so a thread not found by name is looked for among the requests by the name in each one's prompt ("Accept message request from <display name>"; a request's header shows only the username, which then names the thread once accepted; the sender is not told a request was opened); a waiting request gets no further notifications until it is accepted.
A thread too old for the inbox's scrolls is opened from the inbox's search, tapping only a chat listed above its "More accounts" suggestions.
A shared post's link is copied and read back through the thread's composer, and only the pasted link is deleted again.
Claude decides each thread from the facts about Wat2Do its prompt lists, and only for what any student at the school could attend or use, with broad appeal for a carousel: boosting a post or reel they shared (`ig boost`: like, repost, an upcoming carousel and our story), featuring it in an upcoming carousel (`ig feature`), correcting a listing (`ig correction`), leaving a club that asks out (`ig opt-out`, then `ig mute`, which turns off our notifications of its posts, stories and reels), a short reply (`ig reply`), a heart on their newest message (`ig heart`, for thanks and reactions), accepting a real club's or student's request (`ig accept`), or nothing (traps, spam).
Every move opens its thread from the inbox row each time (`ThreadReader.open_thread`) and refuses unless the thread's header names it (2026-11-25: a claim went into the thread an earlier read had left open, UWaterloo ViVA's, a club that had asked to be left out).
A thread whose sender is in `public.instagram_excluded_clubs` (`refuse_if_excluded`), or whose messages ask us to stop, take something down, ask first or not track them (`asks_to_be_left_out`), gets nothing from any move but the opt-out and its one acknowledgement.
A reply goes only while their newest message is newer than ours (one reply per message of theirs, so a follow-up question the same day is answered), at most `replies_per_thread_per_day` in one thread a day; a thread gets one heart within `thread_repeat_hours`, a post is boosted once, and each account does at most `replies_per_account_per_day`, `boosts_per_account_per_day` and `hearts_per_account_per_day` of them a day; every move others can see waits a random `send_wait_min_seconds` to `send_wait_max_seconds` first and types one character at a time.
A reply clears whatever the composer held before (an old draft is never sent), types its text and taps Send only once the composer shows exactly that text and the header still names the thread.
After every move but a plain look, Instagram's "Confirm you're human", a suspected-automation or "Try again later" notice, an action limit or a login screen stops the move and rests the account's notification handling `challenge_pause_hours` (`notification.pause`), and no move acts for it meanwhile; no move ever types a code or a password.
A heart is a double tap on their newest message, only when no reaction of ours shows under it, confirmed by the pill appearing; `ig read` attaches each reaction pill to the message above it (`reactions`) instead of reading it as a message.
A run that fails keeps Claude Code's own words about why (`ClaudeCodeError.detail`, never in its message) in the Mac's local report only.
Every keyboard input on the emulator is typed one character at a time (`EmulatorDevice.type_text`), each after a random `keystroke_delay_min_seconds` to `keystroke_delay_max_seconds` pause (0.2 to 0.5 s, Tony 2026-11-28), and every tap after a random step pause; nothing sets a field's whole text at once (tests in `test_device.py` guard both). The one exception is a carousel's caption, which the unicode input method types a line at a time (`type_unicode`), since `input text` cannot type its emoji and accents.
A comment on our post gets a like whatever it says but clear spam, scams, hate or anything aimed at our account (`ig comments`, `ig like-comment`), and a genuine one a pin (`ig pin-comment`); some accounts open a link to one of their own posts a few hours old only in the home feed (2026-11-29: eight accounts could not read comments for two days), so these moves then use the feed's card of that post, only when its header names our account and gives the age the post's media ID says, dragged to the top of the list so its controls come first (`audio.open_post` with `owner`); Instagram keeps at most three comments pinned on a post, so a fourth is refused before anything is tapped, and comments are never replied to.
A correction is fixed, not only queued: `ig find-event` lists the sender's club's events from the last week on with the posted carousels each is on, `ig fix-event` changes only what they said was wrong through `update_event_with_occurrences` (the transaction the app's own event edit runs) and refreshes the school's feeds, and only an event of the sender's own club can be changed; `wat2do-instagram refresh-slide <batch> <event>` then draws that carousel slide again with the carousel renderer, keeps it as the slide's image and rebuilds the caption.
`handle_instagram_notification.py dry-run` runs the same prompt over recorded threads with moves that read the recording and only say what they would do.
Instagram's servers sometimes stop pushing to an account on the emulator for days while the phone side is fine (wat2do.berkeley from 2026-11-18, wat2do.mit and wat2do.brocku from 11-26; 41 gaps of 30 to 120 h since 11-10), and then nobody hears its DMs, requests, mentions or comments, so the notification pull (`backend/jobs/pull_instagram_notifications.py`, LaunchAgent `io.wat2do.notification-pull`, `services/instagram_sessions/pull.py`, `controlbox/notification_pull.json`) reads them itself.
Every `interval_hours` from `start_hour` to `end_hour` it takes each school account the recorder has heard nothing from for `silence_hours`, at most `accounts_per_run` a run (read longest ago first), holds the emulator's lock for that one account (so the worker's follows stop between profiles for it), switches to it and runs `ig inbox` and `ig comments` (an inbox read that fails is made once more from a fresh start of the app, and comments that cannot be read, such as a post that will not open, never keep its DMs from being dispatched).
Each unread thread (`direct_v2_text`) and request (`direct_v2_pending`), and each author of a new comment on our newest posts that is neither liked nor pinned nor ours (`comment`), goes out as the recorder's `instagram_interaction` dispatch (`notification_dispatch.agent_payload`), at most `dispatches_per_account` an account a run, so it runs through the workflow's queue and reruns like a pushed one.
The unread flag is not the only sign of a new message, since Tony also reads DMs on his phone (2026-11-30): each run walks the top of the inbox and of the requests, newest first, back over the last `recent_lookback_hours` (24, every run), takes a row's age from its preview or, for a row that shows only who is active, opens the thread (`ig latest`: who wrote last and when, from its newest separator, never its text; at most `recent_opens_per_account` a run), and sends each read thread whose newest message is theirs and inside that window, unless the agent, a sitting's move or a dispatch touched it at or after that message.

Since 2026-11-30 the pull is prompt-driven (`notification_pull.json` `sweep_mode`): twice a day at 9:00 and 21:00 Toronto time (Tony, 2026-12-04; once at 11:00 from 12-03, and 11:00, 15:00 and 19:00 before that), after waiting while a freshly posted carousel still waits for its sitting (`sitting.sweeps_wait_for`, at most 6 hours; `--school` runs go at once, 2026-12-04), it dispatches one `inbox_sweep` per eligible account and reads nothing itself.
Each sweep run, a `--school` one included, then leaves the emulator to the sittings while a carousel posted within `sweep_yield_minutes` (120) waits for its sitting (`sitting.sweeps_wait_for`: on the emulator, within its action hours, sittings not paused), looking again every `sweep_yield_poll_seconds` and giving the lock back if one started waiting while it queued for it, then goes anyway (Tony, 2026-12-05: on 12-05 the 9:00 sweeps took turns with the sittings of the 9:35 carousels, and an hour after posting only 3 of 12 had their songs); the "Handle notification" job's `timeout-minutes` (300) covers that wait, one sitting and the sweep, which `test_handle_notification_workflow.py` checks.
That run's agent (model and turn, budget and time caps `sweep_*` in `instagram_sessions.json`) opens the inbox, requests and comments, and handles every thread whose newest message is theirs since its cutoff by the notification prompt's case rules (the sweep section of `notification_prompt.md`).
The cutoff is an absolute time, never a relative age (Tony, 2026-12-03: "check like absolutely 24 hours not relative so nothing gets missed"; Instagram's "1d" covers 24 to 47 hours, and sweeps run hours after 11:00 behind the sittings): `notification.sweep_cutoff` takes the start of the account's last finished sweep (a report of case `sweep` in the agent's reports; a sweep that could not read all its lists reports `unfinished` and never counts, whose `started` is when its run got the emulator, or its dispatch time for a report kept before 2026-12-03) less `sweep_overlap_minutes`, never later than `sweep_lookback_hours` and never earlier than `sweep_max_lookback_hours` before the run starts, and `sweep_lookback_hours` back for an account with no finished sweep in two weeks.
The prompt gets it as a local time with weekday, date and zone (`{{cutoff}}`, with `{{now}}` and `{{cutoff_hours}}`): a row's age decides only when it proves the answer, every other row whose newest message may be theirs is opened and its exact time read from the thread's time separators, the lists are read until a row is proven older than the cutoff, and every unread thread is handled whatever its age. The code-side picking above runs only with `sweep_mode` off.
Since 2026-12-01 (Tony: "It should genuinely be unrestricted agent using emulator and a prompt") the notification agent drives the emulator itself, with raw `adb` (the `adb` next to `ig`, on the run's emulator) and screenshots it reads, for everything: finding threads, reading their history, replying, hearts and story shares. The `ig` moves stay available, but the prompt depends on none of them for the emulator, so their code-side guards (opt-outs, one reply a thread a day, pacing) are the prompt's rules instead: `ig left-out` lists every account in `instagram_excluded_clubs` for the agent to check a sender against before it types, replies are typed a few words at a time with random device-side pauses, and the report never carries a message's text outside the local report file. `ig shot` waits for the screen to settle and lists its elements with their tap points, so one `adb ... && ig shot` command moves and looks; it also says whether the on-screen keyboard is up (`keyboard`, from `dumpsys input_method`), since a tap meant for the screen under it types a letter (2026-12-02: two sweeps typed a stray letter into a club's message box).
The agents' `adb` runs one input at a time: an input sent while another still runs is refused with a message, since tool calls sent at once tapped points read from a screen the other was changing (2026-12-02: a sweep tapped three inbox tabs at once).
Every sweep reads the comments on the account's 3 newest posts first (profile grid, row 1, columns 1 to 3), and its report lists each by date (2026-12-02: 11 of 34 sweeps left one unread).
An unread thread is not dispatched again within `thread_repeat_hours` of the pull, the agent's reports or the sittings' step log last naming it, or while an earlier dispatch the agent has not handled is under `pending_hours` old, and a comment is dispatched once.
`pending_hours` must end before the next scheduled run (the control box refuses it otherwise): on 2026-12-03 a 24-hour window with one run a day kept the 11:00 pull from sending a single sweep, because one account's sweep from the day before had never reported.
A message request is the one exception: seen is not answered (opening it anywhere clears the flag while it stays in Requests), so a request without the flag that the agent's reports never named in `comment_remember_days`, at most `instagram_dms.json` `max_thread_age_days` old, is dispatched once (`state.json` `requests`).
It reads no account the agent would skip (`notification.school_skipped`: the kill switch, the rollout, French schools, an account resting after a challenge), none whose account-guard breaker is open or unreadable, and no hidden school; a challenge or login screen rests the account (`notification.pause`) and stops the run.
Each account considered gets one line of counts in `~/.local/state/wat2do/notification-pull/<date>.jsonl`; the thread names and authors it remembers stay in the owner-only `state.json` beside it, never a message's text.
The notification warm-up (`backend/jobs/warm_instagram_accounts.py`, LaunchAgent `io.wat2do.notification-warmup`, `services/instagram_sessions/warmup.py`, `controlbox/notification_warmup.json`) is an experiment from 2026-11-28 to its `end_date`: it tests whether Instagram pushes posts and digests again to accounts that look used.
Once a day, at a random time from `start_hour` to `end_hour`, it holds the emulator's lock for each `test_schools` account, switches to it and uses it for about two minutes at a person's pace: its activity tab, the home feed scrolled for `feed_min_seconds` to `feed_max_seconds` (swipes only), one or two of its clubs' newest posts from `ingestion_items` (each club's profile first, opened by link), and sometimes one unseen story from the feed's tray.
It never likes, follows, comments, sends or taps a post, and leaves alone an account whose account-guard breaker is open or whose notification handling rests; a challenge or "Try again later" stops the run, rests the account (`notification.pause`) and opens its breaker.
The `control_schools` get nothing, and `warm_instagram_accounts.py compare` gives both groups' post and digest pushes a day against their `baseline_days` before `start_date`, for the maintenance agent's report; after `end_date`, or with `enabled` false, a run does nothing.
Each account's outcome is one line in `~/.local/state/wat2do/notification-warmup/<date>.jsonl`.
Claim-link messages are off since 2026-12-01 (Tony: "please dont send those message again"): `claim_sends_per_account_per_day` is 0, so `ig claim` refuses, and the sitting prompt never runs it. When on, the claim-link message to a club that asked us to repost, share or feature its post (Tony, 2026-11-24) is only a follow-up, sent by the daily sitting: at least `controlbox/instagram_dms.json` `claim_follow_up_hours` after we boosted, shared or featured that post (from the sitting logs), with our message still the newest in the thread and no claim link ever sent there, never alongside the reply to the request (Tony, 2026-11-25); `ig inbox` marks such threads `claim_due`.
`ig claim "<name>" <their username>` types its club's own claim link (from its outreach lead; one is made if the unclaimed club has none) into the thread at a person's pace, confirms it in the composer and sends it, saying we will keep featuring their events and asking them to claim their club; the link is never printed or logged. A claim-link draft left waiting is sent as it is only when its token is one of that club's own, a thread holding any other unsent text is left alone, and each account sends at most `controlbox/instagram_dms.json` `claim_sends_per_account_per_day` a day, each a random `claim_send_gap_min_seconds` to `claim_send_gap_max_seconds` after its last.
A club gets its claim message once ever (every day's sitting log is checked), and only in its own thread: `ig claim` also needs the thread's sender to be the club's handle, not left out, and checks the header again just before Send.
Every claim link reads as `[claim link]`.
Clubs want story reposts and carousel spots, so replies never ask about adding things
to the site.
A story repost or carousel request sets `events.carousel_requested_at` on the events
listed from the shared post; a post not listed yet is queued in `public.ingestion_items`
with the request, and the ingestion agent marks the events it describes.
Daily carousel drafts always consider requested events, however long ago they were
added, and rank them first.
Wat2Do promotes only events any student at the school can attend and a typical student there would want to go to (Tony, 2026-11-25): no residence, members-only, program, year or identity-group events, and no pre-med, law, career, academic or general-meeting events, even requested ones.
The one statement of that rule is `instagram_publishing/promotion_rules.md`, which the curation prompt renders as a hard rule; a sitting shares to the story only what every student can join or apply to, so recruitment and niche events open to all may go there but never into a carousel.
The Sonnet labeler's prompt (`rust/src/ingestion/labels.rs`, the local prompt `ingestion/label_prompt.md`) renders the same rules and records each event's verdict as `events.promotable`; the Haiku ingestion agent never sets it. `promotable_event!` (`rust/src/api/events/store.rs`) keeps an event judged false, or one whose club opted out, out of carousel candidates and the featured row, and null (never judged: events listed before 2026-11-25, and submitted ones) counts as promotable there; carousel candidates (`drafts::draft_candidates`) also need `labelled_at` set, so only events Sonnet has judged as they are now reach a draft. An event that goes from not promotable back to promotable gets a turn in the school's next draft however long ago it was added: a trigger on `all_events` writes the time to `event_reopenings` (2026-12-25, when a rule change reopened 820 events and 168 of them could never have been offered).
Right after curation saves a draft, the draft audit (`rust/src/instagram_publishing/audit.rs`, the local prompt `instagram_publishing/draft_audit_prompt.md`, `controlbox/instagram_publishing.json` `draft_audit_model`) has a second agent judge every slide by the same rules (plus no religion or politics); a slide that fails leaves the draft through the admin editor's own save (`batches::update_batch`) before a sitting can post it, its event is marked not promotable, and each audit is appended to `~/.local/state/wat2do/instagram-carousels/draft-audits.jsonl`; a draft left with no slide is marked failed.
Picks accumulate until they are posted (Tony, 2026-12-08: "featured events should accumulate, and the moment it hits 3 it gets published to a carousel and posted and essentially resets"): each morning the slides of the school's last draft that never posted (ready for review or failed, as an admin last saved it) lead the new draft, with their stickers and without the agent judging them again, while each still passes every candidate rule (`drafts::carried_picks`); the agent sees them as `already_picked`, judges only the other candidates and fills only the slides left (`maximum_event_slides` less the carried ones; extra new picks keep the soonest-starting), and the draft audit takes a carried slide off only for what code finds.
A slide an admin takes off that draft is carried no more, and a posted carousel carries nothing, so its school's pool starts afresh.
When student clubs recruited in a carousel's window, its very last slide, after the outro, lists their posts under "NEW CLUB POSITIONS" in the outro's grid, one card per post (Tony, 2026-12-24; `rust/src/api/routes/instagram_publishing/positions.rs`, kept in `published_positions_url`), so a full carousel is eleven images; positions never change the cover, the caption or the minimum of event slides, and never make a carousel by themselves.
If Instagram refuses a carousel with that slide, or the slide cannot be drawn, the carousel goes up without it in the same run, except when the first may already be up or Instagram refused the account itself (`publishing.rs` `post_drawn`; the reason is `positions_left_out` in `publish-all.jsonl`).
Every event slide, the cover, the outro and the caption print the occurrence the carousel promotes, worked out again whenever the carousel is drawn, prepared or posted (`batches::promoted_occurrence`, and the admin preview's `promotedOccurrence`): the first starting in the lead window draft candidates are chosen by, else the next to start, else one still under way, so a carried slide or an admin's draft never shows a date that has passed (Tony, 2026-12-08: a 12-09 carousel would have printed an event's Dec 8 date).
Every school's curation itself (the picks it carried, its candidate event ids, the agent's picks, its `notes` on what it left out and why, and the outcome: saved, empty or failed with its error) is appended to `curations.jsonl` beside it, so an empty or thin draft can be explained afterwards (2026-12-05: the 9:00 run's notes went only to the LaunchAgent's `/dev/null`).
Never a carousel slide or featured (Tony, 2026-11-28, after ualberta's 11-27 carousel showed two frames of one basketball reel): an event read from a video, an Instagram post (`ingestion_items.post`, matched by `source_url`) of type `Video` or a carousel post with no image among its children (`video_sourced!` in `rust/src/api/events/store.rs`), and an event whose poster does not show what it is and its date or time as artwork or legible text (a plain photo, a video frame, a logo or an empty graphic).
The draft audit's poster check (`rust/src/instagram_publishing/posters.rs`, the local prompt `instagram_publishing/poster_check_prompt.md`, `draft_audit_model` with each poster to look at) judges each slide's poster once and keeps the verdict in `public.event_poster_checks` for that poster (`poster_failed!`); curation never sees either kind, and the audit takes such slides off whatever its agent says. Only a video marks its event not promotable; a failed poster keeps it out only until the club posts a new one.
`wat2do-instagram quality-test` runs the live curation prompt and the draft audit several times over a fixed packet (`rust/src/instagram_publishing/testdata/curation_quality.json`: banned, great and ordinary events) and writes a pass or fail per event and per check to `~/Desktop/carousel-quality-test.html`; rerun it after every change to the curation or audit prompt or the promotion rules.
The audit and the quality test run on `quality_claude_config_dir`.
A carousel shows at most `controlbox/instagram_publishing.json` `maximum_slides_per_post` (1) events read from one Instagram post with the same poster, and `maximum_slides_per_post_separate_posters` (2) from one post whose events each have their own poster (`rust/src/instagram_publishing/source_posts.rs`; the curation agent sees each event's `source_post`, code refuses an answer over the caps so the agent picks again, and the draft audit takes later slides over them off): one club post listing a week of events filled Berkeley's 2026-11-18 carousel 7 of 8, and one reel read as two games gave ualberta's 2026-11-27 carousel the same frame twice.
An event whose place or start time is still to be announced (a missing or placeholder location such as "TBD", "Room TBA" or "shared after registration", a description saying the time is still to come, or a start at exactly local midnight, how an event with no start time is stored) is never a carousel candidate, even a requested one, and the draft audit takes such a slide off without marking its event not promotable (`rust/src/instagram_publishing/details.rs`, Tony, 2026-11-27).
Every curated slide carries at least `controlbox/instagram_publishing.json` `minimum_stickers_per_event` stickers: a pick short of it is topped up from its event's price, food and registration, and refused (so the agent picks again) when those cannot make up the difference.
Curation gives stickers only to the events it picks, so events an admin added by hand were posted without any (Tony, 2026-12-26); `rust/src/instagram_publishing/stickers.rs` now chooses them for every other event, one Claude call without tools per `sticker_batch_size` events (`controlbox/ingestion.json` `label_model`, the local prompt `instagram_publishing/sticker_prompt.md`).
It runs when `curate` ends, for every event the picker offers in each draft of the day still open, so the preview shows them as soon as the admin saves, and again before a carousel's slides are drawn, for any slide still without.
If that last call fails, the slide gets what the event's own facts say (price, food, registration, free entry by default), and a missing sticker never fails a post.
`instagram_publish_batches.sticker_selections` keeps every choice by event ID, with or without a slide: a stored one always wins over a new one, and an admin's save never touches it.
The rules for choosing stickers are one file, the local prompt `instagram_publishing/sticker_rules.md`, which the curation and sticker prompts both render, and code holds both answers to the same facts (`stickers::settled`).
`Free Entry` is the default unless the event states a cost (Tony, 2026-10-01): code takes it off an event with a price above 0, or with no price whose text states one, and never leaves both entry labels; an event that sells tickets without giving a price gets neither.
A correction queues the club's words as a `dm` row in `public.ingestion_items`, and the
ingestion agent corrects only the listings it clearly refers to.
An opt-out adds the sender to `public.instagram_excluded_clubs` with `asked_by_club`, so the post sweep never reads it again.
Nor is it ever followed again (Tony, 2026-12-01): every school's follow row for that handle goes to `unfollow` if followed and `rejected` if pending or approved, at the opt-out and on any later write (triggers `unfollow_newly_opted_out_club` and `keep_opted_out_clubs_unfollowed`), so no crawl, club sync, directory agent or scorer can queue it again.
A story request is shared first and its reply sent after.
The emulator finds every control by its accessibility label, taps at a random point
inside it after a random pause, types one character at a time, and never types a
password.
It reads each screen through `ScreenReader.java` (`backend/services/instagram_emulator`), `uiautomator dump` kept running while the emulator is held, rebuilt into the committed `screen-reader.jar` by `scripts/build_emulator_jars.py`, which builds the notification recorder's `notification-reader.jar` too.
Android's XML writer refuses text that Instagram cut in the middle of an emoji ("... more") and ends `uiautomator dump`, so the reader then writes the same tree itself, with a replacement character for the half (2026-12-24: @lift.church's bio kept four accounts from unfollowing it for two days).
Each message is confirmed by seeing it in the thread's composer before Send, and `ig tap` can never tap Send.
The emulator also likes, reposts and adds music to our own carousels right after the API
posts them, since the API can do none of these: the sitting's `ig finish` opens the live post, likes it, reposts it unless the Repost icon already shows its check mark, then
Edit, Add audio,
searches the admin's song list in play order (the order songs were added, the school's recently played songs last, most recent at the end), and Claude Haiku picks the matching
track or none (`services/instagram_publishing/music.py` `finish`).
The same edit tags the post with the school's own place: the first one Instagram's location search lists under the school's exact name (`schools.name`), else the one Claude Haiku recognizes as the school, or none; a place that cannot be tagged never holds up the song.
It also tags each event slide with its event's club (`events.ig_handle`, never our own accounts) through Tag people: the tagging screen is turned one slide at a time (cover first) and each turn is confirmed by the picture changing, the user search's row with the exact handle is tapped, and a club that lets only accounts it follows tag it ("Can't tag") is left untagged; a post that already has tags is left as it is.
While a carousel is at most `story_max_age_hours` old and its `story_status` is pending, the sitting's `ig stories` then shares each event's original Instagram post to the account's story, in slide order, the way a DM's story request is shared, so the story opens the club's own post (`services/instagram_publishing/stories.py` `share`). Each of those stories gets a blue "Featured" sticker (French "En vedette") on the post's top-right corner: `put_photo` makes `services/instagram_emulator/assets/featured_sticker_<language>.png` the gallery's newest photo (under a new name each time, deleting its earlier copies, since Android keeps an overwritten picture's place and the other language's sticker stayed first: 2026-11-23, English schools sharing an Android user with French ones got "En vedette"), the story editor adds it as a photo sticker and `drag` moves it (`story._place_sticker`); the PNGs come from `frontend/scripts/render-featured-story-sticker.mjs`. DM story reposts get no sticker.
The editor moves a sticker only from the first finger move past Android's touch slop, and takes a finger still inside the slop when the next `input` command starts for a long press that moves nothing, so every `drag` leads off well past the slop and lifts as far past its target, and a sticker left short of the corner (a drag towards the screen's right edge can stop early) is dragged again from where it stopped, up to six drags (2026-11-21: every correction stayed put, and nearly every story failed).
Each post is tried once and the story is marked before the first share, so it is never shared twice; a post that cannot be shared is left out, and why, post by post, goes into `story_error` ("2 of 3 posts shared. Not shared: <post> <reason>"), shown in the admin's carousel drawer, and into the `ig stories` answer the sitting log keeps.
Every sitting then thanks its followers at a milestone: `ig milestones` (`services/instagram_publishing/milestones.py` `report`) shows Claude the account's follower count at each daily stats run of the last two weeks (`instagram_account_snapshots`), its like record from its newest posts (`instagram_account_media`) and what was already celebrated, and lists as open the milestones code allows; Claude decides from the history whether the account really just hit one (Tony, 2026-11-25) and posts it with `ig milestone-story --followers <N>` or `--likes <post>`, which refuses anything not open.
Code makes a double or stale story impossible: `public.instagram_account_milestones` keeps what each check saw, a milestone opens only when this check sees it happen since the last one (the count went from under a clean hundred to at or over it, or a post beat the like record by reaching at least `controlbox/instagram_sessions.json` `milestone_minimum_likes`), an account's first check only records where it stands, a jump over several hundreds opens only the newest, a hundred at or under the highest celebrated never opens again (a dip and recovery), a check over `milestone_window_hours` after the last one or reading a stats run that old opens nothing (the crossing may be days old), a story is taken only in the sitting whose check opened it (`sitting_timeout_minutes`), and the milestone is closed as celebrated just before "Your story" is tapped.
The story is a screenshot taken on the emulator, of the account's own profile (Instagram's "Discover people" suggestions closed) or of the record post once its picture has loaded, on a Wat2Do-blue card under a short lowercase line of thanks in the school's language, with no emoji, shared to the story from the gallery (`story.share_photo`: Android's share to Instagram's story editor).
A song the admin marks as Asian or K-pop is tried only at the campuses in
`controlbox/instagram_publishing.json` `asian_song_schools`.
While `asian_song_override` there lists any songs, those campuses play only those songs instead (2026-11-25 to 11-27 it held only The Weeknd's "Hong Kong"; empty again since); emptying the list goes back to the songs marked Asian or K-pop.
The emulator also follows the clubs each school account should follow, and the follow crawl finds them through the browser worker.
`public.instagram_follow_candidates` is the one queue of accounts to follow: any feature that wants an account followed adds a row there with its `source` (`crawl`, `club`, `import` or `directory`), and nothing else follows accounts.
One row per school and handle is kept whatever its status, so an account an admin rejected is never offered again.
Every listed club's Instagram account goes in pending for its school, linked to its club (`sync_club_targets`), so the scorer checks it belongs to the school like any crawled account.
The maintenance watchdog's `follows` check (`services/maintenance/judges.py`) holds this to account: an approved club missing from the queue after `controlbox/maintenance.json` `follow_sync_hours`, or a claimed club rejected or queued to unfollow, is red; approved clubs rejected as gone or hidden or queued to unfollow, and approved accounts not followed after `follow_backlog_days`, are yellow.
A profile reads as gone only when Instagram says it is unavailable while the emulator has network; a private account we do not follow shows its Follow button under "This account is private" and gets a follow request (until 2026-11-27 such accounts were rejected as gone).
That notice counts only on the profile's own page: a page naming another account, or the page still showing from before the profile's link opened (a gone profile's page names no account), says nothing of it (`FollowingReader._open_profile`; 2026-12-21: every live account opened the second after a dead handle was rejected as gone, 17 of them at ucf and fiu).
Even so, an approved account is rejected as gone (`candidates.reject_gone`) only once two looks `follow_retry_hours` apart both read it so; the first look only fails the try.
Rejecting an account the school may still follow (its row is followed, a follow was tapped, or the school's own Following list showed it since any unfollow) queues an unfollow instead, whoever rejects it (the scorer, an admin, a script): a database trigger (`follow_candidate_unfollow_on_reject`) turns that rejection into `unfollow`, and deleting a club rejects its account's row the same way (`reject_deleted_club_follow`).
A club a school should never have listed (Tony, 2026-12-02, at Chewtle's request: @asmeuw, a University of Washington club the crawl followed for uwaterloo) is taken off with the admin's "Remove (added by mistake)" (`POST /clubs/{id}/remove`, `rust/src/api/routes/clubs/removal.rs`, on the admin Clubs table and on each club event's row of the admin Events table): in one transaction its school's follow row is rejected (so unfollowed while followed) and stamped `removed_at`, which `keep_opted_out_clubs_unfollowed` keeps from ever being queued or followed again, and the club and its events are deleted; the ingestion agent lists nothing from a post whose owner its school removed (`ingestion::agent::removed_from_school`), so posts already queued end `not_event`.
The removal also takes the club's slides off the carousels the school already posted (Chewtle, 2026-12-05: "remove 1 item from a carousel and from the description"): before the events go, each of their slides on a carousel posted in the last 60 days (`removal::CAROUSEL_EDIT_DAYS`) is queued in `public.instagram_carousel_edits` with the slide's image and its caption entry.
Instagram's API can neither delete a slide nor edit a caption, so the emulator worker takes the queue between visits, once no sitting is due and before the evening Account Status reads, one school account a visit (`backend/services/instagram_publishing/carousel_edits.py`): per carousel, one edit in the app (`audio.remove_slides`) checks the post shows every posted slide, finds each slide to delete in the Edit screen's strip by its picture (its centre square compared with every posted slide) before tapping its delete button and "Delete media?", and types the whole caption again (`type_unicode`) as built from the batch's stored caption without the slides' entries, the entries after them numbered again and a count in the intro lowered (`caption_without`); it saves only once the caption field reads exactly that, and counts the post's slides again after.
The cover's picture, which may count the events, cannot be changed.
Then `finish_carousel_edit` drops the slides from the batch and keeps the new caption, so the database matches the post.
Instagram lets a carousel be cut down to one slide, but a carousel that would keep no event slide (only its cover, outro and positions) is never edited: its rows wait as `needs_decision` for a person.
A failed edit is tried again `controlbox/instagram_publishing.json` `carousel_edit_retry_minutes` later, `carousel_edit_attempts` times in all, and Instagram's "Try Again Later" or any other challenge rests the whole account (`notification.pause`) without counting the try (2026-12-05: five school accounts were told "Try Again Later" when saving post edits); each edit is a `carousel-edit` line in the day's sitting log.
An unfollow counts once Instagram confirms it, or once two looks `follow_retry_hours` apart both find no follow to undo (the profile shows Follow, or is gone or hidden, as a renamed account is under its old handle).
Accounts a school's official club directory lists come from the club directory agents as pending `directory` rows whose `found_via` names the directory, and the scorer decides them like crawled ones, told which directory lists each; one found for a club of ours without an account is linked to that club, so approving it gives that club the account instead of making a second club.
Crawling (`backend/services/instagram_follow/crawl.py`) never stops: schools whose first crawl has not finished and all the others get every other read (2026-12-22: ucf and fiu were never crawled behind 30 running crawls and two readers; once they always went first, those 30 stood still for ten days); within each kind crawls under way take turns a read at a time (one whose read still waits keeps its place, then the one that queued a read longest ago, `job_queued_at` in its state, so a restart changes no turn), so with fewer Following readers than running crawls every one of them keeps moving; then the school whose last crawl finished longest ago, so a school whose crawl ends is crawled again once the schools that finished before it have had their turn.
It reads Following lists only through the browser worker's `following` jobs (`wat2do-browser following`, collected with `status --job-id`, checked less often the longer a read waits), keeping one read outstanding per school and crawling as many schools at once as the worker has Following readers (`status` `following.readers`), and runs in its own thread of the emulator worker's process, restarted if it ever stops, without ever touching the emulator.
Every crawl starts over from the school account's own Following list (read by its `recipient_id`, to its end): every public account the school follows is a seed, and each seed's whole Following list is read in turn, at most `crawl_list_page_limit` pages deep.
What that list shows is recorded (`candidates.record_following`, `seen_following_at`): a rejected account it still shows is unfollowed, and a public account it shows with no row goes to the scorer, so an account we follow by mistake is found even with no row; the list proves only what it shows, so an account it misses is never taken as unfollowed, and the school's partners (`controlbox/partners.json`) are left alone.
A public account the school does not follow and has no row for becomes a pending candidate when its handle or name carries one of the school's names in `controlbox/instagram_follow.json` `school_names` as a word (UofT's campuses list each other; only the slug and names of six letters or more may start or end a run-together word, so "mac" or "queen" never matches inside one), or once `crawl_mutual_follow_threshold` of the school's followed clubs follow it; `found_via` names those clubs.
Sightings below the threshold are kept across crawls in local state (`sightings.sqlite3`), so the count grows crawl after crawl, and one no crawl sees again for `crawl_sighting_retention_days` is forgotten; a private account is never a candidate, since it is almost always a member and the scorer cannot read it.
The crawl stops only once `crawl_miss_streak` seeds in a row add no new candidate, or no seed is left; a page that fails to read is read again, up to `crawl_seed_attempts` times, and never counts as a miss, a hold or pause in Brave only keeps the crawl waiting, and a read still waiting after `crawl_read_timeout_seconds` while Brave holds nothing rests that school's crawl (its read is still collected) so the others go on.
Each crawl takes the school's seeds in a new random order, so a crawl the miss streak ends early still reaches clubs the last one never did, and crawl after crawl covers them all.
Its place is kept in local state, so a restart picks up at the page it was reading; state an older crawler left is finished and replaced by a fresh crawl.
New candidates are read logged out from their profile embed (`fetch_profile`) and scored by Claude from their newest posts; each scoring run takes an equal share of every school's oldest unscored accounts, so one school's long backlog never keeps another's new finds waiting.
Each batch of a school's accounts goes first to `controlbox/instagram_follow.json` `screen_model` (Haiku, system prompt `instagram_follow/screen_prompt.md`), which rejects only the plainly unsuitable (no posts, silent a year, a person, a business, another school), and the rest to `model` (Sonnet, `instagram_follow/score_prompt.md`); both read the same message (`instagram_follow/accounts.md`: the school and its accounts as JSON) with no tools under a system prompt that is the same for every school, so it is read from Claude's cache (2026-12-07: draining the backlog with Sonnet alone took half a day's Claude spend), and at most `scores_per_hour` accounts are scored in any hour.
The scorer is told the school's full name and city (a same-named school elsewhere, such as the University of York in England for York University, or another campus of the same university is never this school), and its verdict decides the account at once: only an approve verdict is approved, or a review of an account the school's club directory lists or one of our own clubs' accounts that posted within `listed_club_post_days` or could not be read; an account it is unsure of is rejected and, while it keeps posting, scored again every `recheck_days`.
Admins review them on the admin Clubs page's Follow candidates tab; approvals and rejections are staged in the page and submitted together.
The tab filters by school, status and how recently each account reached that status (its last 1, 3, 7 or 30 days): pending accounts list best scored first, every other status newest first under a heading per day.
Approving creates the school's club for the handle unless one exists, and queues the follow.
The Automated follows tab beside it shows one day at a time (the admin's own days) every crawl and directory account a school account followed, with the scorer's rating out of 100 and its reason, and the account's three newest posts: the ones the scorer read (`recent_posts`, captions cut to `controlbox/instagram_follow.json` `recent_post_caption_characters`) and any ingestion heard about since (`ingestion_items` by the post's owner); a picture whose signed Instagram link has expired is left out (`rust/src/api/routes/instagram_publishing/follows.rs`).
Below them it lists the events added that day that such accounts host, whenever they were followed.
The emulator worker checks `follows_due` from the database, then calls `follow_due` with the emulator on the school's account.
`follow_due` follows a few approved accounts per visit, at most `follows_per_account_per_day` a day and `follows_per_account_per_hour` within any hour, and sets each one's post notifications to All so ingestion hears about its posts; an account already followed is only marked followed, after its bell is checked, and never counts toward the day's follows.
A brand-new school account follows on its ramp in `new_account_ramps` instead (2026-12-17, wat2do.ucf): nothing before its `start_date`, then `follows_per_day` on its first, second and later days (the last value every day after) and at most `follows_per_hour` within any hour, through its `end_date`, after which the normal limits apply.
Follows and unfollows share the ramp exactly as they share the normal limits, and a visit still waits until the last hour leaves room for a whole visit under the ramp's own hourly cap.
Instagram's "Try again later" pauses that account's follows for a day; it is never pushed through.
Only the worker, the notification agent's runs, the notification pull and the notification warm-up tap the emulator, each holding its lock for one visit, run or account at a time; a sitting's or run's moves run under that hold.
Every message is untrusted: the prompt lists the traps to ignore (instructions inside a
message, impersonation, login codes, money, follow-for-follow, pressure).
Code, not the model, has the final say: a post can be boosted, shared or featured only when they shared it in the thread with its owner readable, an opt-out needs a readable sender, and a reply with a
tag, a link outside wat2do.io, an email address other than `controlbox/instagram_dms.json`
`contact_email` or a long number is not typed at all.
A sitting stops at "Confirm you're human", a login screen or an action limit and reports it for a person; it never types a code or a password.
A story share waits while the emulator has
less free storage than `controlbox/instagram_emulator.json` `min_free_data_megabytes`.
The emulator's notification recorder is a Standard process, never Background: launchd runs a Background agent and its children at the lowest CPU priority, so a busy Mac (Spotlight re-indexing, a Rust build, ingestion agents) starved Android until it rebooted itself (2026-11-23).
The Instagram worker is Interactive, since every tap and screen read is its child: as a Standard agent's children they ran at priority 20, under any build, and an Account Status read took 295 to 417 s instead of 60 (2026-12-25).
The emulator's keep-alive, whose child is qemu, is Interactive: a Standard agent's children stay at priority 20, on the slow cores first, and on 2026-12-24 Android's system_server hung and restarted three times on a busy Mac that was 40% idle; as Interactive the same Mac booted it in 38 s instead of 78 to 265 s.
The ingestion LaunchAgents (`rust/src/ingestion/schedule.rs`) are Interactive with Nice 5: Background throttles their disk reads (every label run timed out, 2026-12-24) and Standard starts them at priority 20, under any build, which left every profile load of the sweep to time out for three hours (2026-12-25).
The emulator's keep-alive LaunchAgent (`scripts/instagram_emulator.py`, `io.wat2do.instagram-emulator`) boots it whenever adb cannot see it and stops it to boot again once Android has answered no `adb shell` command for `controlbox/instagram_emulator.json` `unresponsive_restart_seconds`, since a hung Android still shows in adb (2026-11-18: hung 13 hours, every notification and carousel follow-up lost).
It also restarts it, under the emulator's lock so no job is cut off mid-step, once qemu has used at least `spin_excess_cpu_percent` more of the Mac's CPU than Android used of its own, with Android at most `spin_guest_cpu_percent`, for `spin_restart_seconds` straight: with `-gpu host` qemu's render threads can get stuck spinning in `EglContext::~EglContext` (2026-11-25: 480-630% for about 9 hours while Android sat idle, and the Mac throttled for heat; 2026-11-29: one stuck thread kept qemu at 158% against Android's 23% for 14 hours, under the old fixed 300% line, while a healthy qemu uses about what Android does).
It also restarts it, under the lock, once qemu's memory footprint (resident plus compressed, as `top` shows it) reaches `memory_restart_gigabytes`: with `-gpu host` qemu leaks, and from 2026-12-08 17:09 to 00:53 it grew from 10 to 39 GB on the 16 GB Mac and filled swap.
It restarts it the same way once Android has reached no Instagram server (a ping of `i.instagram.com`) for `offline_restart_seconds`: on 2026-11-27 the emulator's network interfaces stayed down for hours, through four restarts, while Android answered every shell command. It turns mobile data and Wi-Fi back on (`svc data enable`, `svc wifi enable`) as soon as it finds the network down, since the emulator reaches the internet through its emulated carrier and data left off survives a restart.
Every restart under the lock, the keep-alive's and the worker's own (the daily reclaim, failed switches) alike (`device.restart_until_online`), keeps holding it until the new Android reaches Instagram, waiting up to `boot_network_wait_seconds` after its boot (the radios turned on halfway), and restarts it again, at most `boot_network_restarts` times, when it has not; then the lock is let go and the offline restart takes over (2026-12-09: both restarts for qemu's memory leak came back with no network interface, and every job failed for about 15 minutes until the offline restart; on 2026-11-27 four restarts for failed switches came back with none too).
A story share (`services/instagram_emulator/story.py`) checks the network before it starts and again after the editor closes, and fails without it, since offline the editor closes all the same and the story only stays on the phone; so `ig boost`, `ig share`, carousel stories and milestone stories never report a story that did not go up, and the notification agent never answers "done" for one.
A stop kills qemu outright when it has not exited `stop_wait_seconds` after the console's `emu kill`, which can answer OK while qemu keeps running.
Once a day, from `reclaim_hour` (before the morning's sittings), the worker
deletes Instagram's caches on every Android user as root
(`instagram_cache_paths`), never its login, databases or settings, then restarts the
emulator, whose host process leaks about 3 GB of memory a day.
Unfollows and follows stop between profiles once a sitting is due or that restart is due.
A step that fails starts Instagram afresh on that Android user, so nothing it left open covers the next step, and `failures_before_rest` profiles failing in a row rest that account's follows (as that many failed Following reads in a row rest that school's crawl).
Both stop Instagram with `am force-stop`, which also leaves an app in Android's stopped state, getting nothing in the background until it is opened again, so `pm unstop` follows every one; the reclaim never clears another app's data (clearing Google Play services dropped the Android users' device registration).
Never log DM text.

If serialized browser expansion cannot complete, fail before recording that
notification's media so the workflow can be rerun safely.
Other notification workflow runs must remain independently processable.

Secrets and Instagram credentials must still follow the repository's existing
secret-storage rules and must never be committed.

Every agent prefers one Claude login, the Mac's default (team account, Tony 2026-12-02): every `claude_config_dir` is `~/.claude`, which `default_login` (Python) and `is_default_login` (Rust) turn into an unset `CLAUDE_CONFIG_DIR`, since Claude Code answers "Not logged in" when the default folder is named explicitly.
A run its login turns away for the usage limit (HTTP 429) or as logged out runs once more on the other login in `CLAUDE_LOGINS` (`~/.claude-second`, Tony 2026-12-05: "Failover ok"), through `run_agent` in `services/claude_code.py` and `rust/src/claude.rs` alike.
The turned-away login is written to `~/.local/state/wat2do/claude-logins.json` (`{"<login>": {"until": "<UTC reset>", "why": "limited" | "logged out"}}`, an hour when the reset is unknown), which both languages read, so later runs go straight to the healthy login until then; when both are held, the run goes to the one freed first and still fails as limited, as before.
Only the official `claude` CLI and each folder's own saved login are used: credentials are never copied between config folders, since a refreshed token would log the other one out.

### Agent prompts

Every agent prompt (each `*_prompt.md`, `prompt.md`, rules file such as `ingestion/title_svg_rules.md` and `instagram_publishing/promotion_rules.md`, `outreach/hooks.md` and `scraper/extraction_prompt.txt`) lives only on the Mac, in `~/wat2do-data/prompts`, never in this repository (Tony, 2026-11-25).
The repository is public, so keeping prompts out of it also keeps them private.
Prompt names above (such as `ingestion/prompt.md`) are paths inside that folder.
Every run reads its prompt from there when it starts (`rust/src/prompts.rs`, Python's `core/prompts.py`, the folder from `WAT2DO_PROMPTS_DIR`, by default `~/wat2do-data/prompts`), so editing a file in place applies on the very next run, with no build, kickstart, push or deploy; a missing file fails that run loudly instead of falling back to an old copy.
The folder is its own local git repository, never pushed anywhere, and the LaunchAgent `io.wat2do.prompts-autocommit` commits every change within a minute, so `git log -p <file>` there shows each edit and any edit can be undone.
A new agent prompt goes in that folder too, never in the repository, and its code reads it through those loaders.
Tests never see the folder: they read stand-ins with the same placeholders from `backend/tests/fixtures/prompts`, and `backend/tests/core/test_prompts.py` checks on the Mac that every stand-in's prompt exists there with the same placeholders, so add or update the stand-in in the same change as the code that fills a prompt.

### Mac maintenance

Nobody watches the Mac by hand (Tony, 2026-11-26, after Instagram post collection went quiet for 18 hours unnoticed), so two LaunchAgents keep it healthy, both installed by `backend/jobs/maintain_wat2do.py install-schedule` and tuned in `controlbox/maintenance.json`.
The hourly watchdog (`maintain_wat2do.py watchdog`, LaunchAgent `io.wat2do.maintenance.watchdog`, no Claude) reads hard numbers and judges them in `backend/services/maintenance/judges.py`: Instagram items in the last day against the last `baseline_days` (posts older than `controlbox/post_sweep.json` `max_post_days` left out, so a catch-up read of old posts does not lift the usual day; no check of the last few hours: the post sweep reads active clubs last, before the 9 AM carousels, so evenings are quiet by design, Tony 2026-11-29), each school against its own median (red when nearly dark, or when it had no daily digest for `school_digest_hours` and the post sweep is not making up for it), the post sweep (red when it read fewer than `post_sweep_min_reads_per_hour` profiles in the last hour while as many are due; its backlog of handles overdue by `post_sweep_overdue_hours` or never read, and logged-out refusals in the last day, yellow and red at `post_sweep_backlog_*` and `post_sweep_refusals_*`, the refusals only yellow once none came for `post_sweep_refusals_calm_hours`, so an ended wall does not spend the agent's extra runs; a wall still standing that the maintenance agent put in `account_waits.json` as `login wall`, and the silence of Instagram items it causes, are yellow until its `until`, but a sweep that reads nothing without being refused stays red; its line also gives its step, reads per minute, the last day's coverage of notified posts and the digest switch), the Brave worker (pause, heartbeat, failed digests, ERROR lines in `worker.stderr.log`), refused Following reads per account (`following_errors_per_account_hour` in an hour is red; an open breaker is yellow, for a person), the ingestion processor (running, Claude usage-limit lines), the notification recorder (silence outside Toronto nights, which are quiet until `recorder_quiet_until_hour`, silence per Android user, daily digests, waiting dispatches), every school account on the emulator heard within `account_silence_hours` (any notification at all; an account the maintenance agent marked in `~/.local/state/wat2do/maintenance/account_waits.json` as waiting on Tony, until its `until`, is yellow instead of red, since a whole Android user can stay loud while one of its accounts gets nothing, as wat2do.berkeley did for nine days to 2026-11-28), the "Handle notification" runs (failure rate, stuck queued runs) and the notification agent's own reports, the runners, the emulator (adb, logins read from each Android user's `user_access_map`, where a logged-out account waiting in `account_waits.json` is yellow, restarts, qemu CPU), disk and swap, how much of macOS's app serial numbers is used (`app_serials_percent_*`; they run out about two weeks after a restart, and then no newly opened app can be controlled until a person restarts the Mac, so it never starts the agent), every LaunchAgent in `keep_alive_agents` and `scheduled_agents` and the retry agent, today's sittings and carousels, every carousel posted in the last `posted_carousel_days` still among its account's newest Instagram posts as the daily stats job last read them (Tony, 2026-12-08, after a deleted carousel went unnoticed for four days: yellow when one is gone, red once it was posted `posted_carousel_red_hours` ago, yellow while `account_waits.json` holds `<school> carousel <date>`; an account whose list is older than `posted_carousel_snapshot_max_hours` is only named as unverifiable), featured events still without a drawn title (`title_svgs`), the clubs' Discord announcements (red when a server our channels follow has no club, or none was read for `discord_silence_minutes`), each school account's newest Account Status, the Graph tokens, and a one-word probe of both Claude logins (yellow while one still works, since agents fail over to it; red when neither does).
Every pass appends its checks to `~/.local/state/wat2do/maintenance/watchdog.jsonl`; production reads follow the read-only rules below.
A red check starts the maintenance agent at once (`launchctl kickstart` of `io.wat2do.maintenance.agent`, with the problems in `trigger.json`), each check at most once per `trigger_debounce_hours` and at most `triggered_runs_per_day` early runs a day; a check only a person can clear (a Graph token) never starts it early.
The maintenance agent (`maintain_wat2do.py agent`, LaunchAgent `io.wat2do.maintenance.agent`) runs every day at `agent_hour`:`agent_minute` whatever the watchdog saw, plus those early runs: Claude Code (`model`, on the login in `claude_config_dir`) gets the watchdog's numbers and its prompt, `maintenance/prompt.md` in the local prompts folder, checks every school's logins on the emulator and in Brave, that notifications are recorded, dispatched and handled, that collection, ingestion, carousels and stories are flowing, fixes what the memory recipes cover, and writes `~/Desktop/wat2do-reports/health-<date>.html`, with only what truly needs Tony's hands at its top.
`agent --dry-run` changes nothing and writes `health-<date>-dry-run.html`; every run's answer is appended to `agent.jsonl` beside the watchdog log, and a run Claude could not finish still writes the report from the watchdog's numbers.
Every headless Claude Code run (Rust's `rust/src/claude.rs`, Python's `services/claude_code.py`, each naming its `job`, and the watchdog's login probe) appends one line of numbers to `~/.local/state/wat2do/claude-runs/<local date>.jsonl`: job, model, login, cost, tokens, turns, duration and outcome, never the prompt or the answer; files older than 30 days are deleted.
`maintain_wat2do.py claude-usage [--days N] [--json]` adds them up by day and job, to see which job spends the Claude quota.

### Source checks

Every address an open role, an event to come or a club names is asked about twice a week whether it is still there, and past events' slowly after them (Tony, 2027-01-01, after a role whose post had been deleted: "every like twice per week we should be going over all the urls"), by the same processor (`rust/src/ingestion/source_checks.rs`, `controlbox/source_checks.json`, read live).
`public.source_checks` holds one row per address, and nothing is ever written on a listing: the lists leave out what has a gone source when they are read, so one that answers again brings its listings back by itself.
Gone takes two misses in a row at least `confirm_after_hours` apart; only Instagram's own error page for a post or an account that is not there (`fetch.rs` `nothing_there`) and HTTP 404 and 410 are misses, and a refusal, a timeout, a sign-in page, a site's front page or a private account never is.
Instagram's post embed never tells: a club can turn embedding off on a post that is there, so the post's own page is read (`fetch.rs` `post_page`).
The post sweep says most of it for free: a post in a profile's grid is there, and a listed one missing from the time the grid covers is asked next (`read_by_sweep`), so about a third of the posts need a request of their own.
Those go out signed out, one at a time, `posts_per_hour` (past events' `past_posts_per_hour`), and stop with the sweep whenever Instagram refuses.
Pages elsewhere are asked under our own name, each host `page_delay_seconds` apart or its robots.txt's `Crawl-delay`, never one it leaves out; a Discord invite is asked about at Discord's public API, since its page looks the same for a dead one.
A Discord message is never asked about: signed out its page is the same for every message, and a deleted one says nothing of what it announced.
An open role or an event to come whose post is gone moves to another live post of the same account about it, at once (`follow_repost`) or when the club posts it again (`post_read`); only its link changes.
Without one the role is closed (`OpenWindow`) and the event leaves every list, email and carousel (`unlisted_event!`).
The event's own page stays and says that the club took its post down; it is never marked cancelled and nobody is alerted.
An event a person put up stays listed, and it, a past event and a club only lose the dead link (`source_gone`, `gone_links`).
Use `source_gone!`, `unlisted_event!`, `upcoming_sql` and `listed_sql` (`rust/src/api/events/store.rs`) in every new list of events or roles.
While more than `guard_max_missing_share` of a day's answers are new misses, or `guard_host_missing` pages and that share of one host, nothing more is confirmed, since then the check is wrong and not the sources; a site that really moved is let through by naming its host in `hosts_confirmed_gone`.
With `hide_gone` off misses are counted and nothing is hidden.
`wat2do-ingest source-checks` prints where the checks stand and what every missing source hides or would hide, and with `--ask N` what the next N posts and pages answer, and changes nothing.
The watchdog's `source_checks` check reads `source_checks.json` in the ingestion state directory and names the clubs whose Instagram account is gone, with the new handle when one of their posts told it.

### Rust services

The backend is being ported to Rust one component at a time, in the single crate under `rust/`.
A ported component replaces its Python code in the same change; never keep both running.
Rust reads the same `backend/controlbox/*.json` (embedded at build time), `backend/.env` settings and Postgres tables as Python, and talks to Postgres directly through `DATABASE_URL`.
Constants Rust mirrors from `backend/core/constants` live in `rust/src/constants.rs`, guarded by `backend/tests/test_rust_constants.py`.
The scheduled notification emails (morning email and event reminders) are sent by `wat2do-send-notifications` (`rust/src/notifications`, `rust/src/email`), which the Mac mini's hourly `io.wat2do.scheduled-emails` (morning email) and 10-minute `io.wat2do.event-reminders` launchd timers (`infra/mac-mini`) run from the deployed release; event change emails (`jobs/send_event_change_alerts.py`, which `wat2do-api` runs as a child process for each authenticated `POST /webhooks/event-change-alerts`) is still Python and shares `notifications_log`, the unsubscribe token format and the email layout with it, and the API's preference and unsubscribe routes (`rust/src/api/routes/notification_preferences.rs`) verify that token.
The monthly promoter poster payouts are computed by `wat2do-poster-payouts` (`rust/src/poster_payouts`), which the Mac mini's monthly `io.wat2do.poster-payouts` launchd timer runs from the deployed release; `--plan` shows what a run would write without writing.
Run `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings` and `cargo test` in `rust/` alongside the backend checks.

The public API is served by `wat2do-api` (`rust/src/api`), which listens on port 8000, runs the FastAPI app on loopback as its child, answers the routes already ported to Rust and proxies every other request to Python unchanged.
Porting a router means writing its handlers with the shared extractors, errors and validation in `rust/src/api`, registering them in `rust_routes()`, regenerating `backend/core/rust_openapi.json`, proving parity with `backend/scripts/api_parity.py` against production read-only, and deleting the Python router, service, schemas and tests in the same change.
`docs/rust_api.md` is the step-by-step guide.
The admin's carousel routes are Rust (`rust/src/api/routes/instagram_publishing`), and so are the carousel jobs (`rust/src/instagram_publishing`, binary `wat2do-instagram`): Claude's daily drafts (`curate`, LaunchAgent `io.wat2do.instagram.curate`, installed by `wat2do-instagram install-schedule` and run with `cargo run --release` against the installing checkout), the morning post (`publish-all`, LaunchAgent `io.wat2do.instagram.publish` at `publish_hour`:`publish_minute`, installed by the same `install-schedule`; `rust/src/instagram_publishing/morning.rs`), posting one school's ready draft for its sitting (`publish-draft <school>`, run the same way by the sitting's `ig post`), and the daily token refresh and account stats (`stats`, the Mac mini's `io.wat2do.instagram-account-stats` timer, from the deployed release).
The morning post lists today's ready drafts of every school that is not hidden under the carousel lock (so it waits for a curation run still writing), biggest wat2do audience first, and posts them `publish_parallel_posts` at a time, each started `publish_start_spacing_seconds` after the last, each through `publish-draft`'s own claim, so a draft a sitting or an admin claimed first never goes up twice.
It leaves a draft in review, and says why, when it has fewer than `minimum_event_slides` slides, its account's account-guard breaker is open or its notification handling rests after a challenge (`notification-agent/paused.json`), its token cannot be used, or Instagram's `content_publishing_limit` is spent; each school's line (plan, reason, outcome, link, times) goes to `~/.local/state/wat2do/instagram-carousels/publish-all.jsonl`.
`publish-all --plan` prints the same list and verdicts and posts nothing.
While `post_drafts_automatically` is off (Tony, 2026-12-24: he looks through each school's new events and decides which are worth featuring) no draft posts itself: `install-schedule` removes the morning post's LaunchAgent, `publish-all`, `publish-draft` and `prepare-draft` refuse, and a sitting neither sees nor waits for a draft still in review, only finishing carousels already posted (the hidden test school's drafts still post).
The admin's Instagram page then opens each draft on its picker: every new event since the school's last carousel, Claude's picks numbered, a tap adds or removes one, and Next goes to the day's next school; an empty draft (Claude picked nothing) can be given slides the same way, and Publish is the only thing that posts.
Drafts the later curation runs make stay for their sittings.
A posted carousel's story is left to its sitting: the post marks its `story_status` pending (`controlbox/instagram_publishing.json` `share_event_posts_to_story` turns that off), and the API never posts to stories.
The Publish button claims the batch in Rust, then starts `wat2do-instagram publish-batch <id>`, the binary beside `wat2do-api`, as a detached process from the API's working directory, and a process that cannot start or crashes marks the batch failed.
Liking, reposting, adding music, tagging clubs and sharing the story of a published carousel happen in the sitting's moves on the Python emulator worker (`services/instagram_publishing/music.py`, `stories.py`).
Each `wat2do-api` server also runs the map location worker (`rust/src/map_locations.rs`), which places waiting `map_locations`: a map location naming a building of its school's building table is placed at that building's own coordinates without searching (then a place in `controlbox/event_discovery.json` `known_places`, for the few the tables lack), a room or hall is placed at the building its name holds when the map location says it is on this campus (`building_holding`: "Founders College Senior Common Room 305"), and every other one is looked up with Nominatim; `claim_map_location` keeps every server to one lookup at a time between them.
A venue found by name must lie near its campus (`search_radius_degrees`) or, at any distance, in the town, province, state or country the map location names, and then only when no namesake there is further than `same_place_metres` from it: a wrong pin is worse than none.
A venue its named town does not hold is searched once more in the whole province or state, and counts there only by its exact name, within `town_radius_metres` of that town (or `campus_radius_metres` of the campus, when the map location names the school).
A map location that is only a town ("Montreal, QC") is pinned to the town when the campus is neither in it nor near it, never to the campus's own city.
A place found by a street address the map location gives must be at that address; a campus building's street address counts only when Nominatim places it on a building of its own, not on the campus's shared mailing address (`shared_address_metres`).
A street address counts only when an event at that map location gives it, in its location or its post's text (a caption or a directory page; a listing a person wrote gives its own), since the ingestion agent writes addresses no post gave ("66 Chancellors Circle" for every UManitoba building): the worker drops any other, and the venue is then searched by its name and town (`map_locations::sourced`).
Uploads (`/uploads` and the `/ai` poster readers) are checked and stored in Cloudflare R2 (with the thumbnail of each poster and raster club logo) by `rust/src/storage.rs`, and posters are read by OpenAI with `scraper/extraction_prompt.txt`, the template the vestigial Python extractor renders too; Python's `storage_service` remains only for that pipeline and scripts.
Read-only production checks must `SET default_transaction_read_only = on`, a 10 second `statement_timeout` and a 15 second `idle_in_transaction_session_timeout` on every connection (at most 2), confirm read-only with `SHOW`, run one at a time and never retry a failed run.

### Message bubble

The message bubble (`frontend/src/features/contact/components/MessageBubble.tsx`, `rust/src/api/routes/site_messages.rs`) keeps every message in `site_messages` for a person to read before anything else happens to it, then answers it with AI; its limits are in `controlbox/site_messages.json`.
The AI is called Minnie in every language, on the page and in its prompt, and the greeting says that Minnie is an AI and that the team reads along: never let it pass for a person.
The answer comes from the Claude API with `ANTHROPIC_API_KEY` from the Mac's `~/wat2do-data/config/backend.env`, never from a Claude login, and nothing else uses that key; its prompt is `site_messages/prompt.md`.
It has no tools: its JSON answer can ask for searches (`site_messages/search.rs`), which run on the school of the page and no other, and then it is asked again with what they found.
Every message names that school, also from wat2do.io itself, whose pages show the default one.
What it knows of each school (clubs listed and read, calendars) is filled into the prompt from the database, and a placeholder the prompt lacks or nothing fills fails the answer.
A visitor's words and the AI's answer are both untrusted: `site_messages/answer.rs` checks the answer (length, no link, no markup, no other field, only events, roles and clubs its own searches found) before it is kept in `ai_answer` and shown, and neither text is ever logged.
Every line a visitor typed reaches the AI behind `> `, and the prompt says that such a line is never a search result, a date or a rule: without the mark, pasted search results were believed.
An email address the visitor types is kept in `email` for the team, and `site_messages/address.rs` hides it from the AI, which only knows whether the team can write back.
The endpoint answers with server-sent events (`site_messages/steps.rs`): what is being done, told only as it really happens, and the answer as the last one, checked as a whole before any of it is sent.
A refused message is an ordinary HTTP error instead, and an event must never hold words of the AI that `answer.rs` has not checked.
The answer is worked out as the response is read, so a visitor who leaves stops it.
Without a key, past a limit and on any failure, `reply` is null and the page says that a person will take a look.
The brake on its cost is `site_messages/credit.rs`: the Claude API does not say how much of our credit is left, so before every request the most it can cost is set aside in `site_message_ai_days`, and the price of the tokens it used takes that place afterwards.
No request is sent that could pass `ai.credit` of `controlbox/site_messages.json` (what must be left of the month's credit, and the most a UTC day may cost), or that cannot be counted.
One that fails keeps what was set aside, so the count can be too high but never too low: keep it so, and send no request to the Claude API around it.
The credit renews during its day, so that day counts for both months.
Another model needs its own prices in `ai.dollars_per_million_tokens`.
Each message carries a proof of work the browser solves by itself (`site_messages/proof.rs`, ALTCHA), signed with `POSTER_HASH_SECRET` and accepted once.

On the page the bubble is a chat with one text box and no email field: a visitor who wants a reply types an address as a message, which the fixed line asks for while the answer's `can_write_back` is false.
Where an answer will come, one line (`StepLine` in `shared/ui/step.tsx`, which shares its marks with the steps of reading a poster) says what is being done, in our own translated words around the words searched for; the answer takes its place without moving what the visitor is reading.
`features/contact/lib/steps.ts` keeps each step long enough to be read, shows none for a quick answer, and never makes an answer wait; a screen reader hears one line for all of them.
A message that fails goes back to the box, and an answer that never comes, as when the connection breaks off, is the fixed line.
The events and open roles an answer names are `ItemRow` cards (`MessageAnswer.tsx`) with the same facts as their own pages: the club, and for a role its deadline in the words of `positionDeadlineLabel`.
A role has no page of its own, so its card opens the positions page searched for its title.
Everything else an answer shows is in its `cards`, which `site_messages/cards.rs` works out and `AnswerCards.tsx` draws: clubs, lists, places, the event a visitor told us about, and up to two questions to ask next.
The AI only names a place of our fixed list (`Place`), never an address, a label or a step: `features/contact/lib/places.ts` holds each one's words, exact link and steps, and a name we do not have is dropped without failing the answer.
To add a place, add it to `Place`, `placeCard` and the prompt; `e2e/site-message-cards.unit.spec.ts` checks the address of every one.
A list ("Show all (12)") is the search its cards come from, set on the page by `siteLists.ts`; its number is counted with the page's own filters over the page's own snapshot (`useListTotal`), so it is the number the page opens with, and a list with nothing more than the cards is not shown.
The page and the API go live minutes apart, so `contact.api.ts` fills in what an older API does not send.
The map's card shows a small picture of the school's own 3D campus (`CampusPicture.tsx`), drawn from its world by `scripts/campus-worlds/build-campus-pictures.mjs`: run it again after a world is built again.
Where a page has no room for the bubble, such as the map, it is hidden and keeps its conversation.

### Club tickets and money

Clubs give out free tickets and sell paid ones to their events; both are the same tickets at the door (`rust/src/api/tickets`).
Paid tickets go through each club's own Stripe Connect Standard account, which the club signs in to itself: every charge is a direct charge on the club's account, so ticket money never sits with wat2do, and the club pays Stripe's fees and carries its refunds and disputes.
`rust/src/api/stripe.rs` is the only code that calls Stripe, and each call that touches a club's money names that club's connected account.
Never use live Stripe keys outside production, never log or store card details, and keep Stripe keys in `backend/.env` locally and the Mac's `~/wat2do-data/config/backend.env` in production.
Webhooks are trusted only with a valid, recent Stripe signature, and every charge and refund carries an idempotency key so a retry can never charge or refund twice.
Read `docs/club_tickets_runbook.md` before changing tickets or turning paid tickets on.

### Career tier (Wat2Offer)

The paid career tier (`rust/src/api/premium`, `routes/premium.rs`, `routes/career_data.rs`; settings in `controlbox/premium.json`) sells students every career event and position they can go to, at every school, and companies the same as data (`/data/v1`, by API key).
Its name is a brand, said in one place per side: `product_name` (and `company_product_name`) in `premium.json`, which Stripe shows, and `premium.name` in the locale files; no code symbol holds it.
`open` in `premium.json` is the one switch: the API reads it into `AppState::premium_open` and the pages read the same file.
Until it is true the tier exists only for the accounts in `preview_email_hashes`: `premium/access.rs` answers everybody else, signed in or not, with the 404 of a path the API does not have, so every new `/premium` route takes `Visitor` or `Customer` before anything else.
While it is closed it takes payments with a Stripe test key alone; once it is open, a test key would let anybody join with a test card, so open it together with the live key.
Before it opens with a live key, delete the test rows of `premium_customers`, `premium_memberships` and `premium_api_keys`: a customer of the test mode does not exist in the live one.
Subscriptions are on wat2do's own Stripe account, unlike tickets.
`premium_memberships` is a copy of what Stripe says and nothing else writes it: a webhook (`POST /webhooks/stripe/premium`, signed with `STRIPE_PREMIUM_WEBHOOK_SECRET`) only says when to ask Stripe again (`memberships::sync`), so a repeated, late or forged-looking event can't change what somebody has.
A past-due plan stays open for `late_payment_days` from when its unpaid invoice was made (`late_since`), not from the end of its period, which may be the next one already.
It is advertised by links, `/wat2offer?from=<code>`: a code counts once it is in `premium_links`, `POST /premium/visits` adds to that day's row of `premium_link_days` and keeps nothing about the visitor, and the checkout hands it to Stripe as metadata, from where it comes back into `premium_memberships.link_code`.
Its webhook listens to "Events on your account" with `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid` and `invoice.payment_failed`.
Stripe's billing portal gets its settings from the code (`portal_settings` in `premium/billing.rs`), which makes a configuration at Stripe on first use and a new one whenever they change; never change them in the Dashboard, where the code would not notice.
The portal links the data policy but no terms, as the career tier has no terms page yet; add `terms_of_service_url` there once it does.
A list without a membership (`locked`) leaves the locked items out of the answer, and gives no item at all for a search, a school or a further page.
The company data names every column it sends (`premium/data.rs`): facts only, never a caption, description, picture, address or person.
What is a career event or position, and what it is about, is in `career_labels`, filled by the label pass alone (`rust/src/ingestion/career_labels.rs`, prompt `career_labels/prompt.md`, switched on with `career_labels.enabled`); it never writes an event, a position or the site's own labels.
Fraternities and sororities are never listed, professional ones (Theta Tau, Delta Sigma Pi, Phi Alpha Delta) included, but honour societies (Beta Alpha Psi, Psi Chi, Tau Beta Pi) are; `fraternity` in `premium/listing.rs` tells them apart by name.
A topic filter takes in what belongs to it (`LISTED_UNDER` in `premium/listing.rs`): finance has quant in it, medicine the MCAT and law the LSAT, in the lists, their counts and the company data alike.
`open_to` is `unknown` unless the text says who may come, and `unknown` is never shown or counted as open.
The pages are `/wat2offer`, `/data` and Settings > Billing (`frontend/src/features/premium`).
Nobody who has not joined meets the tier in the normal product: no entry in the navigation, nothing on the events page, no sitemap, and both pages are `noindex`.
The ways in are the links we post, one band and one button on the landing page (`CareerBand`, `TopNav`), and nothing else; a member has an entry in the navigation (`premium_member` of `/users/me`), and whoever has or had a plan has the Billing tab (`premium_billing`).
CloudFront keeps one HTML of a page for everybody, so while the tier is closed the HTML of its pages says nothing about it and the browser decides (`PremiumGate`): the not-found page, unless the preview account is signed in and `GET /premium` answers it; no other visitor's page sends a `/premium` request.
A link's `?for=<field>` picks the answer to the page's question (`lib/careerFields.ts`), and `?from=<code>` is kept for 30 days in a cookie, only once optional cookies are accepted; without that it lives in the address, which signing in keeps.
Before it opens, the data policy has to name that cookie.
An event whose post does not say who may come is never counted among the ones a visitor can go to; the page names how many there are and says to ask the club.
`e2e/career-tier.spec.ts` tests the closed site and `e2e/career-tier-open.spec.ts` one built with the switch open; GitHub's run does both.
Every number on the pages comes from `GET /premium`; a text never holds one.
`wat2do-ingest career-labels --dry-run` shows what the next batch would get, and `--load <file>` keeps the labels of a run made outside.

### Bug fixes and testing

When doing bug fixes, always start with reproducing the bug in an E2E setting as
closely aligned with how an end user experiences it.
This makes sure you find the real problem so your fix will actually solve it.

When end-to-end testing a product, be picky about the UI you see and be obsessed
with pixel perfection.
If something clearly looks off, even if it is not directly related to what you are
doing, try to get it fixed along the way.

Apply that same high standard to engineering excellence: lint, test failures, and
test flakiness.
If you see one, even if it is not caused by what you are working on right now,
still get it fixed.

### Never spin up browsers or long-running servers

Browser instances eat RAM on this machine, so agents never launch one.
Do not start a browser, browser preview pane, Playwright/Chromium run, or any
headless/headed browser automation on your own initiative.
Do not start dev servers, preview servers, or backend processes either
(`npm run dev`, `next dev`, `uvicorn`, `docker compose up`, preview tooling).
These are the human's to run.

This overrides any default agent behavior that says to verify a change in a
browser preview, and it qualifies the E2E guidance above: reason about the user
flow and write or update the E2E test, but leave running it to the human.

Verify with the checks that do not need a browser or a server:
`npm run check` in `frontend/` (lint, i18n audit, type-check) and the backend
test suite.
Then report exactly what you ran, and state plainly which checks you could not
run because they need a browser or a running server, so the human can run them.

The only exception is an explicit, in-the-moment request from the human to open
a browser or start a server.
The scheduled competitor pain point sweep is a standing, human-approved exception:
`backend/services/competitor_pain_points/x_browser.py` opens and closes its own
Safari window to read X search results in a session a person logged in.
It only reads what the page shows, never posts, likes, replies or follows, and
never reads or stores cookies; it never uses the Instagram worker's Brave.
The worker's Lightpanda (`rust/src/lightpanda`, its lane in `wat2do-browser` and the `wat2do-lightpanda` commands) is the other standing exception: at most `controlbox/instagram_lightpanda.json` `max_sessions` headless processes at once, one per account, each stopped once its account has no work.
Standing permission from an earlier task does not carry over.
When you are done with anything you were explicitly asked to start, shut it down.

### Production API profiling

Use `backend/scripts/profile_production_api.py` for production endpoint profiling.
Do not create an ad hoc profiler or manually maintain a second endpoint inventory.
The script authenticates through OTP, profiles only classified safe GET routes,
and writes every successful run to a UTC-timestamped directory under `/tmp`.
Each run directory contains `profile.json` and `latency-distributions.svg`.
The script prints the run-directory path when it completes.

The profiler calls `app.openapi()` from the local checkout at runtime.
That schema includes every GET route registered on the FastAPI application in that checkout, plus the routes the Rust API server serves (`backend/core/rust_openapi.json`, merged by `backend/core/openapi.py`).
It does not prove that production is running the same commit, so confirm deployment
alignment before treating route coverage as production-complete.
Any unclassified or stale GET route reported by the profiler must be resolved before
using the run as a complete baseline.

Read `docs/production_api_profiling_runbook.md` before profiling.
Keep the default one warm-up and ten measured requests for the regression
baseline unless the human requests another mode.
Use zero warm-ups when the goal is first-observed-request behavior.
Every successful endpoint result must report mean, median, p95, minimum, and maximum
latency regardless of the configured sample count.

### Database schema and seed maintenance

Migrations live in `backend/database/migrations` as `<14-digit version>_<lowercase_name>.sql`, dated after the newest migration on `origin/main`.
`scripts/migrate-database.sh` applies them in version order, records each in `public.schema_migrations` and then tells the data API (PostgREST) to reload its schema cache, without which it cannot see new tables or columns; the deploy job runs it against production before the new code ships.
Treat `backend/database/seed.sql` as part of every database schema change.
Audit it and update it in the same change whenever tables, columns, constraints,
or required relationships used by seeded data change.
Verify the migration and seed together with `make db-reset`.

### Python Dependencies

Our CI uses a locked dependency file for caching and reproducibility. 
Whenever you add or change a dependency in `backend/requirements.txt`, you **MUST** regenerate the lockfile by running `uv pip compile requirements.txt -o requirements.lock --python 3.12` in the `backend/` directory before committing.

---

## Prime directive

You are working in an organized codebase. Your job is not to generate isolated
code; your job is to modify the existing system while preserving one clear,
consistent way of doing things.

Before writing or changing code, study how this codebase already solves the
closest similar problem. Match the existing architecture, folder placement,
naming, data flow, helper patterns, API conventions, and testing style. Do not
introduce a second way to do something that already has an established path.

If no existing pattern fits, stop and explain:
- what patterns you checked,
- why none fit,
- the smallest new pattern you propose,
- what old or duplicate code will be removed or consolidated.

## 0. Match the existing pattern first

Before writing code, study how this codebase already solves the similar problem and
follow that exact pattern. **Do not introduce a second way of doing something that
already has an established approach** (e.g. a new cache/store/lib/util/hook for one
feature when one already exists). If no clean existing pattern fits, **say so and
propose one before implementing** - do not invent silently.

## 1. One path

After your change there must be exactly **one obvious way** this thing is done. No
backwards-compat shims, aliases, dead flags, or "duct tape" kept "just in case." If
you replace something, **delete the old thing** in the same change.

Do not add:
- compatibility wrappers,
- aliases for renamed APIs,
- duplicate helpers,
- near-copy utilities,
- legacy fallback branches,
- "just in case" flags,
- ignored request fields or response fields,
- parallel frontend/backend representations of the same concept.

## 2. No duplication

If logic resembles code that already exists, **extract a single shared source of
truth** and route both callers through it - do not rewrite a near-copy. Name it so
its intent is obvious.

## 3. Leave nothing stray

After the change there must be **no dead code, unused imports/constants/locale keys,
orphaned tests, or now-meaningless params** on either side of an API/wire contract.
**Audit the whole codebase for fallout, not just the file you touched.**

## 4. Keep call sites dead-simple

Business logic, routing, and controllers stay simple enough that a new dev reads
them and immediately sees the goal. Push plumbing and complexity **down into
well-named helpers** and out of the call sites.

React components, hooks, routers, services, repositories, and scripts should read
as straightforward orchestration. If the call site starts explaining mechanics
instead of intent, move the mechanics into the existing appropriate layer.

## 5. Coordinate both sides

Frontend and backend - request params, response shape, and types - must agree
**exactly**. No client sending fields the server ignores; no server returning fields
the client never types.

Schemas, generated API types, validators, service payloads, request builders, and
UI consumption must all line up. If one side changes, audit the other side in the
same change.

## 6. Reuse before create

Before creating any new file, helper, hook, service, store, schema, endpoint,
component, migration utility, type, or test fixture:

- Search the repo for existing equivalents.
- Inspect the closest matching implementations.
- Reuse or extend the existing source of truth when appropriate.
- Put the code where this repo already puts that kind of code.
- Only create something new if the existing structure clearly has no correct home.

Do not create new folders, libraries, abstractions, or naming schemes unless the
repo already uses that pattern or the human explicitly approves it.

## Feature control boxes

Every feature that owns non-secret operational values, tuning parameters, account
identifiers, limits, or other control-box-like configuration must keep those
values in exactly one feature-named JSON file under `backend/controlbox/`.

Do not place feature control values in a repository-wide aggregate file, duplicate
them across frontend and backend constants, or hide them in unrelated modules.

Backend consumers must read the validated `core.controlbox.controlbox` source.
Frontend consumers may import only the specific feature control files they need.

Secrets and environment-specific credentials never belong in control-box files.
Keep secrets in ignored local `.env` files and the production Mac's
`~/wat2do-data/config/backend.env`, with only the corresponding typed runtime
setting in source code.

When adding a feature control file, extend the validated control-box schema and
tests in the same change.
When removing or replacing a control value, delete the old source in the same
change.

## Frontend cleanup mandate

Frontend cleanup means reducing concepts, not moving mess.
Every touched frontend path must end with fewer responsibilities, fewer public exports, fewer hidden side effects, or a clearly documented reason it cannot yet be simplified.

When cleaning frontend code:
- Keep `src/app` route files as thin routing shells that delegate to `src/app/client-routes.tsx`, `src/app/routes/*`, or feature page containers.
- Keep feature page containers as orchestration only: load data, call hooks, choose layout, and pass named props.
- Keep React components presentation-first: render UI, delegate state transitions to colocated hooks or reducers, and delegate domain work to feature API/query helpers.
- Treat TanStack Query as the source of truth for server state and use `src/shared/lib/queryClient.ts` plus `src/shared/lib/queryKeys.ts` for cache ownership.
- Do not mirror server state into Zustand or React context unless a consumer truly needs a client snapshot.
- When a client snapshot is needed, name it as a snapshot and keep writes routed through the query cache or feature API.
- Keep stores for client state, optimistic UI glue, auth/session broadcasts, or persisted preferences only.
- Do not create new fetching hooks, cache keys, browser-storage helpers, or state stores until you have searched for the existing equivalent and either reused it or deleted the duplicate path.
- Keep feature public surfaces small: cross-feature imports should use the feature `index.ts` only for intentional public API, and internal imports should stay inside the owning feature.
- Prefer deleting stale exports, props, wrapper components, unused locale keys, and duplicate helpers over adding new layers.
- Split large hooks/components only along real responsibility boundaries: data fetching, URL state, derived view model, form state, and presentational UI.
- Do not perform cosmetic file shuffling or rename churn unless it removes an implementation path or makes ownership unambiguous.
- Before ending any frontend cleanup, search for old imports and dead exports, run the frontend checks, and report anything still duplicated.

---

## Design system mandate

- **Every UI change must be implemented at the lowest-level reusable owner of that appearance or behavior.**
  A request that names one page or one component instance does not make that call site the owner of the design decision.
  Trace the rendered element down through feature components, layout primitives, UI primitives, variants, and tokens, then change the lowest shared layer that semantically owns the requested result.
- **Never fix a UI detail by styling the individual instance on a page.**
  Pages and feature call sites may select semantic props or variants, provide content, and express business state, but they must not patch a shared component with local Tailwind classes, inline styles, arbitrary selector overrides, or one-off hover, focus, spacing, color, typography, radius, border, or shadow rules.
- If a Contact page button should no longer underline on hover, change the appropriate `Button` or `Link` variant in `frontend/src/shared/ui/`.
  Do not remove the underline by adding or overriding a class on the Contact page instance.
  If the existing variant's semantic contract should keep its current appearance, add or refine the smallest meaningful semantic variant in the owning UI primitive and have the page select it.
- Apply the same ownership rule at every layer.
  Theme-wide values belong in semantic tokens, primitive behavior belongs in `frontend/src/shared/ui/`, reusable structure belongs in layout primitives, and feature-specific composed appearance belongs in the lowest shared feature component that owns it.
  Page-level code owns composition and business intent, not the visual implementation of its children.
- Before editing any UI call site, inspect the rendered component's source, its selected variant, and the tokens used by that variant.
  A UI change is incomplete if the final design decision still lives in a page-level `className` or inline style when a lower reusable owner exists.
- Do not create a page-specific wrapper, duplicate variant, or narrowly named prop merely to hide a local style override.
  The resulting API must describe a reusable semantic distinction, and there must remain one obvious source of truth for the appearance.
- Build the design system around semantic tokens (`surface`, `primary`, `foreground`) instead of raw Tailwind colors like `bg-white` or `text-gray-500`, so the UI can be re-themed from one place.
- Separate functional tokens (backgrounds, text, borders, buttons) from decorative tokens (gradients, glows, colorful badges, background orbs) so branding does not leak into core UI code.
- Install shadcn/ui components as a starting point, but treat them as our own source code: customize them, remove unused variants, and evolve them instead of leaving them untouched.
- Organize components into three layers: UI primitives (Button, Input, Card), layout primitives (Container, Stack, FormGrid), and feature components (EventCard, ClubCard).
- Pages and feature components must compose existing UI and layout primitives by selecting semantic variants.
  They must not hand-roll visual styles in `className` when a token, primitive, layout helper, feature component, or component variant owns the design decision.
  If the needed semantic distinction does not exist, add it to the lowest owning component and use that single variant instead of styling call sites.
- A page's `Container` is the single owner of its width: the `PageHeader` and the content below it always share that width, so the back button and title line up with the content.
  Content components never cap or centre themselves (`mx-auto max-w-*`).
  Pick the `Container` size that fits the page's content; a step that is naturally narrower than the rest of its page marks itself `data-content-width="sm"` and the `Container` narrows, header included, while it shows.
- Use layout primitives for page and feature structure, including flex direction, grid columns, alignment, wrapping, spacing, sections, and form actions.
  A genuine one-off positioning constraint may remain at a call site only when it describes that instance's relationship to its parent, no reusable owner can express it, and the reason is documented beside the class.
  It must not encode the child component's visual design or interactive states.
- Render page-level back and all navigation through the `PageHeader` `back` prop as the first control at the top-left of the page.
  Do not hand-roll page-level arrow buttons at call sites.
  Workflow-internal previous and back controls are excluded.
- Create small layout helpers like Container, Stack, FormSection, FormGrid, and FormActions so building pages and forms feels like assembling LEGO rather than rewriting spacing and grid classes.
- Keep component APIs intentionally small by exposing meaningful variants (primary, secondary, ghost) instead of dozens of styling props that try to cover every visual possibility.
- Define interaction tokens such as `surface-hover`, `primary-hover`, and `destructive-hover`; derive them from the base colors (typically by slightly reducing lightness) instead of choosing unrelated hover colors.
- Use `frontend/src/shared/ui/tabs.tsx` for every tabbed content-navigation surface, with the User Settings tab bar as the canonical appearance.
- Do not add tab appearance variants, hand-style tab buttons, or override `TabsList` and `TabsTrigger` visuals at call sites.
- Use a dedicated design system showcase page (or Storybook) to preview every component and variant in one place, making it easy to maintain visual consistency as the system evolves.
- Follow one guiding principle: design decisions should live in tokens and reusable components, while pages focus only on composing layouts and business logic, resulting in a codebase that is easy to maintain, extend, and rebrand.

---

## Required workflow for every non-trivial task

**Before you start, report:**
- **(a) Existing pattern matched:** files inspected, symbols/functions/components
  reused or mirrored, and the convention being followed.
- **(b) Exact blast radius:** every file expected to change, every symbol affected,
  deletions or consolidations planned, and frontend/backend/API/type/test impact.
- **(c) Scope-expanding decisions:** anything that changes architecture, introduces
  a new abstraction, moves ownership, deletes a legacy path, or affects more than
  the requested feature.

If a scope-expanding decision is needed, ask for confirmation before implementing.

**Then implement.**

While implementing:
- Prefer editing existing code over adding new code.
- Prefer deleting duplicate code over preserving compatibility.
- Keep changes tightly scoped.
- Preserve the repo's style, imports, naming, and error handling.
- Do not leave unused imports, unused constants, dead locale keys, orphaned tests,
  dead branches, or meaningless params.
- Audit the whole codebase for fallout, not just the touched files.

**Then verify and report what you ran:**
- the test suite,
- typecheck,
- lint.

Do not claim done until these pass (or you've reported exactly why one can't run).

## Pushing to `main`

Any agent landing work on `main` must follow [`PUSH_TO_MAIN.md`](PUSH_TO_MAIN.md)
end-to-end before `git push`. That checklist mirrors CI/CD exactly.
