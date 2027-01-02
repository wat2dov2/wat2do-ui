//! `/site-messages/`: what a visitor sends from the message bubble. It is kept
//! for a person to read before anything else happens to it, then answered by the
//! AI (`answer`) within the limits of `controlbox/site_messages.json`, which the
//! visitor follows step by step (`steps`) and can rate (`rating`). The text is
//! only ever stored and answered, never logged.

pub(in crate::api) mod address;
mod answer;
mod cards;
mod credit;
mod matching;
mod prompt;
mod proof;
pub(in crate::api) mod rating;
mod search;
mod steps;

use std::convert::Infallible;
use std::sync::LazyLock;

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::sse::{self, Sse};
use axum::response::{IntoResponse, Response};
use futures_util::{StreamExt, stream};
use serde::Serialize;
use sqlx::PgPool;
use tokio::sync::mpsc;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::api::AppState;
use crate::api::auth::{AuthUser, OptionalUser, find_user};
use crate::api::body::{Body, Extra, Str};
use crate::api::client_ip::ClientIp;
use crate::api::errors::ApiError;
use crate::api::events::model::{Event, EventResponse};
use crate::api::messages::{
    SITE_MESSAGE_PROOF_REFUSED, SITE_MESSAGE_SCHOOL_NOT_FOUND, USER_NOT_FOUND,
};
use crate::api::rate_limit::RateLimiter;
use crate::api::routes::contact::required_text;
use crate::api::routes::positions::PositionResponse;
use crate::constants::MAX_SCHOOL_LENGTH;
use crate::controlbox::SITE_MESSAGES;
use crate::schools::{self, School};

pub use answer::client as claude_client;
use answer::{Reason, Shown, Unanswered};
use cards::{Cards, Place};
use search::Page;
use steps::{Listener, SiteMessageEvent};

/// Per person: the account, or the client IP without one. Past it a message is
/// still kept, and only a person answers.
static LIMITER: LazyLock<RateLimiter> =
    LazyLock::new(|| RateLimiter::new(SITE_MESSAGES.rate_limit));

/// Per client IP, which a whole campus can share. Past it a message is refused.
static FLOOD_LIMITER: LazyLock<RateLimiter> =
    LazyLock::new(|| RateLimiter::new(SITE_MESSAGES.flood_limit));

/// A validated `SiteMessageCreate`.
#[derive(Debug, PartialEq)]
struct SiteMessage {
    conversation_id: Uuid,
    proof: String,
    body: String,
    page_path: String,
    school: String,
    featured_event_ids: Option<Vec<i64>>,
    new_event_ids: Option<Vec<i64>>,
}

/// A stored message, as the AI needs it.
struct SavedMessage {
    id: Uuid,
    conversation_id: Uuid,
    user_id: Option<Uuid>,
    body: String,
    /// The school its page shows, and the only one the AI can search.
    school: School,
    page: Page,
    /// Whether the team has an address for its sender.
    can_write_back: bool,
}

fn parse_site_message(mut fields: Body) -> Result<SiteMessage, ApiError> {
    let conversation_id = fields.required_uuid("conversation_id");
    let proof = fields.required_string("proof", &Str::new().max(proof::MAXIMUM_LENGTH));
    let body = required_text(&mut fields, "body", SITE_MESSAGES.maximum_body_length);
    let page_path = required_text(
        &mut fields,
        "page_path",
        SITE_MESSAGES.maximum_page_path_length,
    );
    let school = fields.required_string("school", &Str::new().min(1).max(MAX_SCHOOL_LENGTH));
    let mut row = |name| {
        fields
            .list(
                name,
                0,
                SITE_MESSAGES.maximum_row_events,
                |fields, loc, id| fields.int_item(loc, id),
            )
            .value()
    };
    let featured_event_ids = row("featured_event_ids");
    let new_event_ids = row("new_event_ids");
    fields.finish()?;
    match (conversation_id, proof, body, page_path, school) {
        (Some(conversation_id), Some(proof), Some(body), Some(page_path), Some(school)) => {
            Ok(SiteMessage {
                conversation_id,
                proof,
                body,
                page_path,
                school,
                featured_event_ids,
                new_event_ids,
            })
        }
        _ => Err(ApiError::Internal(anyhow::anyhow!(
            "validated body is incomplete"
        ))),
    }
}

#[allow(dead_code)]
#[derive(ToSchema)]
pub struct SiteMessageCreate {
    /// Names the conversation: the same for every message sent from one open page.
    conversation_id: Uuid,
    /// ALTCHA's payload: base64 of a solved `SiteMessageChallenge` with its solution, as JSON.
    #[schema(max_length = 2000)]
    proof: String,
    #[schema(min_length = 1, max_length = 1000)]
    body: String,
    /// The path of the page it was sent from, without its query.
    #[schema(min_length = 1, max_length = 300)]
    page_path: String,
    /// The school the page shows: the site's own, or the default one on wat2do.io itself.
    #[schema(min_length = 1, max_length = 255)]
    school: String,
    /// The events in the Featured row of the events page, in its order; none when it is not read yet.
    #[schema(max_items = 100)]
    featured_event_ids: Option<Vec<i64>>,
    /// The events in its New row, in its order.
    #[schema(max_items = 100)]
    new_event_ids: Option<Vec<i64>>,
}

