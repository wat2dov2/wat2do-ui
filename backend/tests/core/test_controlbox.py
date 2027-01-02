import json
import re
import shutil
from collections import Counter
from pathlib import Path

import pytest
from pydantic import ValidationError

from core.controlbox import (
    GoogleAnalyticsControl,
    controlbox,
    load_controlbox,
)

_SOURCE = Path(__file__).resolve().parents[2] / "controlbox"


def _write_control(tmp_path: Path, feature: str, mutate) -> Path:
    directory = tmp_path / "controlbox"
    shutil.copytree(_SOURCE, directory)
    path = directory / f"{feature}.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    mutate(payload)
    path.write_text(json.dumps(payload), encoding="utf-8")
    return directory


@pytest.mark.parametrize("measurement_id", ["", "G-ABC123DEF4"])
def test_google_analytics_accepts_disabled_or_configured_tracking(measurement_id):
    assert GoogleAnalyticsControl(measurement_id=measurement_id).measurement_id == measurement_id


@pytest.mark.parametrize("measurement_id", ["UA-1234", "G-", "G-test", "<script>"])
def test_google_analytics_rejects_invalid_measurement_ids(measurement_id):
    with pytest.raises(ValidationError):
        GoogleAnalyticsControl(measurement_id=measurement_id)


def test_checked_in_controlbox_is_valid() -> None:
    assert controlbox.competitor_pain_points.model == "claude-haiku-5-5"
    assert controlbox.competitor_pain_points.sweep_interval_hours == 24
    assert {"eventbrite", "meetup", "fable"} <= set(controlbox.competitor_pain_points.competitors)
    assert not {"x", "reddit"} & set(controlbox.competitor_pain_points.lanes)
    assert controlbox.competitor_pain_points.sources["forum"] == []


def test_exam_windows_last_about_a_week() -> None:
    """The exam banner and its two filters stay up for the week to the first exam (Tony, 2026-12-23)."""
    schools = load_controlbox().event_discovery.campus_seasons.schools
    for slug, school in schools.items():
        windows = {
            season.id: season.display_windows
            for season in school.seasons
            if season.id in ("exam_destress", "finals_prep")
        }
        assert windows["exam_destress"] == windows["finals_prep"], slug
        for window in windows["finals_prep"]:
            assert (window.end_date - window.start_date).days <= 7, slug


def test_notification_retry_control_is_loaded() -> None:
    control = controlbox.notification_retry
    # Failed runs are reran within minutes of the worker recovering, not once a day.
    assert control.interval_minutes <= 15
    assert control.github_repo == "wat2dov2/wat2do-ui"
    assert control.workflow_name == "Handle notification"


def test_invalid_notification_retry_interval_is_rejected(tmp_path) -> None:
    directory = _write_control(
        tmp_path,
        "notification_retry",
        lambda payload: payload.__setitem__("interval_minutes", 0),
    )
    with pytest.raises(ValidationError):
        load_controlbox(directory)


def test_notification_pull_control_is_loaded() -> None:
    control = controlbox.notification_pull
    # An account is read well before the watchdog's day of silence turns it red.
    assert control.silence_hours < controlbox.maintenance.account_silence_hours
    assert control.schedule_hours == [9, 21]
    assert control.thread_repeat_hours <= control.pending_hours


@pytest.mark.parametrize(
    "mutate",
    [
        lambda payload: payload.update(schedule_hours=[24]),
        lambda payload: payload.update(thread_repeat_hours=30, pending_hours=24),
        lambda payload: payload.update(silence_hours=-1),
        # A once-a-day pull whose dispatches stay pending a whole day skips every
        # account the next day (2026-12-03).
        lambda payload: payload.update(schedule_hours=[11], pending_hours=24),
        lambda payload: payload.update(schedule_hours=[11, 15], pending_hours=4),
    ],
)
def test_invalid_notification_pull_control_is_rejected(tmp_path, mutate) -> None:
    with pytest.raises(ValidationError):
        load_controlbox(_write_control(tmp_path, "notification_pull", mutate))


def test_notification_warmup_control_is_loaded() -> None:
    control = controlbox.notification_warmup
    assert control.start_date <= control.end_date
    assert not set(control.test_schools) & set(control.control_schools)
    emulator = controlbox.instagram_emulator.android_user_by_school
    assert set(control.test_schools) | set(control.control_schools) <= set(emulator)


@pytest.mark.parametrize(
    "mutate",
    [
        lambda payload: payload.update(start_hour=20, end_hour=11),
        lambda payload: payload.update(control_schools=payload["test_schools"][:1]),
        lambda payload: payload.update(feed_min_seconds=90, feed_max_seconds=30),
        lambda payload: payload.update(start_date="2026-12-04", end_date="2026-12-03"),
    ],
)
def test_invalid_notification_warmup_control_is_rejected(tmp_path, mutate) -> None:
    with pytest.raises(ValidationError):
        load_controlbox(_write_control(tmp_path, "notification_warmup", mutate))


def test_notification_recording_keeps_direct_messages_redacted() -> None:
    control = controlbox.notification_recording
    assert "direct" in control.direct_message_markers
    assert control.reconnect_first_seconds <= control.reconnect_longest_seconds
    # A replayed notification is remembered past the emulator's daily restart.
    assert control.remember_days >= 1
    # Only what the workflow processes is dispatched, never a direct message.
    assert set(control.dispatch_push_categories) == {"post", "subscription_daily_digest"}


@pytest.mark.parametrize(
    "change",
    [
        {"direct_message_markers": ["message"]},
        {"direct_message_markers": []},
        {"direct_message_markers": ["direct", "Direct V2"]},
        {"reconnect_first_seconds": 600, "reconnect_longest_seconds": 60},
        {"retry_first_seconds": 3600, "retry_longest_seconds": 60},
        {"dispatch_push_categories": ["post", "direct_v2_text"]},
        {"dispatch_push_categories": []},
        {"github_repo": "not a repo"},
        {"file_max_bytes": 1024},
        {"file_backup_count": 0},
        {"unknown_setting": 1},
    ],
)
def test_unsafe_notification_recording_is_rejected(tmp_path, change) -> None:
    directory = _write_control(
        tmp_path, "notification_recording", lambda payload: payload.update(change)
    )
    with pytest.raises(ValidationError):
        load_controlbox(directory)


