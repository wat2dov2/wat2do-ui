//! A chat on every event (`controlbox/event_chats.json`), which only its preview
//! accounts can tell exists until it is opened (`access`).
//!
//! A message travels like this: its sender posts it with an id of their own
//! making, it gets the chat's next number while the chat is locked, Postgres
//! tells this server once it is committed, and `live` passes it to every page
//! that has the chat open. A page that missed something says the last number it
//! has, and a message sent twice is the same message.

pub mod access;
#[cfg(test)]
mod database_tests;
pub mod live;
pub mod model;
pub mod rooms;
pub mod rules;
mod store;
mod view;

use sqlx::PgConnection;
use uuid::Uuid;

use self::model::{
    EventChatMessage, EventChatMessagesResponse, EventChatPerson, EventChatResponse, EventChatRole,
    EventChatSentResponse,
};
use self::rooms::Change;
use self::rules::Refusal;
use self::store::{ChatRow, NewMessage, OneMessage, Told, Which};
use self::view::Eyes;
use super::AppState;
use super::auth::User;
use super::danger::sounds_like_danger;
use super::errors::ApiError;
use super::messages::{EVENT_NOT_FOUND, NOT_AUTHORIZED, RATE_LIMIT_EXCEEDED};
use crate::controlbox::EVENT_CHATS;

const MESSAGE_NOT_FOUND: &str = "Message not found";
const PERSON_NOT_FOUND: &str = "Person not found";
const ID_TAKEN: &str = "Another message has this id";

async fn chat(state: &AppState, event_id: i64, user: Option<&User>) -> Result<ChatRow, ApiError> {
    store::chat(&state.db, event_id, user.map(|user| user.id))
        .await?
        .ok_or_else(|| ApiError::not_found(EVENT_NOT_FOUND))
}

/// A chat as `user` sees it: the newest page, or only what changed since `after`.
async fn read_as(
    state: &AppState,
    event_id: i64,
    user: &User,
    after: Option<i64>,
) -> Result<(EventChatResponse, Eyes), ApiError> {
    // First, since its revision promises everything up to it.
    let row = chat(state, event_id, Some(user)).await?;
    let (muted, blocked) = (
        store::muted(&state.db, event_id).await?,
        store::blocked(&state.db, user.id).await?,
    );
    let eyes = Eyes::new(&state.storage, user, &row, &muted, &blocked);
    let missed = match after.filter(|after| *after <= row.revision) {
        Some(after) => Some(store::messages(&state.db, event_id, Which::Since(after)).await?)
            .filter(|(_, more)| !more),
        None => None,
    };
    let fresh = missed.is_none();
    let (rows, earlier) = match missed {
        Some(missed) => missed,
        None => store::messages(&state.db, event_id, Which::Newest).await?,
    };
    let chat = EventChatResponse {
        room: view::room(&row),
        viewer: Some(eyes.viewer.clone()),
        messages: rows
            .iter()
            .map(|row| eyes.message(&state.storage, row))
            .collect(),
        earlier,
        fresh,
    };
    Ok((chat, eyes))
}

pub async fn read(
    state: &AppState,
    event_id: i64,
    user: Option<&User>,
) -> Result<EventChatResponse, ApiError> {
    match user {
        Some(user) => Ok(read_as(state, event_id, user, None).await?.0),
        None => Ok(EventChatResponse {
            room: view::room(&chat(state, event_id, None).await?),
            viewer: None,
            messages: Vec::new(),
            earlier: false,
            fresh: true,
        }),
    }
}

/// The page of messages before the place `before`.
pub async fn read_before(
    state: &AppState,
    event_id: i64,
    user: &User,
    before: i64,
) -> Result<EventChatMessagesResponse, ApiError> {
    let (_, eyes) = reader(state, event_id, user).await?;
    let (rows, earlier) = store::messages(&state.db, event_id, Which::Before(before)).await?;
    Ok(EventChatMessagesResponse {
        messages: rows
            .iter()
            .map(|row| eyes.message(&state.storage, row))
            .collect(),
        earlier,
    })
}

/// The chat and `user` as they stand there, without who is muted.
async fn reader(state: &AppState, event_id: i64, user: &User) -> Result<(ChatRow, Eyes), ApiError> {
    let row = chat(state, event_id, Some(user)).await?;
    let blocked = store::blocked(&state.db, user.id).await?;
    let eyes = Eyes::new(&state.storage, user, &row, &[], &blocked);
    Ok((row, eyes))
}