#[derive(Serialize, ToSchema)]
pub struct SiteMessageResponse<'a> {
    /// The AI's answer; none when only a person will answer.
    #[schema(required)]
    reply: Option<String>,
    /// Names the message, for its answer to be rated; none when only a person will answer.
    #[schema(required)]
    message_id: Option<Uuid>,
    /// Why only a person will answer; none beside an answer.
    #[schema(required)]
    unanswered: Option<Unanswered>,
    /// The events the answer names, best first, as `GET /events/{event_id}` gives them.
    #[schema(max_items = 5)]
    events: Vec<EventResponse<'a>>,
    /// The roles the answer names, best first, as `GET /positions/{position_id}` gives them.
    #[schema(max_items = 5)]
    positions: Vec<PositionResponse>,
    cards: Cards,
    /// Whether the team has an address for this conversation: the account's, or one typed into it.
    can_write_back: bool,
}

#[allow(dead_code)]
#[derive(ToSchema)]
pub struct SiteMessageChallenge {
    parameters: SiteMessageChallengeParameters,
    signature: String,
}

#[allow(dead_code)]
#[derive(ToSchema)]
#[schema(rename_all = "camelCase")]
pub struct SiteMessageChallengeParameters {
    algorithm: String,
    cost: u32,
    expires_at: i64,
    key_length: u32,
    key_prefix: String,
    key_signature: String,
    nonce: String,
    salt: String,
}

#[utoipa::path(
    get,
    path = "/site-messages/challenge",
    tag = "site-messages",
    operation_id = "get_site_message_challenge_site_messages_challenge_get",
    summary = "Get Site Message Challenge",
    description = "A proof of work (ALTCHA) for the browser to solve before it sends one message.",
    responses((status = 200, description = "Successful Response", body = SiteMessageChallenge))
)]
pub async fn get_site_message_challenge(
    State(state): State<AppState>,
) -> Result<Json<altcha::Challenge>, ApiError> {
    Ok(Json(proof::challenge(state.settings)?))
}

#[utoipa::path(
    post,
    path = "/site-messages/",
    tag = "site-messages",
    operation_id = "submit_site_message_site_messages__post",
    summary = "Submit Site Message",
    description = "Keeps the message, then tells how it is answered as server-sent events, the answer last.",
    request_body = SiteMessageCreate,
    responses(
        (status = 201, description = "Successful Response", body = SiteMessageEvent, content_type = "text/event-stream"),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn submit_site_message(
    State(state): State<AppState>,
    OptionalUser(auth_user): OptionalUser,
    ClientIp(client_ip): ClientIp,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    let message = parse_site_message(Body::parse(&bytes, &headers, Extra::Forbid)?)?;
    let nonce = proof::solved_nonce(&message.proof, state.settings)?;
    FLOOD_LIMITER.check(&client_ip)?;
    let (person, limit) = match &auth_user {
        Some(user) => (&user.id, Reason::PersonLimit),
        None => (&client_ip, Reason::NetworkLimit),
    };
    let limited = match LIMITER.check(person) {
        Err(ApiError::RateLimited { retry_after, .. }) => {
            Some(Unanswered::for_now(limit, retry_after))
        }
        checked => checked.map(|()| None)?,
    };

    let user_id = account_id(&state.db, auth_user.as_ref()).await?;
    let school = schools::by_slug(&state.db, &message.school)
        .await?
        .ok_or_else(|| ApiError::validation(SITE_MESSAGE_SCHOOL_NOT_FOUND))?;
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO public.site_messages \
             (conversation_id, proof_nonce, school_id, page_path, body, email, user_id) \
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (proof_nonce) DO NOTHING RETURNING id",
    )
    .bind(message.conversation_id)
    .bind(nonce)
    .bind(school.id)
    .bind(&message.page_path)
    .bind(&message.body)
    .bind(address::find(&message.body))
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| ApiError::validation(SITE_MESSAGE_PROOF_REFUSED))?;

    let can_write_back =
        user_id.is_some() || gave_an_address(&state.db, message.conversation_id).await?;
    let saved = SavedMessage {
        id,
        conversation_id: message.conversation_id,
        user_id,
        body: message.body,
        school,
        page: Page::new(
            &message.page_path,
            message.featured_event_ids,
            message.new_event_ids,
        ),
        can_write_back,
    };
    let (sender, mut told) = mpsc::unbounded_channel();
    let answering = tell_the_answer(state, saved, limited, Listener(sender));
    // Both run while the visitor reads, and stop when they leave.
    let events = stream::select(
        stream::poll_fn(move |context| told.poll_recv(context)),
        stream::once(answering).filter_map(|()| std::future::ready(None)),
    )
    .map(|event| Ok::<_, Infallible>(sse::Event::default().data(event)));
    Ok((StatusCode::CREATED, Sse::new(events)).into_response())
}