def test_invalid_notification_retry_github_repo_is_rejected(tmp_path) -> None:
    directory = _write_control(
        tmp_path,
        "notification_retry",
        lambda payload: payload.__setitem__("github_repo", "missing-slash"),
    )
    with pytest.raises(ValidationError):
        load_controlbox(directory)
    assert controlbox.notification_defaults.morning_email is True
    assert controlbox.email_delivery.notification_consent_version == "2026-10"
    assert controlbox.email_delivery.team_sender == "wat2do <team@wat2do.io>"
    assert controlbox.reel_transcription.model == "gpt-4o-mini-transcribe"
    assert controlbox.morning_email.new_event_window_hours == 24
    assert controlbox.morning_email.last_local_send_hour == 20
    assert controlbox.event_reminder.lead_minutes == 60
    assert controlbox.event_reminder.day_without_hour_lead_minutes == 360
    assert controlbox.event_change_alerts.quiet_minutes == 5
    assert controlbox.email_delivery.image_max_bytes == 5_000_000
    assert controlbox.event_discovery.new_event_window_hours == 24
    assert controlbox.event_discovery.starts_in_window_hours == 6
    assert controlbox.event_discovery.event_without_end_visibility_minutes == 180
    assert controlbox.club_management.initial_render_count == 24
    assert controlbox.discovery_cache.cdn_ttl_seconds == 3600
    assert controlbox.discovery_cache.cdn_stale_while_revalidate_seconds == 3600
    assert controlbox.discovery_cache.page_minimum_ttl_seconds == 60
    assert controlbox.event_discovery.initial_render_count == 16
    assert controlbox.event_discovery.campus_events_per_day == 3
    assert controlbox.event_discovery.varsity_games_with_clubs is False
    assert controlbox.event_discovery.highlights.featured_count == 8
    assert controlbox.event_discovery.highlights.featured_window_days == 14
    assert controlbox.event_discovery.highlights.row_card_count == 12
    assert set(controlbox.event_discovery.campus_seasons.definitions) == {
        "homecoming",
        "holidays",
        "thanksgiving",
        "halloween",
        "winter_holidays",
        "orientation",
        "exam_destress",
        "finals_prep",
    }
    assert controlbox.social_previews.width == 1200
    assert controlbox.social_previews.height == 630
    assert controlbox.social_previews.cache_max_age_seconds == 86400
    assert controlbox.social_previews.event_story_width == 1080
    assert controlbox.social_previews.event_story_height == 1920
    assert controlbox.social_previews.event_story_max_bytes == 580_000
    assert controlbox.social_previews.event_image_max_bytes == 300_000
    assert controlbox.social_previews.event_image_source_timeout_ms == 3000
    assert controlbox.social_previews.event_image_current_max_age_seconds == 31_536_000
    assert controlbox.social_previews.event_image_stale_max_age_seconds == 300
    assert controlbox.social_previews.title_max_characters == 60
    assert controlbox.social_previews.description_min_characters == 70
    assert controlbox.social_previews.description_max_characters == 160
    assert controlbox.social_previews.event_structured_data_max_dates == 10
    assert controlbox.social_previews.event_structured_data_campus_radius_metres == 1500
    assert str(controlbox.authentication.legacy_frontend_origins[0]) == "https://wat2do.ca/"
    assert controlbox.authentication.signed_in_cookie == "wat2do_signed_in"
    assert controlbox.club_management.directory_page_size == 100
    assert [str(email) for email in controlbox.contact.recipient_emails] == [
        "e22han@uwaterloo.ca",
        "tqiu@uwaterloo.ca",
    ]
    assert controlbox.contact.rate_limit.maximum_requests == 5
    assert (
        controlbox.contact.business_support.proposed_banner_text
        < controlbox.contact.maximum_message_length
    )
    # Publishing accounts are not configured here at all: which accounts exist,
    # which school each serves, and whether each runs all come from the row
    # written when the account is connected.
    assert not hasattr(controlbox.instagram_publishing, "accounts")
    assert controlbox.instagram_publishing.maximum_event_slides == 8
    assert controlbox.instagram_publishing.minimum_stickers_per_event == 2
    assert controlbox.instagram_publishing.sticker_batch_size == 25
    assert controlbox.instagram_publishing.status_poll_interval_seconds == 3
    assert controlbox.instagram_publishing.token_refresh_lead_days == 14
    assert controlbox.instagram_publishing.stats_media_limit == 25
    assert controlbox.instagram_publishing.stats_history_days == 30
    assert controlbox.scraping.instagram_web_app_id == "936619743392459"
    assert controlbox.positions.undated_visibility_months == 4
    assert controlbox.scraping.directory_minimum_image_dimension_pixels == 160
    assert controlbox.ingestion.model == "claude-haiku-5-5"
    assert controlbox.ingestion.parallel_agents == 12
    assert controlbox.ingestion.presort_enabled is True
    assert controlbox.ingestion.presort_model == "claude-haiku-5-5"
    assert controlbox.ingestion.presort_batch_size == 20
    assert controlbox.ingestion.labeler_enabled is True
    assert controlbox.ingestion.label_model == "claude-sonnet-5-6"
    assert controlbox.ingestion.label_batch_size == 15
    assert controlbox.ingestion.directory_scrape_interval_seconds == 43200
    assert controlbox.ingestion.fetch_lanes == 8
    assert controlbox.ingestion.fetch_block_pause_seconds == 600
    assert controlbox.ingestion.fetch_block_longest_pause_seconds == 10800
    assert controlbox.ingestion.directory_agents == 4
    assert controlbox.ingestion.university_event_schools == ["ocadu"]
    assert controlbox.ingestion.agent_failure_streak == 12
    assert controlbox.ingestion.agent_pause_seconds == 600
    assert controlbox.instagram_digest.operation_name == "SubscriptionDigestFeedQuery"
    assert controlbox.instagram_digest.client_doc_id == "20099285643937437306465362209"
    assert controlbox.instagram_digest.maximum_pages == 25
    assert controlbox.instagram_digest.digest_engine == "brave"
    assert controlbox.instagram_lightpanda.new_login_daily_limit == 4
    assert controlbox.instagram_lightpanda.max_sessions == 4
    assert controlbox.workflow_failure_alerts.discord_admin_role_ids == ("1506447680287674469",)
    assert controlbox.promoter_program.rate_cents == 100
    assert controlbox.promoter_program.maximum_active_posters == 50
    assert controlbox.promoter_program.payout_day_of_month == 1
    assert controlbox.promoter_program.quiet_poster_days == 30
    assert controlbox.promoter_program.tos_version == "2026-07"
    assert str(controlbox.promoter_program.discord_invite_url) == ("https://discord.gg/uVcZcp4q8R")
    assert [template.id for template in controlbox.promoter_program.approved_templates] == [
        "campus-colour",
        "campus-black-white",
        "campus-low-ink",
    ]
    assert all(
        template.qr_placement.width == pytest.approx(0.470588)
        for template in controlbox.promoter_program.approved_templates
    )


@pytest.mark.parametrize("limit", [0, 25_000_000])
def test_reel_transcription_rejects_unsafe_upload_limits(tmp_path: Path, limit: int) -> None:
    directory = _write_control(
        tmp_path, "reel_transcription", lambda payload: payload.update(maximum_media_bytes=limit)
    )
    with pytest.raises(ValidationError):
        load_controlbox(directory)


def test_upload_contract_matches_event_image_bucket() -> None:
    """The frontend picker reads this control, so it must be the bucket's own rule."""
    from core.constants import BUCKET_EVENT_IMAGES
    from services.storage_service import storage

    assert storage.get_allowed_mime_types(BUCKET_EVENT_IMAGES) == [
        "image/jpeg",
        "image/png",
        "image/webp",
        "image/gif",
    ]
    assert storage.get_file_size_limit(BUCKET_EVENT_IMAGES) == 5 * 1024 * 1024
    # Posters are stored at this width, so it is what every viewer receives.
    assert controlbox.uploads.event_image_rendition_width_pixels == 1080
    assert controlbox.uploads.event_image_thumbnail_width_pixels == 640
    # Logos are drawn at most 48 CSS px wide where their thumbnail is shown: 3x that.
    assert controlbox.uploads.club_logo_thumbnail_size_pixels == 144
    assert controlbox.uploads.thumbnail_suffix == ".thumb.webp"
    assert controlbox.uploads.event_image_allowed_mime_types == storage.get_allowed_mime_types(
        BUCKET_EVENT_IMAGES
    )


def test_non_image_upload_mime_type_is_rejected(tmp_path: Path) -> None:
    path = _write_control(
        tmp_path,
        "uploads",
        lambda payload: payload.update({"event_image_allowed_mime_types": ["application/pdf"]}),
    )

    with pytest.raises(ValidationError, match="must be image/\\* types"):
        load_controlbox(path)


def test_duplicate_upload_mime_types_are_rejected(tmp_path: Path) -> None:
    path = _write_control(
        tmp_path,
        "uploads",
        lambda payload: payload.update(
            {"event_image_allowed_mime_types": ["image/png", "image/png"]}
        ),
    )

    with pytest.raises(ValidationError, match="must be unique"):
        load_controlbox(path)


def test_presort_batches_must_settle_within_their_fetch_claims(tmp_path: Path) -> None:
    path = _write_control(
        tmp_path,
        "ingestion",
        lambda payload: payload.update(
            {
                "claim_lease_seconds": 600,
                "presort_wait_seconds": 500,
                "presort_timeout_seconds": 120,
            }
        ),
    )

    with pytest.raises(ValidationError, match="presort batch"):
        load_controlbox(path)


def test_the_longest_pause_after_refused_reads_is_not_under_the_first(tmp_path: Path) -> None:
    path = _write_control(
        tmp_path,
        "ingestion",
        lambda payload: payload.update({"fetch_block_longest_pause_seconds": 300}),
    )

    with pytest.raises(ValidationError, match="longest pause"):
        load_controlbox(path)


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("width", 599),
        ("height", 1261),
        ("cache_max_age_seconds", 59),
        ("cache_max_age_seconds", 604_801),
        ("event_story_max_bytes", 600_001),
        ("event_image_max_bytes", 600_001),
        ("title_max_characters", 29),
        ("description_min_characters", 19),
        ("description_min_characters", 161),
        ("description_max_characters", 321),
        ("event_structured_data_max_dates", 0),
        ("event_structured_data_max_dates", 51),
        ("event_structured_data_campus_radius_metres", 99),
        ("event_structured_data_campus_radius_metres", 10_001),
    ],
)
def test_invalid_social_preview_control_is_rejected(
    tmp_path: Path,
    field: str,
    value: int,
) -> None:
    path = _write_control(
        tmp_path,
        "social_previews",
        lambda payload: payload.update({field: value}),
    )

    with pytest.raises(ValidationError, match=field):
        load_controlbox(path)


def test_unknown_control_is_rejected(tmp_path: Path) -> None:
    path = _write_control(
        tmp_path,
        "morning_email",
        lambda payload: payload.update({"mystery_knob": 1}),
    )

    with pytest.raises(ValidationError, match="mystery_knob"):
        load_controlbox(path)


def test_invalid_discord_admin_role_id_is_rejected(tmp_path: Path) -> None:
    path = _write_control(
        tmp_path,
        "workflow_failure_alerts",
        lambda payload: payload.update({"discord_admin_role_ids": ["not-a-snowflake"]}),
    )

    with pytest.raises(ValidationError, match="Discord admin role IDs"):
        load_controlbox(path)


def test_invalid_instagram_web_app_id_is_rejected(tmp_path: Path) -> None:
    path = _write_control(
        tmp_path,
        "scraping",
        lambda payload: payload.update({"instagram_web_app_id": "not-an-app-id"}),
    )

    with pytest.raises(ValidationError, match="instagram_web_app_id"):
        load_controlbox(path)


@pytest.mark.parametrize(
    "field",
    [
        "maximum_going_events_per_user",
        "maximum_saved_clubs_per_user",
        "maximum_saved_positions_per_user",
    ],
)
def test_per_user_save_caps_must_be_positive(tmp_path: Path, field: str) -> None:
    path = _write_control(tmp_path, "rate_limits", lambda payload: payload.update({field: 0}))

    with pytest.raises(ValidationError, match=field):
        load_controlbox(path)


@pytest.mark.parametrize("field,value", [("apify_memory_megabytes", 1000)])
def test_scrape_resource_controls_are_validated(tmp_path, field, value):
    path = _write_control(tmp_path, "scraping", lambda payload: payload.update({field: value}))
    with pytest.raises(ValidationError):
        load_controlbox(path)


def test_invalid_instagram_digest_endpoint_is_rejected(tmp_path: Path) -> None:
    path = _write_control(
        tmp_path,
        "instagram_digest",
        lambda payload: payload.update({"endpoint_url": "https://example.com/graphql/query"}),
    )

    with pytest.raises(ValidationError, match="must use i.instagram.com"):
        load_controlbox(path)


