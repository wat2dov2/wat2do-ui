//! The event chats in the database.
//!
//! Whoever changes a chat takes its next number first (`next_revision`), which
//! locks the chat until the change is committed: changes become visible in the
//! order of their numbers, and `after` a number nothing is missed.

use chrono::{DateTime, Utc};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::rooms::Muted;
use crate::api::auth::ROLE_ADMIN;
use crate::api::errors::ApiError;
use crate::controlbox::EVENT_CHATS;
use crate::db::read_with_retry;

/// The channel every change is told on, as "<event> <revision>", "<event> room"
/// or, by a trigger when rows are gone, "<event> reset".
pub const CHANNEL: &str = "event_chats";

/// When the last date of the event `$event` is over.
macro_rules! ends_at {
    ($event:literal) => {
        concat!(
            "COALESCE((SELECT max(COALESCE(d.dtend_utc, d.dtstart_utc)) \
                       FROM public.event_dates d WHERE d.event_id = ",
            $event,
            ".id), ",
            $event,
            ".added_at)"
        )
    };
}

/// When the event `$event` starts, if it is on one date.
macro_rules! starts_at {
    ($event:literal) => {
        concat!(
            "(SELECT min(d.dtstart_utc) FROM public.event_dates d WHERE d.event_id = ",
            $event,
            ".id HAVING count(*) = 1)"
        )
    };
}

/// An event and its chat, with what one account is there, if it is somebody's.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ChatRow {
    pub cancelled: bool,
    pub location: String,
    pub starts_at: Option<DateTime<Utc>>,
    pub ends_at: DateTime<Utc>,
    /// A club hosting the event has a team.
    pub host_here: bool,
    /// None before the first message.
    pub began_location: Option<String>,
    pub began_starts_at: Option<DateTime<Utc>>,
    pub revision: i64,
    pub slow_seconds: i32,
    pub hosts_only: bool,
    pub message_count: i64,
    /// The account is on the team of a club hosting the event.
    pub hosts: bool,
    pub person_id: Option<Uuid>,
    pub name: Option<String>,
    pub shows_photo: bool,
    pub avatar_url: Option<String>,
    pub full_name: Option<String>,
    pub joined_at: Option<DateTime<Utc>>,
    pub muted: bool,
    pub read_position: i64,
}

/// None when there is no such event, or it is not public.
pub async fn chat(
    db: &PgPool,
    event_id: i64,
    user_id: Option<Uuid>,
) -> Result<Option<ChatRow>, ApiError> {
    const SQL: &str = concat!(
        "SELECT e.cancelled, e.location::text AS location, ",
        starts_at!("e"),
        " AS starts_at, ",
        ends_at!("e"),
        " AS ends_at, \
             EXISTS (SELECT 1 FROM public.club_members t \
                     WHERE t.club_id = e.club_id OR t.club_id = ANY (e.cohost_club_ids)) AS host_here, \
             c.began_location, c.began_starts_at, \
             COALESCE(c.revision, 0) AS revision, \
             COALESCE(c.slow_seconds, 0) AS slow_seconds, \
             COALESCE(c.hosts_only, false) AS hosts_only, \
             (SELECT count(*) FROM public.event_chat_messages m \
              WHERE m.event_id = e.id AND m.state = 'shown') AS message_count, \
             EXISTS (SELECT 1 FROM public.club_members t WHERE t.user_id = u.id \
                     AND (t.club_id = e.club_id OR t.club_id = ANY (e.cohost_club_ids))) AS hosts, \
             p.id AS person_id, p.name, COALESCE(p.shows_photo, false) AS shows_photo, \
             u.avatar_url::text AS avatar_url, u.full_name::text AS full_name, \
             u.created_at AS joined_at, \
             w.muted_at IS NOT NULL AS muted, COALESCE(w.read_position, 0) AS read_position \
         FROM public.events e \
         LEFT JOIN public.event_chats c ON c.event_id = e.id \
         LEFT JOIN public.users u ON u.id = $2 \
         LEFT JOIN public.event_chat_people p ON p.user_id = u.id \
         LEFT JOIN public.event_chat_members w ON w.event_id = e.id AND w.user_id = u.id \
         WHERE e.id = $1"
    );
    Ok(read_with_retry(|| {
        sqlx::query_as(SQL)
            .bind(event_id)
            .bind(user_id)
            .fetch_optional(db)
    })
    .await?)
}

