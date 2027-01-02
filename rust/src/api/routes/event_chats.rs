//! `/event-chats`: the chat on every event (`api::event_chats`).

use std::sync::LazyLock;

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::Response;
use uuid::Uuid;

use super::events::no_content;
use crate::api::AppState;
use crate::api::auth::User;
use crate::api::body::{Body, Extra, Str};
use crate::api::cache_control;
use crate::api::errors::ApiError;
use crate::api::event_chats::access::{Member, Reader};
use crate::api::event_chats::model::{
    EventChatEvent, EventChatMessage, EventChatMessageCreate, EventChatMessageUpdate,
    EventChatMessagesResponse, EventChatMuteUpdate, EventChatPerson, EventChatPersonUpdate,
    EventChatReactionUpdate, EventChatReadUpdate, EventChatReportCreate, EventChatResponse,
    EventChatRoomUpdate, EventChatSentResponse, REPORT_REASONS,
};
use crate::api::event_chats::{self, Writing, live, rules};
use crate::api::rate_limit::RateLimiter;
use crate::api::validation::{Limits, PathParams, QueryParams, Validator};
use crate::controlbox::EVENT_CHATS;

/// Per person: messages, everything else they change, and saying that they type.
static SENDING: LazyLock<RateLimiter> =
    LazyLock::new(|| RateLimiter::new(EVENT_CHATS.send_rate_limit));
static ACTING: LazyLock<RateLimiter> =
    LazyLock::new(|| RateLimiter::new(EVENT_CHATS.action_rate_limit));
static TYPING: LazyLock<RateLimiter> =
    LazyLock::new(|| RateLimiter::new(EVENT_CHATS.typing_rate_limit));

fn limit(limiter: &RateLimiter, user: &User) -> Result<(), ApiError> {
    limiter.check(&user.id.to_string())
}

fn event(path: &PathParams) -> Result<i64, ApiError> {
    let mut check = Validator::default();
    let event_id = check.path(path, "event_id").int(Limits::default());
    check.finish()?;
    Ok(event_id)
}

/// The event and what else the path names, a message or a person.
fn event_and(path: &PathParams, name: &str) -> Result<(i64, Uuid), ApiError> {
    let mut check = Validator::default();
    let event_id = check.path(path, "event_id").int(Limits::default());
    let id = check.path(path, name).uuid();
    check.finish()?;
    Ok((event_id, id))
}

/// The body's fields, read by `fields`.
fn read<T>(
    bytes: &Bytes,
    headers: &HeaderMap,
    fields: impl FnOnce(&mut Body) -> Option<T>,
) -> Result<T, ApiError> {
    let mut body = Body::parse(bytes, headers, Extra::Forbid)?;
    let read = fields(&mut body);
    body.finish()?;
    Ok(read.expect("a field left out is an issue"))
}

/// What a message says: trimmed, and without the one character Postgres cannot keep.
fn words(body: &mut Body) -> Option<String> {
    let rules = Str::new()
        .strip()
        .min(1)
        .max(EVENT_CHATS.maximum_body_length);
    let words = body.required_string("body", &rules)?;
    if words.contains('\0') {
        body.field_error("body", words.into(), "a message cannot hold a NUL");
        return None;
    }
    Some(words)
}

