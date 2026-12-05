//! `/clubs/{club_id}/remove`: an admin takes a club its school should never have
//! listed off the site for good (Tony, 2026-12-02, at Chewtle's request: @asmeuw, a
//! University of Washington club the follow crawl followed for uwaterloo).
//!
//! In one transaction the school's follow row for the club's account is rejected and
//! marked removed (`removed_at`): the `follow_candidate_unfollow_on_reject` trigger
//! turns that into an unfollow while the school may still follow it, and
//! `keep_opted_out_clubs_unfollowed` keeps it from ever being queued again, so no
//! crawl, club sync, directory agent or scorer follows it and the post sweep never
//! reads it. Then the club's events and the club itself are deleted. The ingestion
//! agent lists nothing from a post whose owner the school removed
//! (`ingestion::agent::removed_from_school`), so posts already queued come to nothing.
//!
//! Before the events go, each of their slides on a carousel the school posted in the
//! last `CAROUSEL_EDIT_DAYS` days is queued in `instagram_carousel_edits` (Chewtle,
//! 2026-12-05: "remove 1 item from a carousel and from the description"), with the
//! slide's image and its caption entry, for the emulator worker to take off the live
//! post in the Instagram app (`services/instagram_publishing/carousel_edits.py`).

use axum::extract::State;
use axum::response::Response;
use chrono::Utc;
use sqlx::PgPool;
use uuid::Uuid;

use super::{ALL_RESOURCES, club_id, deletable_club, revalidate};
use crate::api::AppState;
use crate::api::auth::AdminUser;
use crate::api::errors::ApiError;
use crate::api::routes::users::no_content;
use crate::api::tickets::ticketing::guard_delete;
use crate::api::validation::PathParams;
use crate::constants::FOLLOW_SOURCE_CLUB;

/// Why the follow row was rejected, as the admin's follow tabs show it.
pub const REMOVED_REASON: &str = "Removed by an admin: added by mistake";

/// How far back a posted carousel still gets a removed club's slides taken off.
pub const CAROUSEL_EDIT_DAYS: i32 = 60;

#[utoipa::path(
    post,
    path = "/clubs/{club_id}/remove",
    tag = "clubs",
    operation_id = "remove_club_clubs__club_id__remove_post",
    summary = "Remove Club Added By Mistake",
    description = "Admins only. Unfollows the club's Instagram account for its school and never follows it again, deletes the club's events and the club, and keeps its posts from being listed.",
    params(("club_id" = i64, Path)),
    responses(
        (status = 204, description = "Successful Response"),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn remove_club(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    path: PathParams,
) -> Result<Response, ApiError> {
    let id = club_id(&path)?;
    let existing = deletable_club(&state.db, id, &admin).await?;
    remove(&state.db, id, admin.id).await?;
    revalidate(&[existing.school], ALL_RESOURCES).await;
    Ok(no_content())
}

/// Stop following the club's account for good, then delete its events and the club.
async fn remove(db: &PgPool, id: i64, admin: Uuid) -> Result<(), ApiError> {
    let mut transaction = db.begin().await?;
    let club: Option<(Option<i32>, String)> = sqlx::query_as(
        "SELECT school_id, public.club_handle_key(ig) FROM public.clubs WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *transaction)
    .await?;
    // Deleted in between: nothing is left to remove.
    let Some((school_id, handle)) = club else {
        return Ok(());
    };
    if let Some(school_id) = school_id.filter(|_| !handle.is_empty()) {
        // A row waiting to be unfollowed keeps waiting; 'rejected' there would mean
        // the emulator had already unfollowed it.
        sqlx::query(
            "INSERT INTO public.instagram_follow_candidates AS c \
                 (school_id, handle, source, status, reason, decided_by, decided_at, removed_at) \
             VALUES ($1, $2, $3, 'rejected', $4, $5, now(), now()) \
             ON CONFLICT (school_id, handle) DO UPDATE SET \
                 status = CASE WHEN c.status = 'unfollow' THEN 'unfollow' ELSE 'rejected' END, \
                 reason = EXCLUDED.reason, decided_by = EXCLUDED.decided_by, \
                 decided_at = now(), removed_at = now(), updated_at = now()",
        )
        .bind(school_id)
        .bind(&handle)
        .bind(FOLLOW_SOURCE_CLUB)
        .bind(REMOVED_REASON)
        .bind(admin)
        .execute(&mut *transaction)
        .await?;
    }
    // Its events, and any at its school from its account that were never linked to it.
    let events: Vec<i32> = sqlx::query_scalar(
        "SELECT id FROM public.events WHERE club_id = $1 \
            OR ($3 <> '' AND club_id IS NULL AND school_id = $2 \
                AND public.club_handle_key(ig_handle) = $3) \
         ORDER BY id",
    )
    .bind(id)
    .bind(school_id)
    .bind(&handle)
    .fetch_all(&mut *transaction)
    .await?;
    queue_carousel_edits(&mut transaction, &events, &handle).await?;
    let now = Utc::now();
    for event in &events {
        guard_delete(&mut transaction, i64::from(*event), now).await?;
    }
    sqlx::query("DELETE FROM public.events WHERE id = ANY($1)")
        .bind(&events)
        .execute(&mut *transaction)
        .await?;
    sqlx::query("DELETE FROM public.clubs WHERE id = $1")
        .bind(id)
        .execute(&mut *transaction)
        .await?;
    transaction.commit().await?;
    Ok(())
}

/// Queue the events' slides on recently posted carousels to be taken off the live posts:
/// each slide's image and its caption entry (the line numbered as the slide's place among
/// the event slides), read now, while the events still name them.
async fn queue_carousel_edits(
    transaction: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    events: &[i32],
    handle: &str,
) -> Result<(), ApiError> {
    sqlx::query(
        "INSERT INTO public.instagram_carousel_edits \
             (batch_id, item_id, school_id, handle, event_id, event_title, slide_url, caption_entry) \
         SELECT slide.batch_id, slide.id, batch.school_id, \
                coalesce(nullif(public.club_handle_key(event.ig_handle), ''), $2), \
                event.id, event.title, slide.published_asset_url, entry.line \
         FROM public.instagram_publish_batches AS batch \
         JOIN LATERAL ( \
             SELECT i.id, i.batch_id, i.event_id, i.published_asset_url, \
                    row_number() OVER (ORDER BY i.position) AS number \
             FROM public.instagram_publish_items AS i WHERE i.batch_id = batch.id \
         ) AS slide ON slide.event_id = ANY($1) \
         JOIN public.events AS event ON event.id = slide.event_id \
         LEFT JOIN LATERAL ( \
             SELECT line FROM regexp_split_to_table(batch.caption, E'\\n') AS line \
             WHERE line LIKE slide.number || '. %' LIMIT 1 \
         ) AS entry ON true \
         WHERE batch.status = 'published' AND batch.batch_kind = 'events' \
           AND batch.permalink LIKE 'https://www.instagram.com/p/%' \
           AND batch.published_at >= now() - make_interval(days => $3) \
         ON CONFLICT (item_id) DO NOTHING",
    )
    .bind(events)
    .bind(handle)
    .bind(CAROUSEL_EDIT_DAYS)
    .execute(&mut **transaction)
    .await?;
    Ok(())
}