/// One message as `user` sees it.
async fn shown(
    state: &AppState,
    event_id: i64,
    user: &User,
    id: Uuid,
) -> Result<EventChatMessage, ApiError> {
    let (_, eyes) = reader(state, event_id, user).await?;
    let (rows, _) = store::messages(&state.db, event_id, Which::One(id)).await?;
    rows.first()
        .map(|row| eyes.message(&state.storage, row))
        .ok_or_else(|| ApiError::not_found(MESSAGE_NOT_FOUND))
}

/// Whether somebody may change anything in the chat now, in the order they
/// should be told.
fn may_take_part(row: &ChatRow) -> Result<(), Refusal> {
    if view::room(row).over {
        Err(Refusal::Over)
    } else if row.muted {
        Err(Refusal::Muted)
    } else {
        Ok(())
    }
}

/// Whether somebody may write in the chat now, and as whom.
fn may_write(row: &ChatRow, role: EventChatRole) -> Result<(Uuid, &str), Refusal> {
    may_take_part(row)?;
    if row.hosts_only && !role.moderates() {
        return Err(Refusal::HostsOnly);
    }
    row.person_id
        .zip(row.name.as_deref())
        .ok_or(Refusal::NameNeeded)
}

fn may_say(row: &ChatRow, role: EventChatRole, body: &str) -> Result<(), Refusal> {
    if rules::has_refused_word(body) {
        return Err(Refusal::RefusedWord);
    }
    let new = row.joined_at.is_none_or(|joined| {
        joined > chrono::Utc::now() - chrono::Duration::days(EVENT_CHATS.links_after_account_days)
    });
    if new && !role.moderates() && rules::has_link(body) {
        return Err(Refusal::LinksTooEarly);
    }
    Ok(())
}

fn may_moderate(row: &ChatRow, user: &User) -> Result<EventChatRole, ApiError> {
    Some(view::role(row, user))
        .filter(|role| role.moderates())
        .ok_or_else(|| ApiError::authorization(NOT_AUTHORIZED))
}

/// The message `id` if it is in this chat.
async fn message_in(
    db: impl sqlx::PgExecutor<'_>,
    event_id: i64,
    id: Uuid,
) -> Result<OneMessage, ApiError> {
    store::message(db, id)
        .await?
        .filter(|message| message.event_id == event_id)
        .ok_or_else(|| ApiError::not_found(MESSAGE_NOT_FOUND))
}

/// Commits a change of messages, which every page with the chat open then hears of.
async fn commit(
    mut transaction: sqlx::Transaction<'_, sqlx::Postgres>,
    event_id: i64,
    what: Told,
) -> Result<(), ApiError> {
    store::tell(&mut transaction, event_id, what).await?;
    Ok(transaction.commit().await?)
}

pub struct Writing {
    pub id: Uuid,
    pub body: String,
    pub reply_to: Option<Uuid>,
}

/// Whether the message with this id is already `user`'s own in this chat.
async fn already_sent(
    db: impl sqlx::PgExecutor<'_>,
    event_id: i64,
    user: &User,
    id: Uuid,
) -> Result<bool, ApiError> {
    match store::message(db, id).await? {
        None => Ok(false),
        Some(message) if message.author_id == user.id && message.event_id == event_id => Ok(true),
        Some(_) => Err(ApiError::conflict(ID_TAKEN)),
    }
}

/// Sends a message, or finds it if it was sent before. `limit` counts only new ones.
pub async fn send(
    state: &AppState,
    event_id: i64,
    user: &User,
    writing: &Writing,
    limit: impl FnOnce() -> Result<(), ApiError>,
) -> Result<EventChatSentResponse, ApiError> {
    let danger = sounds_like_danger(&writing.body);
    if !already_sent(&state.db, event_id, user, writing.id).await? {
        limit()?;
        let row = chat(state, event_id, Some(user)).await?;
        let role = view::role(&row, user);
        let (person_id, _) = may_write(&row, role)?;
        may_say(&row, role, &writing.body)?;
        let new = NewMessage {
            id: writing.id,
            event_id,
            person_id,
            role: role.as_str(),
            body: &writing.body,
            reply_to: writing.reply_to,
        };
        add(state, event_id, user, &row, role, &new, danger).await?;
    }
    Ok(EventChatSentResponse {
        message: shown(state, event_id, user, writing.id).await?,
        offer_help: danger,
    })
}