def test_unknown_digest_engine_is_rejected(tmp_path: Path) -> None:
    path = _write_control(
        tmp_path, "instagram_digest", lambda payload: payload.update({"digest_engine": "chrome"})
    )

    with pytest.raises(ValidationError, match="digest_engine"):
        load_controlbox(path)


def test_tony_turned_digests_off_for_the_sweep() -> None:
    # Tony 2026-11-28: the post sweep replaces digests.
    assert controlbox.instagram_digest.sweep_replaces_digests is True


def test_the_post_sweep_reads_active_clubs_twice_a_day_and_ramps_under_a_ceiling() -> None:
    sweep = controlbox.post_sweep
    assert sweep.schedule[0].newest_post_within_days == 7
    assert sweep.schedule[0].read_every_hours <= 12
    assert sweep.max_reads_per_minute <= 25
    assert sweep.start_step < len(sweep.steps)


def test_the_post_sweep_reads_active_clubs_in_the_morning_and_again_in_the_evening() -> None:
    # One pass a day over every followed club, all schools mixed, the most recent posters
    # first, and once more from the evening on.
    sweep = controlbox.post_sweep
    night = sweep.night
    assert night is not None and night.enabled
    assert (night.by_school, night.active_last) == (False, False)
    assert (night.start, night.end) == ("09:00", "08:45")
    assert night.active_again_at == "21:00"
    # Instagram refused the reads for hours on end at 15 a minute (2026-12-31).
    assert night.max_reads_per_minute == sweep.max_reads_per_minute == 6
    assert sweep.dormant_read_every_hours <= 24
    assert (night.quiet_after_days, night.quiet_every_nights) == (30, 2)


@pytest.mark.parametrize(
    ("patch", "message"),
    [
        ({"start_step": 99}, "start on one of its steps"),
        (
            {
                "steps": [
                    {"lanes": 3, "read_delay_seconds": 20},
                    {"lanes": 2, "read_delay_seconds": 20},
                ],
                "start_step": 0,
            },
            "at least as fast",
        ),
        (
            {
                "steps": [
                    {"lanes": 2, "read_delay_seconds": 12},
                    {"lanes": 2, "read_delay_seconds": 20},
                ],
                "start_step": 0,
            },
            "at least as fast",
        ),
        ({"min_post_days": 9, "max_post_days": 7}, "window minimum"),
        ({"dormant_read_every_hours": 6}, "less often"),
        ({"steps": [{"lanes": 17, "read_delay_seconds": 20}], "start_step": 0}, "lanes"),
        ({"night": {"start": "23:00", "end": "23:00"}}, "must not start when it ends"),
        ({"night": {"start": "25:00"}}, "start"),
        ({"night": {"start_step": 9}}, "start on one of its steps"),
        ({"night": {"quiet_every_nights": 0}}, "quiet_every_nights"),
        ({"night": {"active_again_at": "5 pm"}}, "active_again_at"),
        ({"night": {"active_again_at": "08:50"}}, "inside the night window"),
        (
            {"night": {"start": "01:00", "end": "06:00", "active_again_at": "17:00"}},
            "inside the night window",
        ),
        (
            {
                "night": {
                    "steps": [
                        {"lanes": 12, "read_delay_seconds": 12},
                        {"lanes": 8, "read_delay_seconds": 12},
                    ],
                    "start_step": 0,
                }
            },
            "at least as fast",
        ),
    ],
)
def test_invalid_post_sweep_controls_are_rejected(tmp_path: Path, patch, message) -> None:
    def change(payload: dict) -> None:
        night = patch.get("night")
        payload.update({key: value for key, value in patch.items() if key != "night"})
        if night is not None:
            payload["night"] = {**payload["night"], **night}

    path = _write_control(tmp_path, "post_sweep", change)

    with pytest.raises(ValidationError, match=message):
        load_controlbox(path)


def test_every_listed_source_is_asked_twice_a_week_within_the_sweeps_patience() -> None:
    checks = controlbox.source_checks
    # Tony 2027-01-01: "every like twice per week".
    assert checks.recheck_hours <= 84
    assert checks.confirm_after_hours >= 12
    # 3,205 listed posts (2027-01-01) get their turn in time even if the post sweep sees
    # none of them, at about a tenth of the sweep's own pace.
    assert 3_205 / checks.posts_per_hour <= checks.recheck_hours
    assert checks.posts_per_hour <= 45
    # 3 of 90 listed posts were gone in a sample: up to 9.4 % with 95 % confidence.
    assert 0.094 <= checks.guard_max_missing_share <= 0.12
    # Discord's terms forbid automatic collection.
    assert {"*.discord.com", "*.discordapp.com", "*.discord.gg"} <= {*checks.hosts_not_asked}
    assert checks.refused_host_days >= 30


@pytest.mark.parametrize(
    ("patch", "message"),
    [
        ({"confirm_after_hours": 6}, "confirm_after_hours"),
        ({"recheck_hours": 24, "confirm_after_hours": 24}, "before its next turn"),
        ({"past_posts_per_hour": 90}, "no faster than listed ones"),
        ({"guard_max_missing_share": 0.5}, "guard_max_missing_share"),
        ({"guard_min_answers": 0}, "guard_min_answers"),
        ({"page_delay_seconds": 0}, "page_delay_seconds"),
        ({"refused_host_days": 0}, "refused_host_days"),
        ({"hosts_not_asked": []}, "hosts_not_asked"),
        ({"hosts_not_asked": ["https://closed.example/"]}, "hosts_not_asked"),
        ({"hosts_not_asked": ["*.*.example"]}, "hosts_not_asked"),
    ],
)
def test_source_checks_that_could_hide_what_is_there_are_rejected(
    tmp_path: Path, patch, message
) -> None:
    path = _write_control(tmp_path, "source_checks", lambda payload: payload.update(patch))

    with pytest.raises(ValidationError, match=message):
        load_controlbox(path)


@pytest.mark.parametrize(
    ("patch", "message"),
    [
        (
            {"download_url": "https://example.com/releases/download/1.0.2/lightpanda"},
            "GitHub releases",
        ),
        (
            {
                "download_url": "https://github.com/lightpanda-io/browser/releases/download/nightly/lightpanda-aarch64-macos"
            },
            "pinned version",
        ),
        ({"sha256": "not-a-checksum"}, "sha256"),
        ({"new_login_daily_limit": -1}, "new_login_daily_limit"),
        ({"max_sessions": 0}, "max_sessions"),
        ({"max_sessions": 9}, "max_sessions"),
        ({"session_idle_seconds": 7200, "session_max_seconds": 3600}, "session_idle_seconds"),
        ({"ramp_last_accounts": ["guelph"]}, "ramp_last_accounts"),
        ({"lane_digest_timeout_seconds": 150, "lane_digest_wait_seconds": 60}, "lane digest"),
    ],
)
def test_unsafe_lightpanda_controls_are_rejected(tmp_path: Path, patch, message) -> None:
    path = _write_control(tmp_path, "instagram_lightpanda", lambda payload: payload.update(patch))

    with pytest.raises(ValidationError, match=message):
        load_controlbox(path)


def test_missing_feature_control_is_rejected(tmp_path: Path) -> None:
    path = _write_control(tmp_path, "admin", lambda payload: payload)
    (path / "admin.json").unlink()

    with pytest.raises(RuntimeError, match="Feature control file not found"):
        load_controlbox(path)


def test_promoter_template_qr_must_fit_inside_asset(tmp_path: Path) -> None:
    path = _write_control(
        tmp_path,
        "promoter_program",
        lambda payload: payload["approved_templates"][0]["qr_placement"].update(
            {"x": 0.8, "width": 0.4}
        ),
    )

    with pytest.raises(ValidationError, match="must fit inside the asset"):
        load_controlbox(path)


def test_promoter_template_ids_must_be_unique(tmp_path: Path) -> None:
    path = _write_control(
        tmp_path,
        "promoter_program",
        lambda payload: payload["approved_templates"][1].update(
            {"id": payload["approved_templates"][0]["id"]}
        ),
    )

    with pytest.raises(ValidationError, match="template IDs must be unique"):
        load_controlbox(path)


def test_promoter_map_buckets_must_be_unique_and_ascending(tmp_path: Path) -> None:
    path = _write_control(
        tmp_path,
        "promoter_program",
        lambda payload: payload.update({"map_visitor_bucket_maximums": [0, 49, 9]}),
    )

    with pytest.raises(ValidationError, match="visitor bucket maximums"):
        load_controlbox(path)


def test_promoter_payout_day_must_exist_in_every_month(tmp_path: Path) -> None:
    path = _write_control(
        tmp_path,
        "promoter_program",
        lambda payload: payload.update({"payout_day_of_month": 29}),
    )

    with pytest.raises(ValidationError, match="payout_day_of_month"):
        load_controlbox(path)


@pytest.mark.parametrize(
    "field,value",
    [
        ("maximum_filters_bytes", 0),
        ("request_timeout_ms", 0),
        ("retry_delays_ms", [0]),
        ("excluded_account_emails", ["not-an-email"]),
    ],
)
def test_discovery_query_limits_are_validated(tmp_path, field, value):
    directory = _write_control(
        tmp_path, "discovery_queries", lambda payload: payload.update({field: value})
    )
    with pytest.raises(ValidationError):
        load_controlbox(directory)


