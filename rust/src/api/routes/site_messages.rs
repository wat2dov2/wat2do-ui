//! `/site-messages/`: what a visitor sends from the message bubble. It is kept
//! for a person to read before anything else happens to it, then answered by the
//! AI (`answer`) within the limits of `controlbox/site_messages.json`. The text
//! is only ever stored and answered, never logged.

mod answer;
mod proof;

use std::sync::LazyLock;

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use serde::Serialize;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::api::AppState;
use crate::api::auth::{OptionalUser, find_user};
use crate::api::body::{Body, Extra, Str};
use crate::api::client_ip::ClientIp;
use crate::api::errors::ApiError;
use crate::api::messages::{SITE_MESSAGE_PROOF_REFUSED, USER_NOT_FOUND};
use crate::api::rate_limit::RateLimiter;
use crate::api::routes::contact::required_text;
use crate::constants::MAX_SCHOOL_LENGTH;
use crate::controlbox::SITE_MESSAGES;
use crate::schools;

pub use answer::client as claude_client;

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
    school: Option<String>,
    email: Option<String>,
}

/// A stored message, as the AI needs it.
struct SavedMessage<'a> {
    id: Uuid,
    conversation_id: Uuid,
    user_id: Option<Uuid>,
    body: &'a str,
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
    let school = fields
        .string("school", &Str::new().max(MAX_SCHOOL_LENGTH))
        .value();
    let email = fields.email("email").value();
    fields.finish()?;
    match (conversation_id, proof, body, page_path) {
        (Some(conversation_id), Some(proof), Some(body), Some(page_path)) => Ok(SiteMessage {
            conversation_id,
            proof,
            body,
            page_path,
            school,
            email,
        }),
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
    /// The school whose site it was sent from; none on wat2do.io itself.
    #[schema(max_length = 255)]
    school: Option<String>,
    /// Where to answer a visitor without an account; an account's own address answers its messages.
    #[schema(format = Email)]
    email: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct SiteMessageResponse {
    /// The AI's answer; none when only a person will answer.
    #[schema(required)]
    reply: Option<String>,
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
    request_body = SiteMessageCreate,
    responses(
        (status = 201, description = "Successful Response", body = SiteMessageResponse),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn submit_site_message(
    State(state): State<AppState>,
    OptionalUser(auth_user): OptionalUser,
    ClientIp(client_ip): ClientIp,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<(StatusCode, Json<SiteMessageResponse>), ApiError> {
    let message = parse_site_message(Body::parse(&bytes, &headers, Extra::Forbid)?)?;
    let nonce = proof::solved_nonce(&message.proof, state.settings)?;
    FLOOD_LIMITER.check(&client_ip)?;
    let person = auth_user.as_ref().map_or(&client_ip, |user| &user.id);
    let answerable = LIMITER.check(person).is_ok();

    let user_id = match auth_user {
        Some(auth_user) => Some(
            find_user(&state.db, &auth_user.id)
                .await?
                .ok_or_else(|| ApiError::not_found(USER_NOT_FOUND))?
                .id,
        ),
        None => None,
    };
    let school = match &message.school {
        Some(slug) => schools::by_slug(&state.db, slug).await?,
        None => None,
    };
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO public.site_messages \
             (conversation_id, proof_nonce, school_id, page_path, body, email, user_id) \
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (proof_nonce) DO NOTHING RETURNING id",
    )
    .bind(message.conversation_id)
    .bind(nonce)
    .bind(school.as_ref().map(|school| school.id))
    .bind(&message.page_path)
    .bind(&message.body)
    .bind(message.email.filter(|_| user_id.is_none()))
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| ApiError::validation(SITE_MESSAGE_PROOF_REFUSED))?;

    let saved = SavedMessage {
        id,
        conversation_id: message.conversation_id,
        user_id,
        body: &message.body,
    };
    let reply = if answerable {
        answer::answer(&state, &saved, school.as_ref()).await
    } else {
        None
    };
    Ok((StatusCode::CREATED, Json(SiteMessageResponse { reply })))
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    const CONVERSATION: &str = "0b9f6a52-5d0c-4a39-9d8e-0c3a4f1d2e6b";

    /// `fields` over a message that is valid with a body and a page.
    fn parse(fields: Value) -> Result<SiteMessage, ApiError> {
        let mut message = json!({"conversation_id": CONVERSATION, "proof": "cHJvb2Y="});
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
    fn a_message_is_trimmed_and_needs_neither_a_school_nor_an_email() {
        let message = parse(json!({"body": "  A link\n", "page_path": "/events"})).unwrap();
        assert_eq!(
            message,
            SiteMessage {
                conversation_id: CONVERSATION.parse().unwrap(),
                proof: "cHJvb2Y=".into(),
                body: "A link".into(),
                page_path: "/events".into(),
                school: None,
                email: None,
            }
        );
        let full = parse(json!({
            "body": "x".repeat(1000), "page_path": "/clubs/4", "school": "uwaterloo",
            "email": "Student@UWaterloo.CA",
        }))
        .unwrap();
        assert_eq!(full.school.as_deref(), Some("uwaterloo"));
        assert_eq!(full.email.as_deref(), Some("Student@uwaterloo.ca"));
        assert!(
            parse(json!({"body": "Hi", "page_path": "/", "school": null, "email": null})).is_ok()
        );
    }

    #[test]
    fn empty_long_and_unknown_input_is_refused() {
        let blank = issues(json!({"body": "  \n ", "page_path": "/events"}));
        assert_eq!(blank, ["Value error, value cannot be blank"]);
        let long = issues(json!({"body": "x".repeat(1001), "page_path": "/events"}));
        assert_eq!(long, ["String should have at most 1000 characters"]);
        let email = issues(json!({"body": "Hi", "page_path": "/events", "email": "nobody"}));
        assert!(email[0].contains("not a valid email address"), "{email:?}");
        let extra = issues(json!({"body": "Hi", "page_path": "/events", "user_id": "someone"}));
        assert_eq!(extra, ["Extra inputs are not permitted"]);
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
    use serde_json::{Value, json};
    use sqlx::PgPool;
    use uuid::Uuid;

    use super::answer::tests::{MockClaude, answer_json, says};
    use super::proof::tests::{SECRET, proof};
    use super::*;
    use crate::api::auth::AuthUser;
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

        async fn submit(&self, message: &Value) -> Result<Option<String>, ApiError> {
            let auth_user = self.user.clone().map(|id| AuthUser {
                id,
                email: None,
                aud: None,
                role: None,
            });
            let (status, Json(response)) = submit_site_message(
                State(self.state.clone()),
                OptionalUser(auth_user),
                ClientIp(self.peer.clone()),
                HeaderMap::new(),
                Bytes::from(message.to_string()),
            )
            .await?;
            assert_eq!(status, StatusCode::CREATED);
            Ok(response.reply)
        }

        /// Sends `fields` with a conversation and a proof of their own, unless given.
        async fn send(&self, fields: Value) -> Result<Option<String>, ApiError> {
            let mut message = json!({
                "conversation_id": Uuid::new_v4(), "proof": proof(self.state.settings),
                "body": "Hi", "page_path": "/events",
            });
            for (name, value) in fields.as_object().unwrap() {
                message[name] = value.clone();
            }
            self.submit(&message).await
        }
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
    async fn messages_are_stored_with_an_account_or_an_email_and_without_a_key() {
        let Some(db) = database() else { return };
        let mut sender = Sender::new(&db, None);

        let visitor = Uuid::new_v4();
        let text = "<b>Hi</b> '; DROP TABLE x; --";
        let sent = json!({
            "conversation_id": visitor, "body": text, "school": "uwaterloo", "email": "a@example.com",
        });
        assert_eq!(sender.send(sent).await.unwrap(), None);
        assert_eq!(
            stored(&db, visitor).await,
            (
                Some("uwaterloo".into()),
                text.into(),
                Some("a@example.com".into()),
                None
            )
        );

        // An account's message keeps the account, never an address beside it.
        let user = new_user(&db).await;
        sender.user = Some(user.to_string());
        let account = Uuid::new_v4();
        let sent = json!({
            "conversation_id": account, "school": "no-such-school", "email": "a@example.com",
        });
        assert_eq!(sender.send(sent).await.unwrap(), None);
        assert_eq!(
            stored(&db, account).await,
            (None, "Hi".into(), None, Some(user))
        );
    }

    #[tokio::test]
    async fn a_conversation_is_answered_up_to_its_limit_and_kept_with_the_answers() {
        let Some(db) = database() else { return };
        let answer = answer_json("What time does it start?");
        let claude = MockClaude::start(200, says(&answer.to_string(), "end_turn")).await;
        let mut sender = Sender::new(&db, Some(&claude.client));
        let conversation = Uuid::new_v4();
        let turns = SITE_MESSAGES.ai.maximum_turns;
        for turn in 0..=turns {
            let sent = json!({"conversation_id": conversation, "body": format!("Turn {turn}")});
            let reply = sender.send(sent).await.unwrap();
            let expected = (turn < turns).then(|| "What time does it start?".to_owned());
            assert_eq!(reply, expected, "turn {turn}");
        }
        let kept = answers(&db, conversation).await;
        assert_eq!(kept.len(), turns + 1);
        assert_eq!(kept[0], ("Turn 0".into(), Some(answer)));
        assert_eq!(kept[turns], (format!("Turn {turns}"), None));
        {
            let requests = claude.requests.lock().unwrap();
            assert_eq!(requests.len(), turns);
            let last = requests[turns - 1].1["messages"].as_array().unwrap();
            assert_eq!(last.len(), turns * 2 - 1);
            assert_eq!(last[0]["content"], "Turn 0");
            assert_eq!(last[1]["content"], "What time does it start?");
        }

        // Someone else who names the same conversation is told nothing of it.
        sender.user = Some(new_user(&db).await.to_string());
        sender
            .send(json!({"conversation_id": conversation, "body": "What did they say?"}))
            .await
            .unwrap();
        let requests = claude.requests.lock().unwrap();
        let asked = requests.last().unwrap().1["messages"].as_array().unwrap();
        assert_eq!(asked.len(), 1);
    }

    #[tokio::test]
    async fn a_message_is_kept_before_the_ai_is_asked_and_when_it_fails() {
        let Some(db) = database() else { return };
        let conversation = Uuid::new_v4();
        let slow = MockClaude::slow(
            200,
            says("not an answer", "end_turn"),
            Duration::from_secs(1),
            Duration::from_secs(10),
        )
        .await;
        let sender = Sender::new(&db, Some(&slow.client));
        let (reply, kept) = tokio::join!(
            sender.send(json!({"conversation_id": conversation})),
            async {
                while slow.requests.lock().unwrap().is_empty() {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
                answers(&db, conversation).await
            }
        );
        assert_eq!(kept, [("Hi".into(), None)], "kept while the AI thinks");
        assert_eq!(reply.unwrap(), None);
        assert_eq!(answers(&db, conversation).await, [("Hi".into(), None)]);
    }

    #[tokio::test]
    async fn past_the_limit_a_message_is_kept_unanswered_and_a_flood_is_refused() {
        let Some(db) = database() else { return };
        let answer = answer_json("Thanks!").to_string();
        let claude = MockClaude::start(200, says(&answer, "end_turn")).await;
        let sender = Sender::new(&db, Some(&claude.client));
        let answered = SITE_MESSAGES.rate_limit.maximum_requests;
        for sent in 0..SITE_MESSAGES.flood_limit.maximum_requests {
            let conversation = Uuid::new_v4();
            let reply = sender
                .send(json!({"conversation_id": conversation}))
                .await
                .unwrap();
            assert_eq!(reply.is_some(), sent < answered, "message {sent}");
            assert_eq!(answers(&db, conversation).await.len(), 1);
        }
        assert_eq!(claude.requests.lock().unwrap().len(), answered);
        let refused = sender.send(json!({})).await.unwrap_err();
        assert!(matches!(refused, ApiError::RateLimited { .. }));
    }

    #[tokio::test]
    async fn a_proof_sends_one_message() {
        let Some(db) = database() else { return };
        let sender = Sender::new(&db, None);
        let conversation = Uuid::new_v4();
        let message = json!({
            "conversation_id": conversation, "proof": proof(sender.state.settings),
            "body": "Hi", "page_path": "/events",
        });
        assert_eq!(sender.submit(&message).await.unwrap(), None);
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