/// Answers `message`, unless its sender is `limited`, and tells its steps and what came of it.
async fn tell_the_answer(
    state: AppState,
    message: SavedMessage,
    limited: Option<Unanswered>,
    listener: Listener,
) {
    let answered = match limited {
        Some(unanswered) => Err(unanswered),
        None => answer::answer(&state, &message, &listener).await,
    };
    let (shown, unanswered) = match answered {
        Ok(shown) => (shown, None),
        Err(unanswered) => {
            let school = &message.school.slug;
            let sign_in = || {
                unanswered
                    .ends_with_an_account()
                    .then(|| Cards::only(Place::SignIn, school))
            };
            let shown = Shown {
                cards: Cards::in_danger(&message.body, school)
                    .or_else(sign_in)
                    .unwrap_or_default(),
                ..Shown::default()
            };
            (shown, Some(unanswered))
        }
    };
    listener.tell(&SiteMessageEvent::Answer(Box::new(SiteMessageResponse {
        message_id: shown.reply.is_some().then_some(message.id),
        reply: shown.reply,
        unanswered,
        events: shown.events.iter().map(Event::public).collect(),
        positions: shown.positions,
        cards: shown.cards,
        can_write_back: message.can_write_back,
    })));
}

/// The account `auth_user` is signed in to, or none for a visitor without one.
async fn account_id(db: &PgPool, auth_user: Option<&AuthUser>) -> Result<Option<Uuid>, ApiError> {
    let Some(auth_user) = auth_user else {
        return Ok(None);
    };
    let user = find_user(db, &auth_user.id)
        .await?
        .ok_or_else(|| ApiError::not_found(USER_NOT_FOUND))?;
    Ok(Some(user.id))
}

/// Whether a visitor without an account typed an address into this conversation.
async fn gave_an_address(db: &PgPool, conversation_id: Uuid) -> sqlx::Result<bool> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM public.site_messages \
         WHERE conversation_id = $1 AND user_id IS NULL AND email IS NOT NULL)",
    )
    .bind(conversation_id)
    .fetch_one(db)
    .await
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    const CONVERSATION: &str = "0b9f6a52-5d0c-4a39-9d8e-0c3a4f1d2e6b";

    /// `fields` over a message that is valid with a body and a page.
    fn parse(fields: Value) -> Result<SiteMessage, ApiError> {
        let mut message = json!({
            "conversation_id": CONVERSATION, "proof": "cHJvb2Y=", "school": "uwaterloo",
        });
        for (name, value) in fields.as_object().unwrap() {
            message[name] = value.clone();
        }
        parse_site_message(Body::from_value(message, Extra::Forbid))
    }

    fn issues(fields: Value) -> Vec<String> {
        match parse(fields) {
            Err(ApiError::RequestValidation(issues)) => {
                issues.into_iter().map(|issue| issue.msg).collect()
            }
            other => panic!("expected a 422, got {other:?}"),
        }
    }

    #[test]
    fn a_message_is_trimmed_and_names_its_school() {
        let message = parse(json!({"body": "  A link\n", "page_path": "/events"})).unwrap();
        assert_eq!(
            message,
            SiteMessage {
                conversation_id: CONVERSATION.parse().unwrap(),
                proof: "cHJvb2Y=".into(),
                body: "A link".into(),
                page_path: "/events".into(),
                school: "uwaterloo".into(),
                featured_event_ids: None,
                new_event_ids: None,
            }
        );
        assert!(parse(json!({"body": "x".repeat(1000), "page_path": "/clubs/4"})).is_ok());
        let none = issues(json!({"body": "Hi", "page_path": "/", "school": null}));
        assert_eq!(none, ["Input should be a valid string"]);
        let empty = issues(json!({"body": "Hi", "page_path": "/", "school": ""}));
        assert_eq!(empty, ["String should have at least 1 character"]);
    }

    #[test]
    fn a_page_says_what_its_rows_show_or_that_it_does_not_know() {
        let rows = |fields: Value| {
            let mut message = json!({"body": "Hi", "page_path": "/events"});
            for (name, value) in fields.as_object().unwrap() {
                message[name] = value.clone();
            }
            parse(message).map(|message| (message.featured_event_ids, message.new_event_ids))
        };
        let told = rows(json!({"featured_event_ids": [7, 3], "new_event_ids": []}));
        assert_eq!(told.unwrap(), (Some(vec![7, 3]), Some(vec![])));
        let untold = rows(json!({"featured_event_ids": null}));
        assert_eq!(untold.unwrap(), (None, None));
        for refused in [json!(["x"]), json!("7"), json!(vec![1; 101])] {
            assert!(rows(json!({"new_event_ids": refused})).is_err());
        }
    }

    #[test]
    fn empty_long_and_unknown_input_is_refused() {
        let blank = issues(json!({"body": "  \n ", "page_path": "/events"}));
        assert_eq!(blank, ["Value error, value cannot be blank"]);
        let long = issues(json!({"body": "x".repeat(1001), "page_path": "/events"}));
        assert_eq!(long, ["String should have at most 1000 characters"]);
        for field in ["user_id", "email"] {
            let extra = issues(json!({"body": "Hi", "page_path": "/events", field: "someone"}));
            assert_eq!(extra, ["Extra inputs are not permitted"]);
        }
        let conversation = issues(json!({"body": "Hi", "page_path": "/", "conversation_id": "1"}));
        assert!(conversation[0].contains("valid UUID"), "{conversation:?}");
        let proof = issues(json!({"body": "Hi", "page_path": "/", "proof": "x".repeat(2001)}));
        assert_eq!(proof, ["String should have at most 2000 characters"]);
        assert_eq!(issues(json!({})).len(), 2);
    }
}

/// Against a real Postgres loaded with our schema (`test_database`).
#[cfg(test)]
mod database_tests {
    use std::time::Duration;

    use anthropic::Client;
    use http_body_util::BodyExt;
    use serde_json::{Value, json};
    use sqlx::PgPool;
    use tower::ServiceExt;
    use uuid::Uuid;