@pytest.mark.parametrize(
    "change",
    [
        {"pages": {"about": ["story"]}},
        {"pages": {"/about": []}},
        {"pages": {"/about": ["story", "story"]}},
        {"pages": {"/about": ["Our story"]}},
        {"seen_after_seconds": 200},
        {"maximum_section_seconds": 0},
    ],
)
def test_reading_map_sections_and_limits_are_validated(tmp_path, change):
    directory = _write_control(tmp_path, "reading_map", lambda payload: payload.update(change))
    with pytest.raises(ValidationError):
        load_controlbox(directory)


def test_discovery_controls_load_checked_in_feature_sources():
    assert controlbox.database.read_attempts == 3
    assert controlbox.image_delivery.first_row_image_count == 6
    assert controlbox.image_delivery.media_origin == "https://media.wat2do.io"


PREMIUM_PRICES = controlbox.premium.prices.model_dump()
EVENT_CHAT_STREAM = controlbox.event_chats.stream.model_dump()
PROOF_OF_WORK = controlbox.site_messages.proof_of_work.model_dump()
SITE_MESSAGES_AI = controlbox.site_messages.ai.model_dump()


def _ai_prices(**changes: float) -> dict:
    model = SITE_MESSAGES_AI["model"]
    prices = {**SITE_MESSAGES_AI["dollars_per_million_tokens"][model], **changes}
    return {"ai": {**SITE_MESSAGES_AI, "dollars_per_million_tokens": {model: prices}}}


def _campus_help(**changes: str | None) -> dict:
    office = {
        "name": "Counselling Services",
        "phone": "+15198884096",
        "written": "519-888-4096",
        "source": "https://uwaterloo.ca/about/contact-us",
    }
    return {"uwaterloo": {"country": "CA", "counselling": {**office, **changes}}}


def _ai_credit(**changes: int) -> dict:
    return {"ai": {**SITE_MESSAGES_AI, "credit": {**SITE_MESSAGES_AI["credit"], **changes}}}


@pytest.mark.parametrize(
    "feature,patch",
    [
        ("contact", {"recipient_emails": []}),
        ("contact", {"recipient_emails": ["not-an-email"]}),
        ("discord_announcements", {"channel_ids": ["events"]}),
        ("discord_announcements", {"channel_ids": ["1506442346219175966"] * 2}),
        ("discord_announcements", {"read_interval_seconds": 0}),
        ("discord_announcements", {"reread_days": 0}),
        ("discord_announcements", {"link_delay_seconds": 0}),
        ("discord_announcements", {"short_link_hours": -1}),
        ("discord_announcements", {"bot_token": "never here"}),
        ("site_messages", {"maximum_body_length": 0}),
        ("site_messages", {"maximum_page_path_length": 0}),
        ("site_messages", {"maximum_row_events": 0}),
        ("site_messages", {"rate_limit": {"maximum_requests": 0, "window_seconds": 600}}),
        ("site_messages", {"flood_limit": {"maximum_requests": 60, "window_seconds": 0}}),
        ("site_messages", {"proof_of_work": {**PROOF_OF_WORK, "iterations": 0}}),
        ("site_messages", {"proof_of_work": {**PROOF_OF_WORK, "minimum_counter": 301}}),
        # Another model needs its own prices, or its answers would be counted wrongly.
        ("site_messages", {"ai": {**SITE_MESSAGES_AI, "model": "claude-opus-5-6"}}),
        ("site_messages", _ai_prices(output=0)),
        ("site_messages", _ai_prices(cache_write=1.99)),
        ("site_messages", _ai_credit(renews_on_day=29)),
        ("site_messages", _ai_credit(stop_with_dollars_left=0)),
        ("site_messages", _ai_credit(stop_with_dollars_left=500)),
        ("site_messages", _ai_credit(maximum_dollars_per_day=0)),
        ("site_messages", {"ai": {**SITE_MESSAGES_AI, "maximum_turns": 0}}),
        ("site_messages", {"ai": {**SITE_MESSAGES_AI, "maximum_search_rounds": 0}}),
        ("site_messages", {"ai": {**SITE_MESSAGES_AI, "maximum_searches": 0}}),
        ("site_messages", {"ai": {**SITE_MESSAGES_AI, "answer_timeout_seconds": 31}}),
        # One request may not have longer than the answer it is part of.
        ("site_messages", {"ai": {**SITE_MESSAGES_AI, "answer_timeout_seconds": 11}}),
        ("site_messages", {"ai": {**SITE_MESSAGES_AI, "temperature": 0}}),
        ("danger_words", {"patterns": []}),
        ("danger_words", {"patterns": [""]}),
        ("danger_words", {"words": ["suicid"]}),
        ("campus_help", _campus_help(phone="519-888-4096")),
        ("campus_help", _campus_help(written=None)),
        ("campus_help", _campus_help(email="help@example.com")),
        ("campus_help", _campus_help(phone=None, written=None)),
        ("campus_help", _campus_help(source="")),
        ("event_discovery", {"initial_render_count": 0}),
        ("event_discovery", {"initial_render_count": 101}),
        ("database", {"read_attempts": 0}),
        ("database", {"read_attempts": 6}),
        ("database", {"read_backoff_initial_seconds": -1}),
        ("database", {"read_backoff_jitter_seconds": -1}),
        ("database", {"read_backoff_max_seconds": float("inf")}),
        ("database", {"read_backoff_max_seconds": 0.01}),
        ("client_cache", {"event_feed_retries": -1}),
        ("client_cache", {"event_feed_retries": 6}),
        ("discovery_cache", {"schema_version": 0}),
        ("discovery_cache", {"page_concurrency": 0}),
        ("discovery_cache", {"page_concurrency": 9}),
        ("discovery_cache", {"maximum_page_count": 0}),
        ("discovery_cache", {"maximum_school_count": 0}),
        ("discovery_cache", {"refresh_interval_seconds": 0}),
        ("discovery_cache", {"cdn_stale_while_revalidate_seconds": 0}),
        ("discovery_cache", {"cdn_ttl_seconds": 7201}),
        # Fresh and stale together may never pass two hours.
        ("discovery_cache", {"cdn_ttl_seconds": 7200}),
        ("discovery_cache", {"page_minimum_ttl_seconds": 0}),
        ("discovery_cache", {"page_minimum_ttl_seconds": 301}),
        ("poster_reading", {"reasoning_effort": "most"}),
        ("poster_reading", {"service_tier": "slow"}),
        ("poster_reading", {"answer_timeout_seconds": 0}),
        ("uploads", {"event_video_max_size_bytes": 0}),
        ("uploads", {"event_video_download_timeout_seconds": 0}),
        ("uploads", {"claim_proof_max_size_bytes": 0}),
        ("uploads", {"claim_proof_allowed_mime_types": []}),
        # A type whose bytes the upload check cannot verify would be stored as sent.
        ("uploads", {"claim_proof_allowed_mime_types": ["image/png", "application/pdf"]}),
        ("uploads", {"claim_proof_allowed_mime_types": ["video/mp4", "video/mp4"]}),
        ("ai_crawlers", {"training": []}),
        ("ai_crawlers", {"training": ["GPTBot", "gptbot"]}),
        # Looked for anywhere in a visitor's User-Agent: these would refuse people or search engines.
        ("ai_crawlers", {"training": [""]}),
        ("ai_crawlers", {"training": ["bot"]}),
        ("ai_crawlers", {"training": ["Mozilla"]}),
        ("ai_crawlers", {"training": ["Googlebot"]}),
        ("image_delivery", {"first_row_image_count": 0}),
        ("image_delivery", {"first_row_image_count": 25}),
        ("image_delivery", {"media_origin": "http://media.wat2do.io"}),
        ("image_delivery", {"media_origin": "https://media.wat2do.io/"}),
        ("image_delivery", {"media_origin": "https://wat2do.io/media"}),
        ("uploads", {"event_image_thumbnail_width_pixels": 1080}),
        ("uploads", {"event_image_thumbnail_quality": 0}),
        ("uploads", {"club_logo_thumbnail_size_pixels": 0}),
        ("uploads", {"club_logo_thumbnail_size_pixels": 1080}),
        ("uploads", {"club_logo_thumbnail_quality": 101}),
        ("uploads", {"thumbnail_suffix": ".webp"}),
        ("uploads", {"thumbnail_suffix": "/thumb.webp"}),
        ("uploads", {"thumbnail_suffix": ".thumb.jpg"}),
        ("authentication", {"signed_in_cookie": ""}),
        ("authentication", {"signed_in_cookie": "Signed_In"}),
        ("authentication", {"signed_in_cookie": "signed in"}),
        ("authentication", {"signed_in_cookie": "signed_in=1"}),
        ("authentication", {"signed_in_cookie": "signed_in;path"}),
    ],
)
def test_discovery_control_limits_reject_unsafe_configuration(tmp_path, feature, patch):
    directory = _write_control(tmp_path, feature, lambda payload: payload.update(patch))
    with pytest.raises(ValidationError):
        load_controlbox(directory)