/// Who cannot write in a chat, as far as they have a name there.
pub async fn muted(db: &PgPool, event_id: i64) -> Result<Vec<Muted>, ApiError> {
    Ok(read_with_retry(|| {
        sqlx::query_as(
            "SELECT w.user_id, p.id AS person_id FROM public.event_chat_members w \
             JOIN public.event_chat_people p ON p.user_id = w.user_id \
             WHERE w.event_id = $1 AND w.muted_at IS NOT NULL ORDER BY w.muted_at",
        )
        .bind(event_id)
        .fetch_all(db)
    })
    .await?)
}

/// Somebody's name and the picture of their account, as far as they show it.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct PersonRow {
    pub person_id: Uuid,
    pub name: String,
    pub avatar_url: Option<String>,
}

/// Whom an account blocked, last first.
pub async fn blocked(db: &PgPool, user_id: Uuid) -> Result<Vec<PersonRow>, ApiError> {
    Ok(read_with_retry(|| {
        sqlx::query_as(
            "SELECT p.id AS person_id, p.name, \
                 CASE WHEN p.shows_photo THEN u.avatar_url::text END AS avatar_url \
             FROM public.event_chat_blocks b \
             JOIN public.event_chat_people p ON p.id = b.blocked_person_id \
             JOIN public.users u ON u.id = p.user_id \
             WHERE b.user_id = $1 ORDER BY b.created_at DESC",
        )
        .bind(user_id)
        .fetch_all(db)
    })
    .await?)
}

/// A message with everything any reader may see of it (`super::view`).
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct MessageRow {
    pub id: Uuid,
    pub position: i64,
    pub revision: i64,
    pub state: String,
    pub role: String,
    pub body: Option<String>,
    pub created_at: DateTime<Utc>,
    pub edited_at: Option<DateTime<Utc>>,
    pub author_id: Uuid,
    pub person_id: Uuid,
    pub name: String,
    /// Only if they show it.
    pub avatar_url: Option<String>,
    pub reply_id: Option<Uuid>,
    pub reply_position: Option<i64>,
    pub reply_person_id: Option<Uuid>,
    pub reply_name: Option<String>,
    /// The start of the message it answers, while that is shown.
    pub reply_body: Option<String>,
    /// Each reaction and, in the same place, whose it is.
    pub reactions: Vec<String>,
    pub reaction_users: Vec<Uuid>,
    pub reporters: Vec<Uuid>,
    /// Reports that wait for us.
    pub open_reports: i64,
}

/// Which messages of a chat to read.
#[derive(Debug, Clone, Copy)]
pub enum Which {
    /// The newest page.
    Newest,
    /// The page before this place.
    Before(i64),
    /// Changed since this revision, up to `maximum_missed_messages`.
    Since(i64),
    One(Uuid),
}