#[utoipa::path(
    get,
    path = "/event-chats/{event_id}",
    tag = "event-chats",
    operation_id = "get_event_chat_event_chats__event_id__get",
    summary = "Get Event Chat",
    description = "An event's chat with its newest messages. Somebody who is not signed in gets no message.",
    params(("event_id" = i64, Path)),
    responses(
        (status = 200, description = "Successful Response", body = EventChatResponse),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn get_event_chat(
    State(state): State<AppState>,
    Reader(user): Reader,
    path: PathParams,
) -> Result<Response, ApiError> {
    let chat = event_chats::read(&state, event(&path)?, user.as_ref()).await?;
    Ok(cache_control::never(Json(chat)))
}

#[utoipa::path(
    get,
    path = "/event-chats/{event_id}/stream",
    tag = "event-chats",
    operation_id = "listen_to_event_chat_event_chats__event_id__stream_get",
    summary = "Listen To Event Chat",
    description = "The chat as it stands, then everything that happens in it, as server-sent events. \
                   With `after`, a revision, only what changed since, unless that is too much.",
    params(("event_id" = i64, Path), ("after" = Option<i64>, Query, minimum = 0)),
    responses(
        (status = 200, description = "Successful Response", body = EventChatEvent, content_type = "text/event-stream"),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn listen_to_event_chat(
    State(state): State<AppState>,
    Member(user): Member,
    path: PathParams,
    query: QueryParams,
) -> Result<Response, ApiError> {
    let mut check = Validator::default();
    let event_id = check.path(&path, "event_id").int(Limits::default());
    let after = check
        .query(&query, "after")
        .optional_int(Limits::default().ge(0));
    check.finish()?;
    live::listen(state, event_id, user, after).await
}

#[utoipa::path(
    get,
    path = "/event-chats/{event_id}/messages",
    tag = "event-chats",
    operation_id = "list_event_chat_messages_event_chats__event_id__messages_get",
    summary = "List Event Chat Messages",
    description = "The messages before one place in the chat.",
    params(("event_id" = i64, Path), ("before" = i64, Query, minimum = 1)),
    responses(
        (status = 200, description = "Successful Response", body = EventChatMessagesResponse),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn list_event_chat_messages(
    State(state): State<AppState>,
    Member(user): Member,
    path: PathParams,
    query: QueryParams,
) -> Result<Response, ApiError> {
    let mut check = Validator::default();
    let event_id = check.path(&path, "event_id").int(Limits::default());
    let before = check.query(&query, "before").int(Limits::default().ge(1));
    check.finish()?;
    let page = event_chats::read_before(&state, event_id, &user, before).await?;
    Ok(cache_control::never(Json(page)))
}

#[utoipa::path(
    post,
    path = "/event-chats/{event_id}/messages",
    tag = "event-chats",
    operation_id = "send_event_chat_message_event_chats__event_id__messages_post",
    summary = "Send Event Chat Message",
    description = "Sends a message. Sending one with the same id again changes nothing and returns it.",
    params(("event_id" = i64, Path)),
    request_body = EventChatMessageCreate,
    responses(
        (status = 201, description = "Successful Response", body = EventChatSentResponse),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn send_event_chat_message(
    State(state): State<AppState>,
    Member(user): Member,
    path: PathParams,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<(StatusCode, Json<EventChatSentResponse>), ApiError> {
    let event_id = event(&path)?;
    let writing = read(&bytes, &headers, |body| {
        let id = body.required_uuid("id");
        let words = words(body);
        let reply_to = body.uuid("reply_to").value();
        Some(Writing {
            id: id?,
            body: words?,
            reply_to,
        })
    })?;
    let limited = || limit(&SENDING, &user);
    let sent = event_chats::send(&state, event_id, &user, &writing, limited).await?;
    Ok((StatusCode::CREATED, Json(sent)))
}

#[utoipa::path(
    patch,
    path = "/event-chats/{event_id}/messages/{message_id}",
    tag = "event-chats",
    operation_id = "edit_event_chat_message_event_chats__event_id__messages__message_id__patch",
    summary = "Edit Event Chat Message",
    description = "Gives one's own message other words.",
    params(("event_id" = i64, Path), ("message_id" = Uuid, Path)),
    request_body = EventChatMessageUpdate,
    responses(
        (status = 200, description = "Successful Response", body = EventChatSentResponse),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn edit_event_chat_message(
    State(state): State<AppState>,
    Member(user): Member,
    path: PathParams,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Json<EventChatSentResponse>, ApiError> {
    let (event_id, id) = event_and(&path, "message_id")?;
    let body = read(&bytes, &headers, words)?;
    limit(&ACTING, &user)?;
    Ok(Json(
        event_chats::edit(&state, event_id, &user, id, &body).await?,
    ))
}

#[utoipa::path(
    delete,
    path = "/event-chats/{event_id}/messages/{message_id}",
    tag = "event-chats",
    operation_id = "delete_event_chat_message_event_chats__event_id__messages__message_id__delete",
    summary = "Delete Event Chat Message",
    description = "Deletes one's own message, or removes anybody's as a host of the event.",
    params(("event_id" = i64, Path), ("message_id" = Uuid, Path)),
    responses(
        (status = 200, description = "Successful Response", body = EventChatMessage),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn delete_event_chat_message(
    State(state): State<AppState>,
    Member(user): Member,
    path: PathParams,
) -> Result<Json<EventChatMessage>, ApiError> {
    let (event_id, id) = event_and(&path, "message_id")?;
    limit(&ACTING, &user)?;
    Ok(Json(
        event_chats::take_away(&state, event_id, &user, id).await?,
    ))
}

#[utoipa::path(
    post,
    path = "/event-chats/{event_id}/messages/{message_id}/keep",
    tag = "event-chats",
    operation_id = "keep_event_chat_message_event_chats__event_id__messages__message_id__keep_post",
    summary = "Keep Event Chat Message",
    description = "Wat2Do's own team settles a message's reports and shows it again.",
    params(("event_id" = i64, Path), ("message_id" = Uuid, Path)),
    responses(
        (status = 200, description = "Successful Response", body = EventChatMessage),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn keep_event_chat_message(
    State(state): State<AppState>,
    Member(user): Member,
    path: PathParams,
) -> Result<Json<EventChatMessage>, ApiError> {
    let (event_id, id) = event_and(&path, "message_id")?;
    limit(&ACTING, &user)?;
    Ok(Json(event_chats::keep(&state, event_id, &user, id).await?))
}

#[utoipa::path(
    put,
    path = "/event-chats/{event_id}/messages/{message_id}/reaction",
    tag = "event-chats",
    operation_id = "react_to_event_chat_message_event_chats__event_id__messages__message_id__reaction_put",
    summary = "React To Event Chat Message",
    description = "Sets, changes or takes back one's reaction to a message.",
    params(("event_id" = i64, Path), ("message_id" = Uuid, Path)),
    request_body = EventChatReactionUpdate,
    responses(
        (status = 200, description = "Successful Response", body = EventChatMessage),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn react_to_event_chat_message(
    State(state): State<AppState>,
    Member(user): Member,
    path: PathParams,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Json<EventChatMessage>, ApiError> {
    static CHOICES: LazyLock<Vec<&'static str>> =
        LazyLock::new(|| EVENT_CHATS.reactions.iter().map(String::as_str).collect());
    let (event_id, id) = event_and(&path, "message_id")?;
    let emoji = read(&bytes, &headers, |body| {
        let given = body.has_field("emoji");
        if !given {
            body.missing("emoji");
        }
        Some(body.string("emoji", &Str::new().one_of(&CHOICES)).value())
    })?;
    limit(&ACTING, &user)?;
    Ok(Json(
        event_chats::react(&state, event_id, &user, id, emoji.as_deref()).await?,
    ))
}

#[utoipa::path(
    post,
    path = "/event-chats/{event_id}/messages/{message_id}/report",
    tag = "event-chats",
    operation_id = "report_event_chat_message_event_chats__event_id__messages__message_id__report_post",
    summary = "Report Event Chat Message",
    description = "Asks Wat2Do to look at a message, which the sender of the report no longer sees.",
    params(("event_id" = i64, Path), ("message_id" = Uuid, Path)),
    request_body = EventChatReportCreate,
    responses(
        (status = 200, description = "Successful Response", body = EventChatMessage),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn report_event_chat_message(
    State(state): State<AppState>,
    Member(user): Member,
    path: PathParams,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Json<EventChatMessage>, ApiError> {
    let (event_id, id) = event_and(&path, "message_id")?;
    let reason = read(&bytes, &headers, |body| {
        body.required_string("reason", &Str::new().one_of(REPORT_REASONS))
    })?;
    limit(&ACTING, &user)?;
    Ok(Json(
        event_chats::report(&state, event_id, &user, id, &reason).await?,
    ))
}

#[utoipa::path(
    post,
    path = "/event-chats/{event_id}/typing",
    tag = "event-chats",
    operation_id = "type_in_event_chat_event_chats__event_id__typing_post",
    summary = "Type In Event Chat",
    description = "Tells the others who have the chat open that one is typing.",
    params(("event_id" = i64, Path)),
    responses(
        (status = 204, description = "Successful Response"),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn type_in_event_chat(
    State(state): State<AppState>,
    Member(user): Member,
    path: PathParams,
) -> Result<Response, ApiError> {
    let event_id = event(&path)?;
    limit(&TYPING, &user)?;
    event_chats::typing(&state, event_id, &user).await?;
    Ok(no_content())
}

#[utoipa::path(
    put,
    path = "/event-chats/{event_id}/read",
    tag = "event-chats",
    operation_id = "read_event_chat_event_chats__event_id__read_put",
    summary = "Read Event Chat",
    description = "Remembers how far one has read, on all of one's devices. It is told to nobody.",
    params(("event_id" = i64, Path)),
    request_body = EventChatReadUpdate,
    responses(
        (status = 204, description = "Successful Response"),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn read_event_chat(
    State(state): State<AppState>,
    Member(user): Member,
    path: PathParams,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    let event_id = event(&path)?;
    let position = read(&bytes, &headers, |body| {
        body.required_int("position", Limits::default().ge(0))
    })?;
    limit(&ACTING, &user)?;
    event_chats::read_up_to(&state, event_id, &user, position).await?;
    Ok(no_content())
}

#[utoipa::path(
    patch,
    path = "/event-chats/{event_id}",
    tag = "event-chats",
    operation_id = "update_event_chat_event_chats__event_id__patch",
    summary = "Update Event Chat",
    description = "A host sets slow mode, and whether only hosts can write.",
    params(("event_id" = i64, Path)),
    request_body = EventChatRoomUpdate,
    responses(
        (status = 204, description = "Successful Response"),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn update_event_chat(
    State(state): State<AppState>,
    Member(user): Member,
    path: PathParams,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    let event_id = event(&path)?;
    let (slow_seconds, hosts_only) = read(&bytes, &headers, |body| {
        let asked = body.required_int("slow_seconds", Limits::default());
        let slow_seconds = asked.and_then(|asked| {
            let allowed = EVENT_CHATS
                .slow_mode_seconds
                .iter()
                .find(|seconds| i64::from(**seconds) == asked);
            if allowed.is_none() {
                body.field_error("slow_seconds", asked.into(), "not one of the choices");
            }
            allowed.copied()
        });
        let hosts_only = body.required_bool("hosts_only");
        slow_seconds.zip(hosts_only)
    })?;
    limit(&ACTING, &user)?;
    event_chats::set_rules(&state, event_id, &user, slow_seconds, hosts_only).await?;
    Ok(no_content())
}

#[utoipa::path(
    put,
    path = "/event-chats/{event_id}/people/{person_id}/mute",
    tag = "event-chats",
    operation_id = "mute_in_event_chat_event_chats__event_id__people__person_id__mute_put",
    summary = "Mute In Event Chat",
    description = "A host stops somebody from writing in the event's chat, or lets them again.",
    params(("event_id" = i64, Path), ("person_id" = Uuid, Path)),
    request_body = EventChatMuteUpdate,
    responses(
        (status = 204, description = "Successful Response"),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn mute_in_event_chat(
    State(state): State<AppState>,
    Member(user): Member,
    path: PathParams,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    let (event_id, person_id) = event_and(&path, "person_id")?;
    let muted = read(&bytes, &headers, |body| body.required_bool("muted"))?;
    limit(&ACTING, &user)?;
    event_chats::mute(&state, event_id, &user, person_id, muted).await?;
    Ok(no_content())
}

#[utoipa::path(
    put,
    path = "/event-chat-profile",
    tag = "event-chats",
    operation_id = "update_event_chat_profile_event_chat_profile_put",
    summary = "Update Event Chat Profile",
    description = "Sets the name, and whether the photo shows, that others see in every chat.",
    request_body = EventChatPersonUpdate,
    responses(
        (status = 200, description = "Successful Response", body = EventChatPerson),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn update_event_chat_profile(
    State(state): State<AppState>,
    Member(user): Member,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Json<EventChatPerson>, ApiError> {
    let (name, shows_photo) = read(&bytes, &headers, |body| {
        let limits = Str::new()
            .strip()
            .min(EVENT_CHATS.minimum_name_length)
            .max(EVENT_CHATS.maximum_name_length);
        let name = body.required_string("name", &limits);
        let shows_photo = body.required_bool("shows_photo");
        name.zip(shows_photo)
    })?;
    limit(&ACTING, &user)?;
    let name = rules::clean_name(&name);
    Ok(Json(
        event_chats::save_person(&state, &user, &name, shows_photo).await?,
    ))
}

fn person_only(path: &PathParams) -> Result<Uuid, ApiError> {
    let mut check = Validator::default();
    let person_id = check.path(path, "person_id").uuid();
    check.finish()?;
    Ok(person_id)
}

#[utoipa::path(
    put,
    path = "/event-chat-blocks/{person_id}",
    tag = "event-chats",
    operation_id = "block_in_event_chats_event_chat_blocks__person_id__put",
    summary = "Block In Event Chats",
    description = "Hides what somebody writes from oneself, in every chat. They are not told.",
    params(("person_id" = Uuid, Path)),
    responses(
        (status = 204, description = "Successful Response"),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn block_in_event_chats(
    State(state): State<AppState>,
    Member(user): Member,
    path: PathParams,
) -> Result<Response, ApiError> {
    let person_id = person_only(&path)?;
    limit(&ACTING, &user)?;
    event_chats::block(&state, &user, person_id, true).await?;
    Ok(no_content())
}

#[utoipa::path(
    delete,
    path = "/event-chat-blocks/{person_id}",
    tag = "event-chats",
    operation_id = "unblock_in_event_chats_event_chat_blocks__person_id__delete",
    summary = "Unblock In Event Chats",
    description = "Shows what somebody writes again.",
    params(("person_id" = Uuid, Path)),
    responses(
        (status = 204, description = "Successful Response"),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn unblock_in_event_chats(
    State(state): State<AppState>,
    Member(user): Member,
    path: PathParams,
) -> Result<Response, ApiError> {
    let person_id = person_only(&path)?;
    limit(&ACTING, &user)?;
    event_chats::block(&state, &user, person_id, false).await?;
    Ok(no_content())
}