@pytest.mark.parametrize(
    "mutate",
    [
        lambda seasons: seasons["definitions"]["homecoming"].update(labels={"fr": "HOCO"}),
        lambda seasons: seasons["definitions"]["homecoming"].update(labels={"en": " "}),
        lambda seasons: seasons["schools"].update(
            {"Bad Slug": {"instructions": "test", "seasons": []}}
        ),
        lambda seasons: seasons["schools"]["uwaterloo"]["seasons"][0].update(id="unknown"),
        lambda seasons: seasons["schools"]["uwaterloo"]["seasons"][0]["display_windows"][0].update(
            filter_id="unknown"
        ),
        lambda seasons: seasons["schools"]["uwaterloo"]["seasons"][1]["display_windows"][0].pop(
            "filter_id"
        ),
        lambda seasons: seasons["schools"]["uwaterloo"]["seasons"].append(
            seasons["schools"]["uwaterloo"]["seasons"][0]
        ),
        lambda seasons: seasons["schools"]["uwaterloo"]["seasons"][0].update(
            display_windows=[
                {
                    "start_date": "2026-10-02",
                    "end_date": "2026-10-01",
                    "source_url": "https://uwaterloo.ca/calendar",
                }
            ]
        ),
        lambda seasons: seasons["schools"]["uwaterloo"]["seasons"][0].update(
            display_windows=[
                {"start_date": "2026-10-01", "end_date": "2026-10-02", "source_url": "not-a-url"}
            ]
        ),
        lambda seasons: seasons["schools"]["uwaterloo"]["seasons"][0].update(
            display_windows=[
                {
                    "start_date": "2026-10-01",
                    "end_date": "2026-10-02",
                    "source_url": "https://uwaterloo.ca/calendar",
                }
            ]
            * 2
        ),
    ],
)
def test_campus_seasons_reject_invalid_configuration(tmp_path, mutate):
    directory = _write_control(
        tmp_path, "event_discovery", lambda payload: mutate(payload["campus_seasons"])
    )
    with pytest.raises(ValidationError):
        load_controlbox(directory)


def test_instagram_browser_controls_have_one_shared_timing_source():
    assert controlbox.instagram_browser.school_switcher_username_overrides == {
        "uwaterloo": "wat2do.ca"
    }
    assert controlbox.instagram_browser.bootstrap_profile_school == "uwaterloo"
    assert controlbox.instagram_browser.actions == ("like", "repost")
    assert controlbox.instagram_browser.parallel_tabs == 2
    assert controlbox.instagram_browser.bridge_retry_limit == 3
    assert controlbox.instagram_browser.storage_busy_timeout_seconds == 2
    assert controlbox.instagram_browser.storage_retry_limit == 3
    assert controlbox.instagram_browser.storage_retry_interval_seconds == 1
    assert controlbox.instagram_browser.apple_event_timeout_seconds == 3
    assert controlbox.instagram_browser.navigation_interval_seconds == 1
    assert controlbox.instagram_browser.rate_limit_backoff_seconds == 120
    assert controlbox.instagram_browser.rate_limit_max_backoff_seconds == 1800
    assert controlbox.instagram_browser.rate_limit_recovery_seconds == 900
    assert controlbox.instagram_browser.viewport_warm_timeout_seconds == 3
    assert controlbox.instagram_browser.primary_minimum_viewport_width == 1024
    assert controlbox.instagram_browser.secondary_cleanup_timeout_seconds == 5
    assert controlbox.instagram_browser.cancellation_confirm_retry_seconds == 60
    assert controlbox.instagram_browser.uncertain_engagement_hold_seconds == 300
    assert controlbox.instagram_browser.account_transition_grace_seconds == 2
    assert controlbox.instagram_browser.job_timeout_seconds == 120
    assert controlbox.instagram_browser.result_timeout_seconds == 300
    assert controlbox.instagram_browser.engagement_interval_seconds == 10
    assert controlbox.instagram_browser.engagement_max_wait_seconds == 30
    assert controlbox.instagram_browser.source_page_size == 100
    assert controlbox.instagram_browser.worker_log_max_bytes == 8388608
    assert controlbox.instagram_browser.worker_log_backup_count == 3
    assert controlbox.instagram_browser.result_timeout_seconds > (
        controlbox.instagram_browser.job_timeout_seconds
    )
    assert not hasattr(controlbox.instagram_digest, "request_timeout_seconds")
    assert not hasattr(controlbox.instagram_digest, "interaction_timeout_seconds")
    assert not hasattr(controlbox.instagram_digest, "poll_interval_seconds")


@pytest.mark.parametrize(
    "patch",
    [
        {"request_timeout_seconds": 0},
        {"request_timeout_seconds": 121},
        {"apple_event_timeout_seconds": 0},
        {"apple_event_timeout_seconds": 31},
        {"apple_event_timeout_seconds": 121},
        {"navigation_interval_seconds": 0},
        {"navigation_interval_seconds": 30},
        {"navigation_interval_seconds": 31},
        {"rate_limit_backoff_seconds": 0},
        {"rate_limit_backoff_seconds": 300},
        {"rate_limit_backoff_seconds": 3601},
        {"rate_limit_max_backoff_seconds": 0},
        {"rate_limit_max_backoff_seconds": 119},
        {"rate_limit_max_backoff_seconds": 3601},
        {"rate_limit_recovery_seconds": 0},
        {"rate_limit_recovery_seconds": 119},
        {"rate_limit_recovery_seconds": 86401},
        {"viewport_warm_timeout_seconds": 0},
        {"viewport_warm_timeout_seconds": 31},
        {"viewport_warm_timeout_seconds": 121},
        {"primary_minimum_viewport_width": 1023},
        {"primary_minimum_viewport_width": 4097},
        {"interaction_timeout_seconds": 0},
        {"account_transition_grace_seconds": 0},
        {"account_transition_grace_seconds": 31},
        {"account_transition_grace_seconds": 121},
        {"secondary_cleanup_timeout_seconds": 0},
        {"secondary_cleanup_timeout_seconds": 31},
        {"secondary_cleanup_timeout_seconds": 121},
        {"cancellation_confirm_retry_seconds": 0},
        {"cancellation_confirm_retry_seconds": 3601},
        {"uncertain_engagement_hold_seconds": 59},
        {"uncertain_engagement_hold_seconds": 86401},
        {"poll_interval_seconds": 0},
        {"worker_poll_interval_seconds": 0},
        {"bridge_retry_limit": 0},
        {"parallel_tabs": 1},
        {"bridge_retry_limit": 11},
        {"storage_busy_timeout_seconds": 0},
        {"storage_busy_timeout_seconds": 11},
        {"storage_retry_limit": 0},
        {"storage_retry_limit": 11},
        {"storage_retry_interval_seconds": 0},
        {"storage_retry_interval_seconds": 31},
        {
            "storage_busy_timeout_seconds": 10,
            "storage_retry_limit": 10,
            "storage_retry_interval_seconds": 10,
        },
        {"bootstrap_profile_school": "../uwaterloo"},
        {"bootstrap_profile_school": ""},
        {"bootstrap_profile_school": "a" * 24},
        {"job_timeout_seconds": 0},
        {"job_timeout_seconds": 301},
        {"result_timeout_seconds": 120},
        {"source_poll_interval_seconds": 0},
        {"source_page_size": 0},
        {"source_page_size": 1001},
        {"following_page_size": 11},
        {"following_page_size": 201},
        {"following_page_delay_min_seconds": 0},
        {"following_page_delay_min_seconds": 13},
        {"following_list_delay_min_seconds": 21},
        {"following_list_delay_max_seconds": 3601},
        {"following_requests_per_hour": 0},
        {"following_requests_per_hour": 3601},
        {"following_result_retention_seconds": 599},
        {"worker_log_max_bytes": 65535},
        {"worker_log_max_bytes": 67108865},
        {"worker_log_backup_count": 0},
        {"worker_log_backup_count": 11},
        {"engagement_interval_seconds": 0},
        {"engagement_max_wait_seconds": 0},
        {"engagement_max_wait_seconds": 3601},
        {"actions": []},
        {"actions": ["like", "like"]},
        {"actions": ["unlike"]},
        {"school_switcher_username_overrides": {"uwaterloo": "someone_else"}},
        {"school_switcher_username_overrides": {"../uwaterloo": "wat2do.ca"}},
        {"school_switcher_username_overrides": {"uwaterloo": "wat2do." + "a" * 30}},
        {"sessionid": "credentials-do-not-belong-in-controlbox"},
    ],
)
def test_instagram_browser_controls_reject_unsafe_worker_configuration(tmp_path, patch):
    directory = _write_control(
        tmp_path,
        "instagram_browser",
        lambda payload: payload.update(patch),
    )
    with pytest.raises(ValidationError):
        load_controlbox(directory)


@pytest.mark.parametrize(
    "patch",
    [
        {"minimum_free_disk_mb": 0},
        {"minimum_free_disk_mb": 65537},
        {"build_target_max_mb": 1023},
        {"build_target_max_mb": 65537},
        {"build_jobs": 0},
        {"build_jobs": 17},
        {"binaries_to_keep": 0},
        {"binaries_to_keep": 21},
        {"build_timeout_minutes": 4},
        {"build_timeout_minutes": 61},
        {"process_timeout_minutes": 5},
        {"process_timeout_minutes": 61},
        {"uv_version": "0.12.23"},
    ],
)
def test_notification_workflow_controls_reject_unsafe_setup(tmp_path, patch):
    directory = _write_control(
        tmp_path, "notification_workflow", lambda payload: payload.update(patch)
    )
    with pytest.raises(ValidationError):
        load_controlbox(directory)


@pytest.mark.parametrize(
    "patch",
    [
        {"runner_count": 0},
        {"runner_version": "latest"},
        {"download_timeout_seconds": 0},
        {"download_connect_timeout_seconds": 0},
        {"download_timeout_seconds": 30, "download_connect_timeout_seconds": 60},
        {"download_retry_limit": 6},
        {"setup_timeout_seconds": 0},
        {"setup_timeout_seconds": 1801},
        {"log_retention_days": 0},
        {"log_page_size_megabytes": 0},
    ],
)
def test_runner_setup_controls_reject_unsafe_installation(tmp_path, patch):
    directory = _write_control(tmp_path, "runner_setup", lambda payload: payload.update(patch))
    with pytest.raises(ValidationError):
        load_controlbox(directory)