    use super::answer::tests::{MockClaude, answer_json, says, searches_json};
    use super::proof::tests::{SECRET, proof};
    use super::search::database_tests::TestSchool;
    use super::*;
    use crate::api::client_ip::Peer;
    use crate::api::routes::positions::positions_by_ids;
    use crate::api::test_database::{database, peer};
    use crate::settings::{Settings, test_settings};

    /// One sender, on a site with or without the Claude API.
    struct Sender {
        state: AppState,
        peer: String,
        user: Option<String>,
    }

    impl Sender {
        fn new(db: &PgPool, claude: Option<&Client>) -> Self {
            let settings: &'static Settings = Box::leak(Box::new(test_settings(&[SECRET])));
            let mut state = AppState::new(settings, db.clone(), None).unwrap();
            state.claude = claude.cloned();
            Self {
                state,
                peer: peer(),
                user: None,
            }
        }

        async fn submit(&self, message: &Value) -> Result<Value, ApiError> {
            let auth_user = self.user.clone().map(|id| AuthUser {
                id,
                email: None,
                aud: None,
                role: None,
            });
            let response = submit_site_message(
                State(self.state.clone()),
                OptionalUser(auth_user),
                ClientIp(self.peer.clone()),
                HeaderMap::new(),
                Bytes::from(message.to_string()),
            )
            .await?;
            assert_eq!(response.status(), StatusCode::CREATED);
            let body = response.into_body().collect().await.unwrap().to_bytes();
            let mut events = told(&body);
            let answer = events.pop().unwrap();
            assert_eq!(answer["type"], "answer");
            assert!(events.iter().all(|step| step["type"] != "answer"));
            Ok(answer)
        }

        /// Sends `fields` with a conversation and a proof of their own, unless given.
        async fn send(&self, fields: Value) -> Result<Value, ApiError> {
            self.submit(&message(self.state.settings, fields)).await
        }
    }

    /// `fields` over a message that is valid and has never been sent.
    fn message(settings: &Settings, fields: Value) -> Value {
        let mut message = json!({
            "conversation_id": Uuid::new_v4(), "proof": proof(settings),
            "body": "Hi", "page_path": "/events", "school": "uwaterloo",
        });
        for (name, value) in fields.as_object().unwrap() {
            message[name] = value.clone();
        }
        message
    }

    /// The events in `body`, or in a part of it that ends with a whole one.
    fn told(body: &[u8]) -> Vec<Value> {
        let text = std::str::from_utf8(body).unwrap();
        text.split_terminator("\n\n")
            .map(|event| serde_json::from_str(event.strip_prefix("data: ").unwrap()).unwrap())
            .collect()
    }

    /// The response when only a person will answer, for `reason`.
    fn left_to_a_person(reason: &str, can_write_back: bool) -> Value {
        json!({
            "type": "answer", "reply": null, "message_id": null,
            "unanswered": {"type": reason, "seconds": null}, "events": [], "positions": [],
            "cards": {
                "clubs": [], "lists": [], "places": [], "help": null, "noted": null, "questions": [],
            },
            "can_write_back": can_write_back,
        })
    }

    async fn new_user(db: &PgPool) -> Uuid {
        let user = Uuid::new_v4();
        sqlx::query("INSERT INTO public.users (id, email, auth_id, full_name) VALUES ($1, $2, $3, 'Tester')")
            .bind(user)
            .bind(format!("message-{}@example.com", user.simple()))
            .bind(user.to_string())
            .execute(db)
            .await
            .unwrap();
        user
    }

    /// The school, text, email and account kept with the message of `conversation`.
    async fn stored(
        db: &PgPool,
        conversation: Uuid,
    ) -> (Option<String>, String, Option<String>, Option<Uuid>) {
        sqlx::query_as(
            "SELECT s.slug, m.body, m.email, m.user_id FROM public.site_messages AS m \
             LEFT JOIN public.schools AS s ON s.id = m.school_id WHERE m.conversation_id = $1",
        )
        .bind(conversation)
        .fetch_one(db)
        .await
        .unwrap()
    }

    /// The id of the last message of `conversation`.
    async fn newest_id(db: &PgPool, conversation: Uuid) -> Uuid {
        sqlx::query_scalar(
            "SELECT id FROM public.site_messages WHERE conversation_id = $1 \
             ORDER BY created_at DESC LIMIT 1",
        )
        .bind(conversation)
        .fetch_one(db)
        .await
        .unwrap()
    }