/// The messages in their places, first to last, and whether more match `which`.
pub async fn messages(
    db: &PgPool,
    event_id: i64,
    which: Which,
) -> Result<(Vec<MessageRow>, bool), ApiError> {
    let (condition, limit) = match which {
        Which::Newest => ("true", EVENT_CHATS.page_size),
        Which::Before(_) => ("m.position < $3", EVENT_CHATS.page_size),
        Which::Since(_) => ("m.revision > $3", EVENT_CHATS.maximum_missed_messages),
        Which::One(_) => ("m.id = $3", 1),
    };
    let sql = format!(
        "SELECT m.id, m.position, m.revision, m.state, m.role, m.body, m.created_at, m.edited_at, \
             p.user_id AS author_id, p.id AS person_id, p.name, \
             CASE WHEN p.shows_photo THEN u.avatar_url::text END AS avatar_url, \
             r.id AS reply_id, r.position AS reply_position, rp.id AS reply_person_id, \
             rp.name AS reply_name, \
             CASE WHEN r.state = 'shown' THEN left(r.body, 140) END AS reply_body, \
             ARRAY(SELECT x.emoji FROM public.event_chat_reactions x \
                   WHERE x.message_id = m.id ORDER BY x.created_at, x.user_id) AS reactions, \
             ARRAY(SELECT x.user_id FROM public.event_chat_reactions x \
                   WHERE x.message_id = m.id ORDER BY x.created_at, x.user_id) AS reaction_users, \
             ARRAY(SELECT x.reporter_id FROM public.event_chat_reports x \
                   WHERE x.message_id = m.id AND x.reporter_id IS NOT NULL) AS reporters, \
             (SELECT count(*) FROM public.event_chat_reports x \
              WHERE x.message_id = m.id AND x.resolved_at IS NULL) AS open_reports \
         FROM public.event_chat_messages m \
         JOIN public.event_chat_people p ON p.id = m.person_id \
         JOIN public.users u ON u.id = p.user_id \
         LEFT JOIN public.event_chat_messages r ON r.id = m.reply_to \
         LEFT JOIN public.event_chat_people rp ON rp.id = r.person_id \
         WHERE m.event_id = $1 AND {condition} ORDER BY m.position DESC LIMIT $2"
    );
    let mut rows: Vec<MessageRow> = read_with_retry(|| {
        let query = sqlx::query_as(&sql).bind(event_id).bind(limit + 1);
        match which {
            Which::Newest => query,
            Which::Before(number) | Which::Since(number) => query.bind(number),
            Which::One(id) => query.bind(id),
        }
        .fetch_all(db)
    })
    .await?;
    let more = rows.len() as i64 > limit;
    rows.truncate(limit as usize);
    rows.reverse();
    Ok((rows, more))
}

/// Who wrote a message and how it stands.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct OneMessage {
    pub event_id: i64,
    pub author_id: Uuid,
    pub state: String,
    pub body: Option<String>,
}

pub async fn message(
    db: impl sqlx::PgExecutor<'_>,
    id: Uuid,
) -> Result<Option<OneMessage>, ApiError> {
    Ok(sqlx::query_as(
        "SELECT m.event_id::int8 AS event_id, p.user_id AS author_id, m.state, m.body \
         FROM public.event_chat_messages m \
         JOIN public.event_chat_people p ON p.id = m.person_id WHERE m.id = $1",
    )
    .bind(id)
    .fetch_optional(db)
    .await?)
}

/// The chat's next number, for a change in this transaction. It holds the chat,
/// and begins it with the event as it is now if nobody has written yet.
pub async fn next_revision(connection: &mut PgConnection, event_id: i64) -> Result<i64, ApiError> {
    const SQL: &str = concat!(
        "INSERT INTO public.event_chats AS c (event_id, revision, began_starts_at, began_location) \
         SELECT e.id, 1, ",
        starts_at!("e"),
        ", e.location FROM public.events e WHERE e.id = $1 \
         ON CONFLICT (event_id) DO UPDATE SET revision = c.revision + 1 RETURNING c.revision"
    );
    sqlx::query_scalar(SQL)
        .bind(event_id)
        .fetch_optional(connection)
        .await?
        .ok_or_else(|| ApiError::not_found(crate::api::messages::EVENT_NOT_FOUND))
}

/// What the other servers' and this one's listeners are told once the
/// transaction is committed.
#[derive(Debug, Clone, Copy)]
pub enum Told {
    Revision(i64),
    Room,
}

pub async fn tell(
    connection: &mut PgConnection,
    event_id: i64,
    what: Told,
) -> Result<(), ApiError> {
    let payload = match what {
        Told::Revision(revision) => format!("{event_id} {revision}"),
        Told::Room => format!("{event_id} room"),
    };
    sqlx::query("SELECT pg_notify($1, $2)")
        .bind(CHANNEL)
        .bind(payload)
        .execute(connection)
        .await?;
    Ok(())
}

pub struct NewMessage<'a> {
    pub id: Uuid,
    pub event_id: i64,
    pub person_id: Uuid,
    pub role: &'a str,
    pub body: &'a str,
    pub reply_to: Option<Uuid>,
}