@pytest.mark.parametrize(
    "patch",
    [
        {"command_timeout_seconds": 0},
        {"dump_retry_limit": 6},
        {"max_consecutive_dump_failures": 0},
        {"verification_retry_limit": 0},
        {"stale_scroll_limit": 0},
        {"run_timeout_seconds": 30},
        {"safe_y_max": 450},
        {"tap_settle_seconds": 0},
        {"ui_poll_interval_seconds": float("inf")},
        {"max_menu_close_attempts": 0},
    ],
)
def test_instagram_bell_setup_controls_reject_unsafe_automation(tmp_path, patch):
    directory = _write_control(
        tmp_path, "instagram_bell_setup", lambda payload: payload.update(patch)
    )
    with pytest.raises(ValidationError):
        load_controlbox(directory)


@pytest.mark.parametrize(
    "field",
    [
        "business_name",
        "location",
        "website",
        "reason_for_support",
        "proposed_banner_text",
        "student_traffic_per_week",
        "discount",
        "email",
    ],
)
def test_business_nomination_limits_must_be_positive(tmp_path: Path, field: str) -> None:
    directory = _write_control(
        tmp_path,
        "contact",
        lambda payload: payload["business_support"].update({field: 0}),
    )
    with pytest.raises(ValidationError):
        load_controlbox(directory)


@pytest.mark.parametrize(
    "field,value",
    [
        ("featured_count", 0),
        ("featured_window_days", 0),
        ("row_card_count", 0),
    ],
)
def test_event_highlight_controls_reject_invalid_configuration(tmp_path, field, value):
    directory = _write_control(
        tmp_path, "event_discovery", lambda data: data["highlights"].update({field: value})
    )
    with pytest.raises(ValidationError):
        load_controlbox(directory)


@pytest.mark.parametrize(
    "field,value",
    [
        ("calendar_scroll_hour", 24),
        ("map_initial_zoom", 23),
        ("map_cluster_radius", 0),
        ("map_marker_viewport_padding_px", -1),
        ("map_marker_preview_count", 0),
        ("map_style", "http://tiles.example/style"),
        ("map_dark_style", "mapbox://styles/mapbox/dark-v11"),
        ("map_campus_centers", {"uwaterloo": [-80.5449]}),
        ("map_campus_centers", {"uwaterloo": [-80.5449, 95]}),
    ],
)
def test_event_view_controls_reject_invalid_configuration(tmp_path, field, value):
    directory = _write_control(
        tmp_path, "event_discovery", lambda data: data["views"].update({field: value})
    )
    with pytest.raises(ValidationError):
        load_controlbox(directory)


@pytest.mark.parametrize(
    "field,value",
    [
        ("min_distance_metres", 0),
        ("min_distance_metres", 4000),
        ("max_tilt_degrees", 90),
        ("place_snap_metres", -1),
        ("pin_reach_px", 0),
        ("campus_pin_metres_per_pixel", 0),
        ("tiles_url", "http://tiles.example/planet"),
        ("glyphs_url", "https://tiles.example/fonts"),
        ("slow_frame_ms", 0),
    ],
)
def test_campus_world_controls_reject_invalid_configuration(tmp_path, field, value):
    directory = _write_control(
        tmp_path,
        "event_discovery",
        lambda data: data["views"]["campus_world"].update({field: value}),
    )
    with pytest.raises(ValidationError):
        load_controlbox(directory)


@pytest.mark.parametrize(
    "field,value",
    [
        ("search_url", "http://nominatim.example/search"),
        ("user_agent", ""),
        ("request_interval_seconds", 0.5),
        ("request_timeout_seconds", 0),
        ("search_radius_degrees", 0),
        ("shared_address_metres", 0),
        ("campus_radius_metres", 0),
        ("town_radius_metres", 0),
        ("same_place_metres", 0),
        ("candidate_count", 0),
        ("not_found_retry_days", 0),
        ("claim_lease_seconds", 30),
        ("idle_poll_seconds", 0),
        ("feed_refresh_seconds", 0),
        ("known_places", {"uwaterloo": {"Davis Centre": [-80.54]}}),
        ("known_places", {"uwaterloo": {"Davis Centre": [-80.54, 95]}}),
        ("known_places", {"uwaterloo": {" ": [-80.54, 43.47]}}),
    ],
)
def test_map_geocoding_controls_reject_invalid_configuration(tmp_path, field, value):
    directory = _write_control(
        tmp_path, "event_discovery", lambda data: data["map_geocoding"].update({field: value})
    )
    with pytest.raises(ValidationError):
        load_controlbox(directory)


def test_known_map_places_must_belong_to_a_configured_school(tmp_path):
    directory = _write_control(
        tmp_path,
        "event_discovery",
        lambda data: data["map_geocoding"]["known_places"].update(unknown={"Hall": [0, 0]}),
    )
    with pytest.raises(ValidationError, match="known map places"):
        load_controlbox(directory)


@pytest.mark.parametrize(
    "change",
    [
        lambda data: data["views"]["map_campus_centers"].pop("mun"),
        lambda data: data["views"]["map_campus_centers"].update(unknown=[0, 0]),
    ],
)
def test_event_view_controls_require_a_campus_center_per_school(tmp_path, change):
    directory = _write_control(tmp_path, "event_discovery", change)
    with pytest.raises(ValidationError, match="map campus center"):
        load_controlbox(directory)


def test_sittings_start_inside_action_hours_on_their_own_claude_login() -> None:
    control = load_controlbox()
    sessions = control.instagram_sessions
    emulator = control.instagram_emulator
    assert emulator.action_start_hour <= sessions.start_hour < emulator.action_end_hour
    # After the morning's first curation run has drafted the day's carousels.
    assert (sessions.start_hour, sessions.start_minute) > (
        min(control.instagram_publishing.curation_hours),
        control.instagram_publishing.curation_minute,
    )
    # Tony, 2026-12-02: every agent runs on the one shared default login (~/.claude).
    assert sessions.claude_config_dir == "~/.claude"


def test_the_draft_audit_and_quality_test_never_use_the_ingestion_login() -> None:
    control = load_controlbox().instagram_publishing
    assert control.quality_claude_config_dir == "~/.claude"


def test_the_emulator_worker_acts_only_in_waking_hours() -> None:
    control = load_controlbox().instagram_emulator
    assert control.action_start_hour < control.action_end_hour


@pytest.mark.parametrize(
    ("feature", "change", "message"),
    [
        (
            "instagram_emulator",
            {"action_start_hour": 22, "action_end_hour": 9},
            "action_start_hour",
        ),
        (
            "instagram_publishing",
            {"minimum_stickers_per_event": 4, "maximum_stickers_per_event": 3},
            "minimum stickers",
        ),
    ],
)
def test_inverted_emulator_windows_are_rejected(
    tmp_path: Path, feature: str, change: dict, message: str
) -> None:
    path = _write_control(tmp_path, feature, lambda payload: payload.update(change))
    with pytest.raises(ValidationError, match=message):
        load_controlbox(path)


def test_instagram_emulator_spreads_accounts_within_the_app_limit() -> None:
    control = load_controlbox().instagram_emulator
    per_user = Counter(control.android_user_by_school.values())
    assert max(per_user.values()) <= 10
    assert control.step_delay_min_seconds <= control.step_delay_max_seconds


def test_instagram_emulator_rejects_more_than_ten_accounts_on_one_user(tmp_path: Path) -> None:
    path = _write_control(
        tmp_path,
        "instagram_emulator",
        lambda payload: payload.update(
            {"android_user_by_school": {f"school-{index}": 0 for index in range(11)}}
        ),
    )
    with pytest.raises(ValidationError, match="at most ten"):
        load_controlbox(path)


def test_instagram_emulator_counts_hidden_school_accounts_toward_the_app_limit(
    tmp_path: Path,
) -> None:
    path = _write_control(
        tmp_path,
        "instagram_emulator",
        lambda payload: payload.update(
            {
                "android_user_by_school": {f"school-{index}": 0 for index in range(10)},
                "hidden_school_accounts": {"testu": {"android_user": 0, "username": "test"}},
            }
        ),
    )
    with pytest.raises(ValidationError, match="at most ten"):
        load_controlbox(path)


def test_instagram_emulator_keeps_hidden_schools_out_of_the_worker(tmp_path: Path) -> None:
    path = _write_control(
        tmp_path,
        "instagram_emulator",
        lambda payload: payload["hidden_school_accounts"].update(
            {"uwaterloo": {"android_user": 12, "username": "test"}}
        ),
    )
    with pytest.raises(ValidationError, match="cannot be a worker account"):
        load_controlbox(path)


@pytest.mark.parametrize(
    "paths", [["databases"], ["shared_prefs/x"], ["../etc"], ["files/../databases"], []]
)
def test_instagram_emulator_never_deletes_what_keeps_accounts_logged_in(
    tmp_path: Path, paths
) -> None:
    path = _write_control(
        tmp_path,
        "instagram_emulator",
        lambda payload: payload.update({"instagram_cache_paths": paths}),
    )
    with pytest.raises(ValidationError):
        load_controlbox(path)


def test_instagram_emulator_rejects_an_inverted_step_window(tmp_path: Path) -> None:
    path = _write_control(
        tmp_path,
        "instagram_emulator",
        lambda payload: payload.update({"step_delay_min_seconds": 5, "step_delay_max_seconds": 1}),
    )
    with pytest.raises(ValidationError, match="step_delay_min_seconds"):
        load_controlbox(path)