    /// Each message of `conversation` with the answer kept beside it, oldest first.
    async fn answers(db: &PgPool, conversation: Uuid) -> Vec<(String, Option<Value>)> {
        sqlx::query_as(
            "SELECT body, ai_answer FROM public.site_messages WHERE conversation_id = $1 \
             ORDER BY created_at",
        )
        .bind(conversation)
        .fetch_all(db)
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn messages_are_stored_with_an_account_or_an_address_and_without_a_key() {
        let Some(db) = database() else { return };
        let mut sender = Sender::new(&db, None);

        let visitor = Uuid::new_v4();
        let text = "<b>Hi</b> '; DROP TABLE x; -- a@Example.com";
        let sent = json!({"conversation_id": visitor, "body": text, "school": "uwaterloo"});
        let left = left_to_a_person("month_limit", true);
        assert_eq!(sender.send(sent).await.unwrap(), left);
        assert_eq!(
            stored(&db, visitor).await,
            (
                Some("uwaterloo".into()),
                text.into(),
                Some("a@example.com".into()),
                None
            )
        );

        let user = new_user(&db).await;
        sender.user = Some(user.to_string());
        let account = Uuid::new_v4();
        let sent = json!({"conversation_id": account});
        assert_eq!(sender.send(sent).await.unwrap(), left);
        assert_eq!(
            stored(&db, account).await,
            (Some("uwaterloo".into()), "Hi".into(), None, Some(user))
        );

        let unknown = sender.send(json!({"school": "no-such-school"})).await;
        assert!(matches!(
            unknown,
            Err(ApiError::Validation { detail, .. }) if detail == SITE_MESSAGE_SCHOOL_NOT_FOUND
        ));
    }

    /// What the visitor sees while they wait comes while they wait: through every
    /// layer of the API, each event leaves before the work after it is done.
    #[tokio::test]
    async fn steps_are_told_as_they_happen_and_the_answer_last() {
        let Some(db) = database() else { return };
        let own = TestSchool::new(&db, "Quidditch").await;
        let claude = MockClaude::slow(
            vec![
                says(
                    &searches_json(&[json!({"words": "quidditch"})]).to_string(),
                    "end_turn",
                ),
                says(&answer_json("It is on tomorrow.").to_string(), "end_turn"),
            ],
            Duration::from_millis(400),
        )
        .await;
        let sender = Sender::new(&db, Some(&claude.client));
        let sent = message(sender.state.settings, json!({"school": own.school.slug}));
        let request = axum::http::Request::post("/site-messages/")
            .header("content-type", "application/json")
            .header("accept-encoding", "gzip, br")
            .extension(Peer(peer()))
            .body(axum::body::Body::from(sent.to_string()))
            .unwrap();
        let app = crate::api::app(crate::api::router(sender.state.clone()));
        let response = app.oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);
        assert_eq!(response.headers()["content-type"], "text/event-stream");
        assert!(!response.headers().contains_key("content-encoding"));

        let mut body = response.into_body();
        let mut events = Vec::new();
        while let Some(frame) = body.frame().await {
            let asked = claude.requests.lock().unwrap().len();
            for event in told(&frame.unwrap().into_data().unwrap()) {
                events.push((asked, event));
            }
        }
        let steps: Vec<(usize, &str)> = events
            .iter()
            .map(|(asked, event)| (*asked, event["type"].as_str().unwrap()))
            .collect();
        // Beside each event, how often Claude had been asked when it came.
        assert!(steps[0].0 <= 1 && steps[0].1 == "reading", "{steps:?}");
        assert_eq!(steps[1..3], [(1, "searching"), (1, "found")]);
        assert_eq!(steps[3..], [(2, "writing"), (2, "answer")]);
        assert_eq!(
            events[1].1,
            json!({
                "type": "searching", "listing": "events", "words": "quidditch",
                "from": null, "to": null,
            })
        );
        assert_eq!(
            events[2].1,
            json!({"type": "found", "listing": "events", "count": 1})
        );
        assert_eq!(events[4].1["reply"], "It is on tomorrow.");
    }

    /// What the page shows reaches the AI as the site's own lines, and what it
    /// names of them is shown without a search.
    #[tokio::test]
    async fn the_page_a_message_comes_from_is_known_to_the_ai() {
        let Some(db) = database() else { return };
        let own = TestSchool::new(&db, "Quidditch").await;
        let mut named = answer_json("It is on tomorrow.");
        named["event_ids"] = json!([own.event]);
        let claude = MockClaude::says(&[
            named,
            searches_json(&[json!({"show": "featured"})]),
            answer_json("One is."),
        ])
        .await;
        let sender = Sender::new(&db, Some(&claude.client));
        let sent = json!({
            "school": own.school.slug, "page_path": format!("/events/{}", own.event),
            "body": "When is this?",
        });
        let answer = sender.send(sent).await.unwrap();
        assert_eq!(answer["events"][0]["id"], own.event);
        let sent = json!({
            "school": own.school.slug, "featured_event_ids": [own.event], "new_event_ids": [],
            "body": "What is featured?",
        });
        sender.send(sent).await.unwrap();
        let requests = claude.requests.lock().unwrap();
        let asked = |request: usize| {
            let messages = requests[request].1["messages"].as_array().unwrap();
            messages.last().unwrap()["content"].to_string()
        };
        let here = format!("has this page open:\\n#{} ", own.event);
        assert!(asked(0).contains(&here), "{}", asked(0));
        assert!(!asked(1).contains("has this page open"));
        let row = format!(
            "1 found in the Featured row, in its order\\n#{} ",
            own.event
        );
        assert!(asked(2).contains(&row), "{}", asked(2));
    }