/// Whether the message was new; false when one has this id already.
pub async fn add_message(
    connection: &mut PgConnection,
    new: &NewMessage<'_>,
    revision: i64,
) -> Result<bool, ApiError> {
    let added = sqlx::query(
        "INSERT INTO public.event_chat_messages \
             (id, event_id, person_id, role, position, revision, body, reply_to, created_at) \
         VALUES ($1, $2, $3, $4, $5, $5, $6, \
             (SELECT id FROM public.event_chat_messages WHERE id = $7 AND event_id = $2), \
             clock_timestamp()) \
         ON CONFLICT (id) DO NOTHING",
    )
    .bind(new.id)
    .bind(new.event_id as i32)
    .bind(new.person_id)
    .bind(new.role)
    .bind(revision)
    .bind(new.body)
    .bind(new.reply_to)
    .execute(connection)
    .await?
    .rows_affected();
    Ok(added == 1)
}

/// The seconds since somebody last wrote in a chat.
pub async fn seconds_since_last(
    connection: &mut PgConnection,
    event_id: i64,
    person_id: Uuid,
) -> Result<Option<f64>, ApiError> {
    Ok(sqlx::query_scalar(
        "SELECT EXTRACT(EPOCH FROM clock_timestamp() - max(created_at))::float8 \
         FROM public.event_chat_messages WHERE event_id = $1 AND person_id = $2",
    )
    .bind(event_id)
    .bind(person_id)
    .fetch_one(connection)
    .await?)
}

/// Whether somebody's last `times` messages of the last hour, in any chat, all
/// say `body`.
pub async fn only_said(
    connection: &mut PgConnection,
    person_id: Uuid,
    body: &str,
    times: i64,
) -> Result<bool, ApiError> {
    let same: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM ( \
             SELECT body FROM public.event_chat_messages \
             WHERE person_id = $1 AND created_at > now() - interval '1 hour' \
             ORDER BY created_at DESC LIMIT $3) last \
         WHERE lower(last.body) = lower($2)",
    )
    .bind(person_id)
    .bind(body)
    .bind(times)
    .fetch_one(connection)
    .await?;
    Ok(same == times)
}

/// Gives a message other words, and its revision to it and to those that quote it.
pub async fn edit_message(
    connection: &mut PgConnection,
    id: Uuid,
    body: &str,
    revision: i64,
) -> Result<(), ApiError> {
    sqlx::query(
        "UPDATE public.event_chat_messages \
         SET body = CASE WHEN id = $1 THEN $2 ELSE body END, \
             edited_at = CASE WHEN id = $1 THEN clock_timestamp() ELSE edited_at END, \
             revision = $3 \
         WHERE (id = $1 AND state = 'shown') OR reply_to = $1",
    )
    .bind(id)
    .bind(body)
    .bind(revision)
    .execute(connection)
    .await?;
    Ok(())
}

/// Shows, holds, deletes or removes a message, and gives its revision to it and
/// to those that quote it. The words of a deleted or removed one are gone.
pub async fn set_state(
    connection: &mut PgConnection,
    id: Uuid,
    state: &str,
    revision: i64,
) -> Result<(), ApiError> {
    let gone = matches!(state, "deleted" | "removed");
    sqlx::query(
        "UPDATE public.event_chat_messages \
         SET state = CASE WHEN id = $1 THEN $2 ELSE state END, \
             body = CASE WHEN id = $1 AND $3 THEN NULL ELSE body END, \
             revision = $4 \
         WHERE id = $1 OR reply_to = $1",
    )
    .bind(id)
    .bind(state)
    .bind(gone)
    .bind(revision)
    .execute(&mut *connection)
    .await?;
    if gone {
        sqlx::query("DELETE FROM public.event_chat_reactions WHERE message_id = $1")
            .bind(id)
            .execute(connection)
            .await?;
    }
    Ok(())
}