def test_pain_points_need_an_about_line_for_every_competitor() -> None:
    raw = controlbox.competitor_pain_points.model_dump()
    with pytest.raises(ValidationError, match="about must describe"):
        type(controlbox.competitor_pain_points).model_validate({**raw, "about": {}})
    with pytest.raises(ValidationError, match="reddit lanes are built in"):
        type(controlbox.competitor_pain_points).model_validate(
            {**raw, "lanes": {**raw["lanes"], "reddit": "Reddit threads"}}
        )


def test_instagram_emulator_rejects_an_inverted_keystroke_window(tmp_path: Path) -> None:
    path = _write_control(
        tmp_path,
        "instagram_emulator",
        lambda payload: payload.update(
            {"keystroke_delay_min_seconds": 2, "keystroke_delay_max_seconds": 1}
        ),
    )
    with pytest.raises(ValidationError, match="keystroke_delay_min_seconds"):
        load_controlbox(path)


def test_outreach_sweeps_daily_with_a_school_club_link() -> None:
    control = load_controlbox().outreach
    assert control.sweep_interval_hours == 24
    assert "{school}" in control.club_url_template and "{club_id}" in control.club_url_template


def test_outreach_rejects_a_club_link_without_the_club(tmp_path: Path) -> None:
    path = _write_control(
        tmp_path,
        "outreach",
        lambda payload: payload.update({"club_url_template": "https://{school}.wat2do.io/clubs"}),
    )
    with pytest.raises(ValidationError, match="club_url_template"):
        load_controlbox(path)


def test_outreach_pitches_waterloo_with_a_claim_link() -> None:
    control = load_controlbox().outreach
    assert control.pitch_schools == ["uwaterloo"]
    assert "{school}" in control.claim_url_template and "{token}" in control.claim_url_template
    assert control.payout_terms_url_template == "https://{school}.wat2do.io/club-payout-terms"


def test_every_pitched_school_takes_part_in_club_payouts() -> None:
    # Every pitch offers the club payout, so a pitched school must be one that pays it.
    box = load_controlbox()
    assert set(box.outreach.pitch_schools) <= set(box.club_payouts.schools)


def test_club_payouts_pay_three_dollars_a_scan_within_limits() -> None:
    control = load_controlbox().club_payouts
    assert (control.rate_cents, control.currency) == (300, "cad")
    assert control.max_payout_cents_per_club_per_month >= control.rate_cents
    assert 1 <= control.payout_day_of_month <= 28


@pytest.mark.parametrize(
    "patch",
    [
        {"rate_cents": 0},
        {"currency": "usd"},
        {"schools": []},
        {"schools": ["uwaterloo", "uwaterloo"]},
        {"schools": ["UWaterloo"]},
        {"max_payout_cents_per_club_per_month": 100},
        {"payout_day_of_month": 31},
        {"terms_effective_date": "soon"},
    ],
)
def test_club_payouts_reject_unusable_settings(tmp_path: Path, patch: dict) -> None:
    path = _write_control(tmp_path, "club_payouts", lambda payload: payload.update(patch))
    with pytest.raises(ValidationError):
        load_controlbox(path)


@pytest.mark.parametrize(
    "patch",
    [{"contact_email": "team at wat2do"}, {"data_policy_effective_date": "2026-13-01"}],
)
def test_legal_controls_reject_an_unusable_contact_or_date(tmp_path: Path, patch: dict) -> None:
    path = _write_control(tmp_path, "legal", lambda payload: payload.update(patch))
    with pytest.raises(ValidationError):
        load_controlbox(path)


def test_dip_and_drink_is_a_tmu_partner_with_a_week_of_banner() -> None:
    control = load_controlbox().partners
    assert control.banner_lead_days == 7
    (partner,) = control.partners
    # Instagram spells the account "offical", and events store it that way.
    assert partner.instagram_handle == "dipanddrink.offical"
    assert (partner.name, partner.discount_percent, partner.discount_code) == (
        "Dip & Drink",
        20,
        "WAT2DO",
    )
    assert partner.schools == ["tmu"]


@pytest.mark.parametrize(
    "patch",
    [
        {"banner_lead_days": 0},
        {"instagram_handle": "@dipanddrink.offical"},
        {"instagram_handle": "DipAndDrink.offical"},
        {"name": ""},
        {"discount_percent": 0},
        {"discount_percent": 101},
        {"discount_code": "wat2do"},
        {"schools": []},
        {"schools": ["tmu", "tmu"]},
        {"schools": ["TMU"]},
    ],
)
def test_partners_reject_unusable_settings(tmp_path: Path, patch: dict) -> None:
    def mutate(payload: dict) -> None:
        if "banner_lead_days" in patch:
            payload.update(patch)
        else:
            payload["partners"][0].update(patch)

    path = _write_control(tmp_path, "partners", mutate)
    with pytest.raises(ValidationError):
        load_controlbox(path)


def _team_photos(**changes) -> dict:
    photo = f"https://media.wat2do.io/event-images/{0:032x}.jpg"
    team = {"school": "guelph", "sport": "Hockey", "players": "women", "photos": [photo]}
    return {**team, **changes}


def _with_teams(tmp_path: Path, *teams: dict) -> Path:
    return _write_control(
        tmp_path, "team_photos", lambda payload: payload.update(teams=list(teams))
    )


@pytest.mark.parametrize(
    "patch",
    [
        {"school": "Guelph"},
        {"sport": ""},
        {"players": "mixed"},
        {"photos": []},
        # Only copies in our own storage: an athletics site's address may change or refuse.
        {"photos": ["https://images.sidearmdev.com/fit?url=photo.jpg"]},
        {"photos": ["https://media.wat2do.io/organization-logos/logo.jpg"]},
    ],
)
def test_team_photos_reject_unusable_teams(tmp_path: Path, patch: dict) -> None:
    with pytest.raises(ValidationError):
        load_controlbox(_with_teams(tmp_path, _team_photos(**patch)))


def test_a_team_is_listed_once_and_a_photo_shows_one_team(tmp_path: Path) -> None:
    (photo,) = _team_photos()["photos"]
    other = photo.replace("0.jpg", "1.jpg")
    men = _team_photos(players="men", photos=[other])
    assert (
        len(load_controlbox(_with_teams(tmp_path / "a", _team_photos(), men)).team_photos.teams)
        == 2
    )
    with pytest.raises(ValidationError, match="listed once"):
        load_controlbox(_with_teams(tmp_path / "b", _team_photos(), _team_photos(photos=[other])))
    with pytest.raises(ValidationError, match="one team"):
        load_controlbox(_with_teams(tmp_path / "c", _team_photos(), _team_photos(players="men")))


def test_a_partner_is_listed_once(tmp_path: Path) -> None:
    path = _write_control(
        tmp_path,
        "partners",
        lambda payload: payload["partners"].append(dict(payload["partners"][0])),
    )
    with pytest.raises(ValidationError, match="listed once"):
        load_controlbox(path)


@pytest.mark.parametrize(
    "patch",
    [
        {"claim_url_template": "https://{school}.wat2do.io/claim"},
        {"payout_terms_url_template": "https://wat2do.io/club-payout-terms"},
        {"pitch_schools": []},
        {"pitch_schools": ["uwaterloo", "uwaterloo"]},
        {"pitch_schools": ["UWaterloo"]},
        {"pitch_model": "gpt-5"},
    ],
)
def test_outreach_rejects_unusable_pitch_settings(tmp_path: Path, patch: dict) -> None:
    path = _write_control(tmp_path, "outreach", lambda payload: payload.update(patch))
    with pytest.raises(ValidationError):
        load_controlbox(path)


def test_follow_control_names_every_uoft_campus_for_the_others() -> None:
    names = controlbox.instagram_follow.school_names
    assert {"uoft", "utsc", "utsg"} <= set(names["utm"])
    assert controlbox.instagram_follow.crawl_miss_streak == 20
    assert controlbox.instagram_follow.crawl_mutual_follow_threshold == 3
    assert controlbox.instagram_follow.follows_per_account_per_day == 300


@pytest.mark.parametrize(
    ("ramp", "error"),
    [
        ({"end_date": "2026-12-18"}, "must end after it starts"),
        ({"follows_per_day": []}, "at least 1 item"),
        ({"follows_per_day": [20, 301]}, "follows_per_account_per_day"),
        ({"follows_per_hour": 41}, "follows_per_account_per_hour"),
    ],
)
def test_a_follow_ramp_must_be_a_gentle_start(tmp_path: Path, ramp: dict, error: str) -> None:
    gentle = {
        "start_date": "2026-12-18",
        "end_date": "2027-01-15",
        "follows_per_day": [20, 30, 40, 50],
        "follows_per_hour": 6,
    }
    path = _write_control(
        tmp_path,
        "instagram_follow",
        lambda payload: payload.update({"new_account_ramps": {"newu": gentle | ramp}}),
    )
    with pytest.raises(ValidationError, match=error):
        load_controlbox(path)


def test_following_reads_are_paced_by_the_browser_controls() -> None:
    control = controlbox.instagram_browser
    # The prototype's proven page size; the hourly cap spaces reads at least
    # 3600 / cap seconds apart, and a refusal holds only these reads.
    assert control.following_page_size == 50
    assert 0 < control.following_page_delay_min_seconds <= control.following_page_delay_max_seconds
    assert 0 < control.following_list_delay_min_seconds <= control.following_list_delay_max_seconds
    assert 3600 / control.following_requests_per_hour >= 1


def test_follow_crawl_checks_must_not_start_slower_than_their_maximum(tmp_path: Path) -> None:
    path = _write_control(
        tmp_path,
        "instagram_follow",
        lambda payload: payload.update({"crawl_poll_seconds": 61, "crawl_poll_max_seconds": 60}),
    )
    with pytest.raises(ValidationError, match="crawl_poll_seconds"):
        load_controlbox(path)