    /// The team can write back from the message that gives an address on, and
    /// the AI is told so but never what the address is.
    #[tokio::test]
    async fn an_address_typed_into_the_chat_counts_for_the_whole_conversation() {
        let Some(db) = database() else { return };
        let claude = MockClaude::says(&[answer_json("Thanks!")]).await;
        let mut sender = Sender::new(&db, Some(&claude.client));
        let conversation = Uuid::new_v4();
        for (body, can_write_back) in [
            ("My club is listed twice", false),
            ("maya@example", false),
            ("Oops, maya@example.com", true),
            ("When will you write?", true),
        ] {
            let sent = json!({"conversation_id": conversation, "body": body});
            let response = sender.send(sent).await.unwrap();
            assert_eq!(response["can_write_back"], can_write_back, "{body}");
        }
        let emails: Vec<Option<String>> = sqlx::query_scalar(
            "SELECT email FROM public.site_messages WHERE conversation_id = $1 ORDER BY created_at",
        )
        .bind(conversation)
        .fetch_all(&db)
        .await
        .unwrap();
        assert_eq!(emails, [None, None, Some("maya@example.com".into()), None]);

        sender.user = Some(new_user(&db).await.to_string());
        let response = sender.send(json!({})).await.unwrap();
        assert_eq!(response["can_write_back"], true, "an account has one");

        let requests = claude.requests.lock().unwrap();
        let told: Vec<bool> = requests
            .iter()
            .map(|(_, request)| {
                assert!(!request.to_string().contains("maya@example.com"));
                let system = request["system"][0]["text"].as_str().unwrap();
                system.contains("write back to this visitor: yes")
            })
            .collect();
        assert_eq!(told, [false, false, true, true, true]);
        assert_eq!(
            requests[3].1["messages"][4]["content"],
            "> Oops, [their email address]"
        );
    }

    /// What the visitor is shown are listings that the answer's own searches
    /// found at the page's school, whatever ids the AI gives.
    #[tokio::test]
    async fn an_answer_shows_the_listings_its_searches_found_and_no_others() {
        let Some(db) = database() else { return };
        let own = TestSchool::new(&db, "Quidditch").await;
        let other = TestSchool::new(&db, "Quidditch").await;
        let unsearched = own.event(&db, "Quidditch Day", "-9 days").await;
        let mut reply = answer_json("Quidditch Night is on, and the club needs a president.");
        reply["event_ids"] = json!([other.event, own.event, unsearched, own.event, own.role]);
        reply["position_ids"] = json!([other.role, own.role, own.event]);
        reply["club_ids"] = json!([other.club, own.club]);
        reply["places"] = json!(["map", "clubs"]);
        let mut about_the_club = answer_json("They meet in the SLC.");
        about_the_club["club_ids"] = json!([own.club]);
        let in_clubs = json!({"in": "clubs", "words": "quidditch"});
        let claude = MockClaude::says(&[
            searches_json(&[
                json!({}),
                json!({"in": "roles", "words": "quidditch"}),
                in_clubs.clone(),
            ]),
            reply,
            searches_json(std::slice::from_ref(&in_clubs)),
            about_the_club,
        ])
        .await;
        let sender = Sender::new(&db, Some(&claude.client));
        let conversation = Uuid::new_v4();
        let response = sender
            .send(json!({"conversation_id": conversation, "school": own.school.slug}))
            .await
            .unwrap();

        let event = crate::api::events::store::event_by_id(&db, own.event)
            .await
            .unwrap()
            .unwrap();
        let roles = positions_by_ids(&db, &[own.role]).await.unwrap();
        let role = &roles[&own.role];
        assert_eq!(role.club_name, "Quidditch Club");
        let club = crate::api::routes::clubs::get_club(&db, own.club.into())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            response,
            json!({
                "type": "answer",
                "reply": "Quidditch Night is on, and the club needs a president.",
                "message_id": newest_id(&db, conversation).await,
                "unanswered": null,
                "events": [event.public()],
                "positions": [role],
                "cards": {
                    // Its next event has a card of its own.
                    "clubs": [{"club": club, "next_event": null}],
                    "lists": [searches_json(&[in_clubs])["searches"][0]],
                    "places": ["map"],
                    "help": null,
                    "noted": null,
                    "questions": [],
                },
                "can_write_back": false,
            })
        );
        let found = &claude.newest_turns()[1];
        assert!(found.contains(&format!("#{} ", own.event)));
        assert!(found.contains(&format!("position {} ", own.role)));
        assert!(!found.contains(&format!("#{} ", other.event)));
        assert!(!found.contains(&format!("position {} ", other.role)));
        let kept = answers(&db, conversation).await.remove(0).1.unwrap();
        assert_eq!(kept["event_ids"], json!([own.event]));
        assert_eq!(kept["position_ids"], json!([own.role]));
        assert_eq!(kept["searches"][1]["words"], "quidditch");