async fn add(
    state: &AppState,
    event_id: i64,
    user: &User,
    row: &ChatRow,
    role: EventChatRole,
    new: &NewMessage<'_>,
    danger: bool,
) -> Result<(), ApiError> {
    let mut transaction = state.db.begin().await?;
    let revision = store::next_revision(&mut transaction, event_id).await?;
    if !role.moderates() {
        may_write_again(&mut transaction, row, new).await?;
    }
    if !store::add_message(&mut transaction, new, revision).await? {
        // The same message, sent twice at once: the other one is there by now, and
        // the chat's number is given back.
        transaction.rollback().await?;
        already_sent(&state.db, event_id, user, new.id).await?;
        return Ok(());
    }
    if danger {
        store::report(&mut transaction, new.id, None, "danger").await?;
    }
    commit(transaction, event_id, Told::Revision(revision)).await
}

/// Slow mode and the same words again and again, looked at while the chat is
/// held, so that two messages at once cannot both pass.
async fn may_write_again(
    connection: &mut PgConnection,
    row: &ChatRow,
    new: &NewMessage<'_>,
) -> Result<(), ApiError> {
    if row.slow_seconds > 0
        && let Some(since) =
            store::seconds_since_last(&mut *connection, new.event_id, new.person_id).await?
    {
        let wait = f64::from(row.slow_seconds) - since;
        // Unless it is this very message, which a second try finds.
        if wait > 0.0 && store::message(&mut *connection, new.id).await?.is_none() {
            return Err(ApiError::RateLimited {
                detail: RATE_LIMIT_EXCEEDED.to_owned(),
                retry_after: wait.ceil() as u64,
            });
        }
    }
    let times = EVENT_CHATS.same_text_limit - 1;
    if store::only_said(connection, new.person_id, new.body, times).await? {
        return Err(Refusal::SameTextAgain.into());
    }
    Ok(())
}

/// Gives `user`'s own message other words.
pub async fn edit(
    state: &AppState,
    event_id: i64,
    user: &User,
    id: Uuid,
    body: &str,
) -> Result<EventChatSentResponse, ApiError> {
    let row = chat(state, event_id, Some(user)).await?;
    let role = view::role(&row, user);
    may_write(&row, role)?;
    may_say(&row, role, body)?;
    let danger = sounds_like_danger(body);
    let mut transaction = state.db.begin().await?;
    let revision = store::next_revision(&mut transaction, event_id).await?;
    let message = message_in(&mut *transaction, event_id, id).await?;
    if message.author_id != user.id || message.state != "shown" {
        return Err(ApiError::not_found(MESSAGE_NOT_FOUND));
    }
    if message.body.as_deref() != Some(body) {
        store::edit_message(&mut transaction, id, body, revision).await?;
        if danger {
            store::report(&mut transaction, id, None, "danger").await?;
        }
        commit(transaction, event_id, Told::Revision(revision)).await?;
    } else {
        transaction.rollback().await?;
    }
    Ok(EventChatSentResponse {
        message: shown(state, event_id, user, id).await?,
        offer_help: danger,
    })
}

/// Takes a message away: `user`'s own, at any time, or anybody's for who runs
/// the chat. Only our own look at it settles its reports.
pub async fn take_away(
    state: &AppState,
    event_id: i64,
    user: &User,
    id: Uuid,
) -> Result<EventChatMessage, ApiError> {
    let row = chat(state, event_id, Some(user)).await?;
    let mut transaction = state.db.begin().await?;
    let revision = store::next_revision(&mut transaction, event_id).await?;
    let message = message_in(&mut *transaction, event_id, id).await?;
    let own = message.author_id == user.id;
    let role = if own {
        view::role(&row, user)
    } else {
        may_moderate(&row, user)?
    };
    if role == EventChatRole::Team {
        store::settle_reports(&mut transaction, id).await?;
    }
    if message.body.is_some() {
        let state = if own { "deleted" } else { "removed" };
        store::set_state(&mut transaction, id, state, revision).await?;
    }
    commit(transaction, event_id, Told::Revision(revision)).await?;
    shown(state, event_id, user, id).await
}

/// Our team looked at a message's reports and lets it stand.
pub async fn keep(
    state: &AppState,
    event_id: i64,
    user: &User,
    id: Uuid,
) -> Result<EventChatMessage, ApiError> {
    if !user.is_admin() {
        return Err(ApiError::authorization(NOT_AUTHORIZED));
    }
    let mut transaction = state.db.begin().await?;
    let revision = store::next_revision(&mut transaction, event_id).await?;
    let message = message_in(&mut *transaction, event_id, id).await?;
    store::settle_reports(&mut transaction, id).await?;
    if message.state == "held" {
        store::set_state(&mut transaction, id, "shown", revision).await?;
    }
    commit(transaction, event_id, Told::Revision(revision)).await?;
    shown(state, event_id, user, id).await
}