/// Sets or takes back somebody's reaction to a message.
pub async fn react(
    connection: &mut PgConnection,
    id: Uuid,
    user_id: Uuid,
    emoji: Option<&str>,
    revision: i64,
) -> Result<(), ApiError> {
    match emoji {
        Some(emoji) => {
            sqlx::query(
                "INSERT INTO public.event_chat_reactions (message_id, user_id, emoji) \
                 VALUES ($1, $2, $3) \
                 ON CONFLICT (message_id, user_id) DO UPDATE SET emoji = EXCLUDED.emoji",
            )
            .bind(id)
            .bind(user_id)
            .bind(emoji)
            .execute(&mut *connection)
            .await?
        }
        None => {
            sqlx::query(
                "DELETE FROM public.event_chat_reactions WHERE message_id = $1 AND user_id = $2",
            )
            .bind(id)
            .bind(user_id)
            .execute(&mut *connection)
            .await?
        }
    };
    sqlx::query("UPDATE public.event_chat_messages SET revision = $2 WHERE id = $1")
        .bind(id)
        .bind(revision)
        .execute(connection)
        .await?;
    Ok(())
}

/// Keeps a report with the message's words as they are now. One account reports
/// a message once; our own word list (no reporter) once until it is settled.
pub async fn report(
    connection: &mut PgConnection,
    id: Uuid,
    reporter_id: Option<Uuid>,
    reason: &str,
) -> Result<(), ApiError> {
    sqlx::query(
        "INSERT INTO public.event_chat_reports \
             (message_id, event_id, author_id, reporter_id, reason, body) \
         SELECT m.id, m.event_id, p.user_id, $2, $3, m.body \
         FROM public.event_chat_messages m \
         JOIN public.event_chat_people p ON p.id = m.person_id \
         WHERE m.id = $1 AND m.body IS NOT NULL AND ($2 IS NOT NULL OR NOT EXISTS ( \
             SELECT 1 FROM public.event_chat_reports x WHERE x.message_id = m.id \
             AND x.reporter_id IS NULL AND x.resolved_at IS NULL)) \
         ON CONFLICT (message_id, reporter_id) DO NOTHING",
    )
    .bind(id)
    .bind(reporter_id)
    .bind(reason)
    .execute(connection)
    .await?;
    Ok(())
}

/// How many people's reports of a message wait for us.
pub async fn open_reports_by_people(
    connection: &mut PgConnection,
    id: Uuid,
) -> Result<i64, ApiError> {
    Ok(sqlx::query_scalar(
        "SELECT count(*) FROM public.event_chat_reports \
         WHERE message_id = $1 AND reporter_id IS NOT NULL AND resolved_at IS NULL",
    )
    .bind(id)
    .fetch_one(connection)
    .await?)
}

pub async fn settle_reports(connection: &mut PgConnection, id: Uuid) -> Result<(), ApiError> {
    sqlx::query(
        "UPDATE public.event_chat_reports SET resolved_at = now() \
         WHERE message_id = $1 AND resolved_at IS NULL",
    )
    .bind(id)
    .execute(connection)
    .await?;
    Ok(())
}