def test_follow_crawl_needs_at_least_two_clubs_for_a_mutual_follow(tmp_path: Path) -> None:
    path = _write_control(
        tmp_path,
        "instagram_follow",
        lambda payload: payload.update({"crawl_mutual_follow_threshold": 1}),
    )
    with pytest.raises(ValidationError):
        load_controlbox(path)


def test_follow_profile_read_delays_must_be_ordered(tmp_path: Path) -> None:
    path = _write_control(
        tmp_path,
        "instagram_follow",
        lambda payload: payload.update({"profile_read_delay_min_seconds": 10}),
    )

    with pytest.raises(ValidationError, match="must not exceed the maximum"):
        load_controlbox(path)


def test_outreach_formality_points_must_add_up_to_100(tmp_path: Path) -> None:
    def shrink(payload):
        payload["formality"]["points"]["instagram"] = 5

    path = _write_control(tmp_path, "outreach", shrink)
    with pytest.raises(ValidationError, match="add up to 100"):
        load_controlbox(path)


def test_login_recovery_must_cover_the_security_code_wait(tmp_path) -> None:
    directory = _write_control(
        tmp_path,
        "instagram_browser",
        lambda payload: payload.update(
            login_recovery_timeout_seconds=60,
            login_code_wait_seconds=45,
            interaction_timeout_seconds=30,
        ),
    )
    with pytest.raises(ValidationError, match="security code wait"):
        load_controlbox(directory)


@pytest.mark.parametrize(
    ("patch", "message"),
    [
        ({"python_keep_alive_seconds": 60}, "must exceed upstream_idle_seconds"),
        ({"python_port": 8000}, "must differ from the public API port"),
        ({"database_connections": 6}, "less than or equal to 5"),
        ({"database_statement_timeout_milliseconds": 0}, "greater than or equal to 1000"),
        ({"shutdown_drain_seconds": 15}, "30 second stop timeout"),
    ],
)
def test_api_server_rejects_unsafe_settings(tmp_path: Path, patch, message) -> None:
    path = _write_control(tmp_path, "api_server", lambda payload: payload.update(patch))

    with pytest.raises(ValidationError, match=message):
        load_controlbox(path)


def test_api_cache_keeps_stats_briefly_and_constants_for_an_hour() -> None:
    stats = controlbox.api_cache.event_stats
    assert (stats.max_age_seconds, stats.shared_max_age_seconds) == (0, 30)
    assert stats.stale_while_revalidate_seconds == 120
    constants = controlbox.api_cache.constants
    assert (constants.max_age_seconds, constants.shared_max_age_seconds) == (3600, 3600)
    assert constants.stale_while_revalidate_seconds == 86400


def test_api_cache_keeps_the_public_catalog_a_minute_then_answers_stale_for_an_hour() -> None:
    catalog = controlbox.api_cache.public_catalog
    assert (catalog.max_age_seconds, catalog.shared_max_age_seconds) == (0, 60)
    assert catalog.stale_while_revalidate_seconds == 3600


@pytest.mark.parametrize(
    "patch",
    [
        {"max_age_seconds": -1},
        {"max_age_seconds": 86401},
        {"shared_max_age_seconds": 0},
        {"stale_while_revalidate_seconds": -1},
        {"stale_while_revalidate_seconds": 86401},
        {"private": True},
    ],
)
def test_api_cache_rejects_unsafe_lifetimes(tmp_path: Path, patch) -> None:
    path = _write_control(
        tmp_path, "api_cache", lambda payload: payload["event_stats"].update(patch)
    )

    with pytest.raises(ValidationError):
        load_controlbox(path)


def test_ticketing_ships_with_paid_tickets_off() -> None:
    control = controlbox.ticketing
    assert control.paid_tickets_enabled is False
    assert control.currency_by_country == {"CA": "cad", "US": "usd"}
    assert control.minimum_price_cents <= control.maximum_price_cents


@pytest.mark.parametrize(
    ("patch", "message"),
    [
        ({"minimum_price_cents": 60_000}, "minimum_price_cents cannot exceed"),
        ({"currency_by_country": {"CA": "cad"}}, "every school country"),
        ({"minimum_price_cents": 10}, "greater than or equal to 50"),
        ({"checkout_minutes": 20}, "greater than or equal to 30"),
        ({"check_in_opens_hours_before": -1}, "greater than or equal to 0"),
        ({"stripe_api_version": "latest"}, "String should match pattern"),
    ],
)
def test_ticketing_rejects_unsafe_settings(tmp_path: Path, patch, message) -> None:
    path = _write_control(tmp_path, "ticketing", lambda payload: payload.update(patch))
    with pytest.raises(ValidationError, match=message):
        load_controlbox(path)


def test_the_career_tier_ships_closed_with_its_label_pass_on() -> None:
    control = controlbox.premium
    assert control.open is False
    assert len(control.preview_email_hashes) == 1
    assert control.career_labels.enabled is True


@pytest.mark.parametrize(
    ("patch", "message"),
    [
        ({"preview_email_hashes": ["someone@example.com"]}, "String should match pattern"),
        ({"free_items": 21}, "less than or equal to 20"),
        ({"page_size": 2}, "free_items cannot exceed page_size"),
        ({"visit_rate_limit": {"maximum_requests": 0, "window_seconds": 60}}, "greater than"),
        ({"prices": {**PREMIUM_PRICES, "month_cents": 10}}, "greater than or equal to 50"),
        ({"prices": {**PREMIUM_PRICES, "term_cents": 2000}}, "less than its months one by one"),
        ({"currency_by_country": {"CA": "cad"}}, "Extra inputs are not permitted"),
    ],
)
def test_the_career_tier_rejects_unsafe_settings(tmp_path: Path, patch, message) -> None:
    path = _write_control(tmp_path, "premium", lambda payload: payload.update(patch))
    with pytest.raises(ValidationError, match=message):
        load_controlbox(path)


def test_the_event_chats_ship_closed() -> None:
    control = controlbox.event_chats
    assert control.open is False
    assert len(control.preview_email_hashes) == 1


@pytest.mark.parametrize(
    ("patch", "message"),
    [
        ({"preview_email_hashes": ["someone@example.com"]}, "String should match pattern"),
        ({"refused_word_hashes": ["word"]}, "String should match pattern"),
        ({"maximum_name_length": 1}, "minimum_name_length cannot exceed"),
        ({"slow_mode_seconds": [10, 30]}, "has to hold 0"),
        ({"same_text_limit": 1}, "greater than 1"),
        ({"stream": {**EVENT_CHAT_STREAM, "ping_seconds": 60}}, "less than or equal to 45"),
    ],
)
def test_the_event_chats_reject_unsafe_settings(tmp_path: Path, patch, message) -> None:
    path = _write_control(tmp_path, "event_chats", lambda payload: payload.update(patch))
    with pytest.raises(ValidationError, match=message):
        load_controlbox(path)


def test_club_directories_are_named_once_and_list_their_schools(tmp_path: Path) -> None:
    names = [directory.name for directory in controlbox.ingestion.club_directories]
    assert "WUSA Clubs" in names
    assert all(directory.schools for directory in controlbox.ingestion.club_directories)

    def duplicate(payload: dict) -> None:
        payload["club_directories"].append(payload["club_directories"][0])

    with pytest.raises(ValidationError, match="Club directory names must be unique"):
        load_controlbox(_write_control(tmp_path, "ingestion", duplicate))


def test_notification_inbox_control_is_loaded() -> None:
    assert controlbox.notification_inbox.page_size == 30
    assert controlbox.notification_inbox.retention_days == 90
    assert controlbox.notification_inbox.refresh_seconds == 300


@pytest.mark.parametrize(
    "field,value",
    [
        ("page_size", 0),
        ("page_size", 101),
        ("retention_days", 0),
        ("retention_days", 366),
        ("refresh_seconds", 29),
        ("refresh_seconds", 3601),
    ],
)
def test_notification_inbox_controls_reject_invalid_configuration(tmp_path, field, value):
    directory = _write_control(
        tmp_path, "notification_inbox", lambda data: data.update({field: value})
    )
    with pytest.raises(ValidationError):
        load_controlbox(directory)


def test_maintenance_runs_on_the_second_login_with_sane_thresholds(tmp_path: Path) -> None:
    assert controlbox.maintenance.model == "claude-opus-5-6"
    assert controlbox.maintenance.claude_config_dir == "~/.claude"
    assert "io.wat2do.ingestion.process" in controlbox.maintenance.keep_alive_agents
    path = _write_control(
        tmp_path,
        "maintenance",
        lambda payload: payload.update({"disk_free_gb_red": 30, "disk_free_gb_yellow": 20}),
    )
    with pytest.raises(ValidationError, match="disk_free_gb_red"):
        load_controlbox(path)
    path = _write_control(
        tmp_path / "posted",
        "maintenance",
        lambda payload: payload.update(
            {"posted_carousel_days": 2, "posted_carousel_red_hours": 48}
        ),
    )
    with pytest.raises(ValidationError, match="posted_carousel_red_hours"):
        load_controlbox(path)


def test_every_opus_and_sonnet_setting_names_the_newest_release() -> None:
    names = {
        name
        for path in _SOURCE.glob("*.json")
        for name in re.findall(r"claude-(?:opus|sonnet)-[0-9-]+", path.read_text(encoding="utf-8"))
    }
    assert names == {"claude-opus-5-6", "claude-sonnet-5-6"}