        let response = sender
            .send(json!({"conversation_id": conversation, "school": own.school.slug}))
            .await
            .unwrap();
        let start = &json!(event.public())["occurrences"][0]["dtstart_utc"];
        assert_eq!(
            response["cards"]["clubs"],
            json!([{
                "club": club,
                "next_event": {"title": "Quidditch Night", "dtstart_utc": start},
            }])
        );
        assert_eq!(response["cards"]["lists"], json!([]), "there is one club");
    }

    #[tokio::test]
    async fn a_long_conversation_goes_on_with_its_newest_messages() {
        let Some(db) = database() else { return };
        let answer = answer_json("What time does it start?");
        let claude = MockClaude::says(std::slice::from_ref(&answer)).await;
        let mut sender = Sender::new(&db, Some(&claude.client));
        let conversation = Uuid::new_v4();
        let turns = SITE_MESSAGES.ai.maximum_turns;
        for turn in 0..turns + 2 {
            // One person is answered less often than this conversation is long.
            sender.peer = peer();
            let sent = json!({"conversation_id": conversation, "body": format!("Turn {turn}")});
            let response = sender.send(sent).await.unwrap();
            assert_eq!(response["reply"], "What time does it start?", "turn {turn}");
        }
        let kept = answers(&db, conversation).await;
        assert_eq!(kept.len(), turns + 2);
        assert_eq!(
            kept[turns + 1],
            (format!("Turn {}", turns + 1), Some(answer))
        );
        let requests = claude.requests.lock().unwrap();
        // The first one that forgets, and the one after it.
        for (request, oldest) in [(turns - 1, 0), (turns, 1), (turns + 1, 2)] {
            let read = requests[request].1["messages"].as_array().unwrap();
            assert_eq!(read.len(), turns * 2 - 1);
            assert_eq!(read[0]["content"], format!("> Turn {oldest}"));
            assert_eq!(read[1]["content"], "What time does it start?");
            assert_eq!(read[2]["content"], format!("> Turn {}", oldest + 1));
        }
    }

    #[tokio::test]
    async fn signing_in_keeps_the_conversation_and_nobody_else_reads_it() {
        let Some(db) = database() else { return };
        let claude = MockClaude::says(&[answer_json("Thanks!")]).await;
        let mut sender = Sender::new(&db, Some(&claude.client));
        let conversation = Uuid::new_v4();
        let account = Some(new_user(&db).await.to_string());
        let other_account = Some(new_user(&db).await.to_string());
        for (user, body, known) in [
            (None, "Signed out", vec![]),
            (account, "Signed in", vec!["> Signed out"]),
            (None, "Signed out again", vec!["> Signed out"]),
            (
                other_account,
                "Someone else",
                vec!["> Signed out", "> Signed out again"],
            ),
        ] {
            sender.user = user;
            let sent = json!({"conversation_id": conversation, "body": body});
            sender.send(sent).await.unwrap();
            let requests = claude.requests.lock().unwrap();
            let read = requests.last().unwrap().1["messages"].as_array().unwrap();
            let earlier: Vec<&str> = read[..read.len() - 1]
                .iter()
                .filter(|turn| turn["role"] == "user")
                .map(|turn| turn["content"].as_str().unwrap())
                .collect();
            assert_eq!(earlier, known, "{body}");
        }
    }

    #[tokio::test]
    async fn words_of_danger_nobody_answers_come_with_help() {
        let Some(db) = database() else { return };
        let sender = Sender::new(&db, None);
        for (body, places) in [
            ("i want to KILL myself", json!(["help_now"])),
            ("free pizza?", json!([])),
        ] {
            let response = sender.send(json!({"body": body})).await.unwrap();
            assert_eq!(response["cards"]["places"], places, "{body}");
            let office = &response["cards"]["help"]["office"]["name"];
            assert_eq!(office == "Counselling Services", places != json!([]));
        }
        // An answer has the help that the AI chose for it.
        let claude = MockClaude::says(&[answer_json("Please call 911 now.")]).await;
        let sender = Sender::new(&db, Some(&claude.client));
        let sent = json!({"body": "my roommate won't wake up"});
        let response = sender.send(sent).await.unwrap();
        assert_eq!(response["cards"]["places"], json!([]));
    }

    #[tokio::test]
    async fn a_message_is_kept_before_the_ai_is_asked_and_when_it_fails() {
        let Some(db) = database() else { return };
        let conversation = Uuid::new_v4();
        let slow = MockClaude::slow(
            vec![says("not an answer", "end_turn")],
            Duration::from_secs(1),
        )
        .await;
        let sender = Sender::new(&db, Some(&slow.client));
        let (response, kept) = tokio::join!(
            sender.send(json!({"conversation_id": conversation})),
            async {
                while slow.requests.lock().unwrap().is_empty() {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
                answers(&db, conversation).await
            }
        );
        assert_eq!(kept, [("Hi".into(), None)], "kept while the AI thinks");
        assert_eq!(response.unwrap(), left_to_a_person("failed", false));
        assert_eq!(answers(&db, conversation).await, [("Hi".into(), None)]);
    }

    #[tokio::test]
    async fn past_the_limit_a_message_is_kept_unanswered_and_a_flood_is_refused() {
        let Some(db) = database() else { return };
        let claude = MockClaude::says(&[answer_json("Thanks!")]).await;
        let mut sender = Sender::new(&db, Some(&claude.client));
        let limit = SITE_MESSAGES.rate_limit;
        let answered = limit.maximum_requests;
        let is_limited = |response: &Value, reason: &str| {
            let unanswered = &response["unanswered"];
            let seconds = unanswered["seconds"].as_u64().unwrap();
            unanswered["type"] == reason && (1..=limit.window_seconds).contains(&seconds)
        };
        for sent in 0..SITE_MESSAGES.flood_limit.maximum_requests {
            let conversation = Uuid::new_v4();
            let response = sender
                .send(json!({"conversation_id": conversation}))
                .await
                .unwrap();
            if sent < answered {
                assert!(response["reply"].is_string(), "{sent}");
                assert_eq!(response["unanswered"], Value::Null, "{sent}");
            } else {
                assert!(is_limited(&response, "network_limit"), "{response}");
                assert_eq!(response["cards"]["places"], json!(["sign_in"]));
            }
            assert_eq!(answers(&db, conversation).await.len(), 1);
        }
        assert_eq!(claude.requests.lock().unwrap().len(), answered);
        let refused = sender.send(json!({})).await.unwrap_err();
        assert!(matches!(refused, ApiError::RateLimited { .. }));

        // An account has its own count, wherever it writes from.
        sender.user = Some(new_user(&db).await.to_string());
        for sent in 0..=answered {
            sender.peer = peer();
            let response = sender.send(json!({})).await.unwrap();
            assert_eq!(response["reply"].is_string(), sent < answered, "{sent}");
            if sent == answered {
                assert!(is_limited(&response, "person_limit"), "{response}");
                assert_eq!(response["cards"]["places"], json!([]));
            }
        }
    }

    async fn rating_of(db: &PgPool, id: Uuid) -> Option<String> {
        sqlx::query_scalar("SELECT ai_answer_rating FROM public.site_messages WHERE id = $1")
            .bind(id)
            .fetch_one(db)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn a_visitor_rates_an_answer_changes_their_mind_and_takes_it_back() {
        let Some(db) = database() else { return };
        let claude = MockClaude::says(&[answer_json("Thanks!")]).await;
        let sender = Sender::new(&db, Some(&claude.client));
        let conversation = Uuid::new_v4();
        let answer = sender
            .send(json!({"conversation_id": conversation}))
            .await
            .unwrap();
        let id: Uuid = answer["message_id"].as_str().unwrap().parse().unwrap();
        assert_eq!(rating_of(&db, id).await, None);

        let app = crate::api::app(crate::api::router(sender.state.clone()));
        let rate = async |id: Uuid, body: Value| {
            let request = axum::http::Request::put(format!("/site-messages/{id}/rating"))
                .header("content-type", "application/json")
                .extension(Peer(sender.peer.clone()))
                .body(axum::body::Body::from(body.to_string()))
                .unwrap();
            app.clone().oneshot(request).await.unwrap().status()
        };
        for rating in [json!("good"), json!("bad"), json!("bad"), Value::Null] {
            let body = json!({"conversation_id": conversation, "rating": rating});
            assert_eq!(rate(id, body).await, StatusCode::NO_CONTENT);
            assert_eq!(rating_of(&db, id).await.as_deref(), rating.as_str());
        }
        for (id, conversation) in [(id, Uuid::new_v4()), (Uuid::new_v4(), conversation)] {
            let body = json!({"conversation_id": conversation, "rating": "bad"});
            assert_eq!(rate(id, body).await, StatusCode::NOT_FOUND);
        }
        assert_eq!(rating_of(&db, id).await, None);
        let great = json!({"conversation_id": conversation, "rating": "great"});
        assert_eq!(rate(id, great).await, StatusCode::UNPROCESSABLE_ENTITY);

        let mut statuses = Vec::new();
        for _ in 0..=SITE_MESSAGES.flood_limit.maximum_requests {
            statuses.push(rate(id, json!({"conversation_id": conversation, "rating": null})).await);
        }
        assert_eq!(statuses.last(), Some(&StatusCode::TOO_MANY_REQUESTS));
    }

    #[tokio::test]
    async fn only_the_visitor_it_answered_rates_an_answer() {
        let Some(db) = database() else { return };
        let claude = MockClaude::says(&[answer_json("Thanks!")]).await;
        let mut sender = Sender::new(&db, Some(&claude.client));
        let conversation = Uuid::new_v4();
        let sent = json!({"conversation_id": conversation});
        sender.send(sent.clone()).await.unwrap();
        let before_signing_in = newest_id(&db, conversation).await;
        let user = new_user(&db).await;
        sender.user = Some(user.to_string());
        sender.send(sent).await.unwrap();
        let as_an_account = newest_id(&db, conversation).await;

        let someone_else = Some(new_user(&db).await);
        for (id, visitor, theirs) in [
            (before_signing_in, None, true),
            (before_signing_in, Some(user), true),
            (as_an_account, Some(user), true),
            (as_an_account, None, false),
            (as_an_account, someone_else, false),
        ] {
            let kept = rating::keep(&db, id, conversation, visitor, Some("good")).await;
            assert_eq!(kept.unwrap(), theirs, "{visitor:?}");
        }

        // Only a person answers this one: there is nothing to rate.
        let unanswered = Sender::new(&db, None);
        let conversation = Uuid::new_v4();
        let sent = json!({"conversation_id": conversation});
        unanswered.send(sent).await.unwrap();
        let id = newest_id(&db, conversation).await;
        let kept = rating::keep(&db, id, conversation, None, Some("bad")).await;
        assert!(!kept.unwrap());
        assert_eq!(rating_of(&db, id).await, None);
    }

    #[tokio::test]
    async fn a_proof_sends_one_message() {
        let Some(db) = database() else { return };
        let sender = Sender::new(&db, None);
        let conversation = Uuid::new_v4();
        let message = message(
            sender.state.settings,
            json!({"conversation_id": conversation}),
        );
        assert_eq!(
            sender.submit(&message).await.unwrap(),
            left_to_a_person("month_limit", false)
        );
        for refused in [
            sender.submit(&message).await,
            sender
                .send(json!({"conversation_id": conversation, "proof": "bm8="}))
                .await,
        ] {
            assert!(matches!(
                refused,
                Err(ApiError::Validation { detail, .. }) if detail == SITE_MESSAGE_PROOF_REFUSED
            ));
        }
        assert_eq!(answers(&db, conversation).await.len(), 1);
    }
}