/// Remembers how far somebody has read, never further back and never past the end.
pub async fn read_up_to(
    db: &PgPool,
    event_id: i64,
    user_id: Uuid,
    position: i64,
) -> Result<(), ApiError> {
    sqlx::query(
        "INSERT INTO public.event_chat_members AS w (event_id, user_id, read_position) \
         SELECT event_id, $2, LEAST($3, revision) FROM public.event_chats WHERE event_id = $1 \
         ON CONFLICT (event_id, user_id) \
         DO UPDATE SET read_position = GREATEST(w.read_position, EXCLUDED.read_position)",
    )
    .bind(event_id)
    .bind(user_id)
    .bind(position)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn set_rules(
    connection: &mut PgConnection,
    event_id: i64,
    slow_seconds: i32,
    hosts_only: bool,
) -> Result<(), ApiError> {
    sqlx::query(
        "UPDATE public.event_chats SET slow_seconds = $2, hosts_only = $3 WHERE event_id = $1",
    )
    .bind(event_id)
    .bind(slow_seconds)
    .bind(hosts_only)
    .execute(connection)
    .await?;
    Ok(())
}

pub async fn set_muted(
    connection: &mut PgConnection,
    event_id: i64,
    user_id: Uuid,
    muted: bool,
) -> Result<(), ApiError> {
    sqlx::query(
        "INSERT INTO public.event_chat_members AS w (event_id, user_id, muted_at) \
         VALUES ($1, $2, CASE WHEN $3 THEN now() END) \
         ON CONFLICT (event_id, user_id) DO UPDATE \
         SET muted_at = CASE WHEN $3 THEN COALESCE(w.muted_at, now()) END",
    )
    .bind(event_id as i32)
    .bind(user_id)
    .bind(muted)
    .execute(connection)
    .await?;
    Ok(())
}

/// The account behind somebody in the chats.
pub async fn account_of(db: &PgPool, person_id: Uuid) -> Result<Option<Uuid>, ApiError> {
    Ok(read_with_retry(|| {
        sqlx::query_scalar("SELECT user_id FROM public.event_chat_people WHERE id = $1")
            .bind(person_id)
            .fetch_optional(db)
    })
    .await?)
}

/// Whether an account is on the team of a club hosting the event, or is ours.
pub async fn moderates(db: &PgPool, event_id: i64, user_id: Uuid) -> Result<bool, ApiError> {
    Ok(read_with_retry(|| {
        sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM public.users WHERE id = $2 AND role = $3) \
                 OR EXISTS (SELECT 1 FROM public.club_members t JOIN public.events e \
                     ON t.club_id = e.club_id OR t.club_id = ANY (e.cohost_club_ids) \
                     WHERE e.id = $1 AND t.user_id = $2)",
        )
        .bind(event_id)
        .bind(user_id)
        .bind(ROLE_ADMIN)
        .fetch_one(db)
    })
    .await?)
}

pub async fn save_person(
    db: &PgPool,
    user_id: Uuid,
    name: &str,
    shows_photo: bool,
) -> Result<PersonRow, ApiError> {
    Ok(sqlx::query_as(
        "INSERT INTO public.event_chat_people AS p (user_id, name, shows_photo) \
         VALUES ($1, $2, $3) \
         ON CONFLICT (user_id) DO UPDATE \
         SET name = EXCLUDED.name, shows_photo = EXCLUDED.shows_photo \
         RETURNING p.id AS person_id, p.name, CASE WHEN p.shows_photo THEN \
             (SELECT u.avatar_url::text FROM public.users u WHERE u.id = p.user_id) \
             END AS avatar_url",
    )
    .bind(user_id)
    .bind(name)
    .bind(shows_photo)
    .fetch_one(db)
    .await?)
}

pub async fn block(db: &PgPool, user_id: Uuid, person_id: Uuid) -> Result<(), ApiError> {
    sqlx::query(
        "INSERT INTO public.event_chat_blocks (user_id, blocked_person_id) VALUES ($1, $2) \
         ON CONFLICT DO NOTHING",
    )
    .bind(user_id)
    .bind(person_id)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn unblock(db: &PgPool, user_id: Uuid, person_id: Uuid) -> Result<(), ApiError> {
    sqlx::query(
        "DELETE FROM public.event_chat_blocks WHERE user_id = $1 AND blocked_person_id = $2",
    )
    .bind(user_id)
    .bind(person_id)
    .execute(db)
    .await?;
    Ok(())
}

/// Deletes the chats whose time is up, and the settled reports' copies of messages.
pub async fn clean_up(db: &PgPool) -> Result<(u64, u64), ApiError> {
    const CHATS: &str = concat!(
        "DELETE FROM public.event_chats c USING public.events e \
         WHERE e.id = c.event_id AND ",
        ends_at!("e"),
        " < now() - make_interval(days => $1)"
    );
    let chats = sqlx::query(CHATS)
        .bind((EVENT_CHATS.read_only_after_days + EVENT_CHATS.delete_after_days) as i32)
        .execute(db)
        .await?
        .rows_affected();
    let reports = sqlx::query(
        "DELETE FROM public.event_chat_reports WHERE resolved_at < now() - make_interval(days => $1)",
    )
    .bind(EVENT_CHATS.resolved_reports_kept_days as i32)
    .execute(db)
    .await?
    .rows_affected();
    Ok((chats, reports))
}