pub async fn react(
    state: &AppState,
    event_id: i64,
    user: &User,
    id: Uuid,
    emoji: Option<&str>,
) -> Result<EventChatMessage, ApiError> {
    may_take_part(&chat(state, event_id, Some(user)).await?)?;
    let mut transaction = state.db.begin().await?;
    let revision = store::next_revision(&mut transaction, event_id).await?;
    if message_in(&mut *transaction, event_id, id).await?.state != "shown" {
        return Err(ApiError::not_found(MESSAGE_NOT_FOUND));
    }
    store::react(&mut transaction, id, user.id, emoji, revision).await?;
    commit(transaction, event_id, Told::Revision(revision)).await?;
    shown(state, event_id, user, id).await
}

/// Somebody asks us to look at a message. They no longer see it, and once
/// enough people did, nobody does until we have looked.
pub async fn report(
    state: &AppState,
    event_id: i64,
    user: &User,
    id: Uuid,
    reason: &str,
) -> Result<EventChatMessage, ApiError> {
    chat(state, event_id, Some(user)).await?;
    let mut transaction = state.db.begin().await?;
    let revision = store::next_revision(&mut transaction, event_id).await?;
    let message = message_in(&mut *transaction, event_id, id).await?;
    if message.author_id == user.id || message.body.is_none() {
        return Err(ApiError::not_found(MESSAGE_NOT_FOUND));
    }
    store::report(&mut transaction, id, Some(user.id), reason).await?;
    let reports = store::open_reports_by_people(&mut transaction, id).await?;
    if message.state == "shown" && reports >= EVENT_CHATS.reports_that_hide {
        store::set_state(&mut transaction, id, "held", revision).await?;
    }
    commit(transaction, event_id, Told::Revision(revision)).await?;
    shown(state, event_id, user, id).await
}

/// Tells the others that `user` is typing, which nothing keeps.
pub async fn typing(state: &AppState, event_id: i64, user: &User) -> Result<(), ApiError> {
    let row = chat(state, event_id, Some(user)).await?;
    let (person_id, name) = may_write(&row, view::role(&row, user))?;
    state.chat_rooms.tell(
        event_id,
        Change::Typing {
            person_id,
            name: name.into(),
        },
    );
    Ok(())
}

pub async fn read_up_to(
    state: &AppState,
    event_id: i64,
    user: &User,
    position: i64,
) -> Result<(), ApiError> {
    store::read_up_to(&state.db, event_id, user.id, position).await
}

/// How the chat runs, which its hosts and we decide.
pub async fn set_rules(
    state: &AppState,
    event_id: i64,
    user: &User,
    slow_seconds: i32,
    hosts_only: bool,
) -> Result<(), ApiError> {
    may_moderate(&chat(state, event_id, Some(user)).await?, user)?;
    let mut transaction = state.db.begin().await?;
    store::next_revision(&mut transaction, event_id).await?;
    store::set_rules(&mut transaction, event_id, slow_seconds, hosts_only).await?;
    commit(transaction, event_id, Told::Room).await
}

/// Stops somebody from writing in this chat, or lets them again. Nobody does
/// that to a host or to us.
pub async fn mute(
    state: &AppState,
    event_id: i64,
    user: &User,
    person_id: Uuid,
    muted: bool,
) -> Result<(), ApiError> {
    may_moderate(&chat(state, event_id, Some(user)).await?, user)?;
    let account = store::account_of(&state.db, person_id)
        .await?
        .ok_or_else(|| ApiError::not_found(PERSON_NOT_FOUND))?;
    if store::moderates(&state.db, event_id, account).await? {
        return Err(ApiError::authorization(NOT_AUTHORIZED));
    }
    let mut transaction = state.db.begin().await?;
    store::next_revision(&mut transaction, event_id).await?;
    store::set_muted(&mut transaction, event_id, account, muted).await?;
    commit(transaction, event_id, Told::Room).await
}

/// The name and picture `user` has in every chat.
pub async fn save_person(
    state: &AppState,
    user: &User,
    name: &str,
    shows_photo: bool,
) -> Result<EventChatPerson, ApiError> {
    rules::check_name(name)?;
    let row = store::save_person(&state.db, user.id, name, shows_photo).await?;
    Ok(view::person(&state.storage, &row))
}

/// Hides everything `person_id` writes from `user`, in every chat, or no longer.
pub async fn block(
    state: &AppState,
    user: &User,
    person_id: Uuid,
    blocked: bool,
) -> Result<(), ApiError> {
    if !blocked {
        return store::unblock(&state.db, user.id, person_id).await;
    }
    store::account_of(&state.db, person_id)
        .await?
        .filter(|account| *account != user.id)
        .ok_or_else(|| ApiError::not_found(PERSON_NOT_FOUND))?;
    store::block(&state.db, user.id, person_id).await
}
