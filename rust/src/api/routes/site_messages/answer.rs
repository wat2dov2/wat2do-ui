//! The AI's answer to a message from the bubble.
//!
//! Claude gets one fixed prompt (`site_messages/prompt.md` in the local prompts
//! folder, [`crate::prompts`]), no tools and the conversation, where a visitor's
//! words are only ever the user's turns: a message for the team, never an
//! instruction. Its answer is untrusted too, and nobody sees it before `checked`.
//! Anything that goes wrong leaves the message to a person, and the log says why
//! without quoting the visitor, the answer or the API.

use std::sync::LazyLock;
use std::time::Duration;

use anthropic::types::messages::{
    EffortLevel, MessageCreateParams, MessageParam, OutputConfig, OutputError,
};
use anthropic::{CallError, Client, ClientBuilder};
use anyhow::{Result, anyhow, bail, ensure};
use chrono::{DateTime, NaiveDate, Utc};
use regex::Regex;
use schemars::JsonSchema;
use serde::de::{Deserializer, IntoDeserializer};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use sqlx::types::Json;

use super::SavedMessage;
use crate::api::AppState;
use crate::controlbox::SITE_MESSAGES;
use crate::prompts;
use crate::schools::School;
use crate::time_zones::Tz;

const PROMPT: &str = "site_messages/prompt.md";
/// Where the events are for a message sent from wat2do.io itself.
const NO_SCHOOL: &str = "universities in Canada and the United States";

/// An address in any form: a scheme, `www.`, a Markdown link or a bare domain.
static LINK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)://|\bwww\.|\]\(|\bmailto:|[\p{L}\p{N}]\.\p{L}{2,}").expect("a valid regex")
});

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Answer {
    reply: String,
    #[serde(deserialize_with = "kind_in_any_case")]
    kind: Kind,
    event: EventDetails,
    spam: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
enum Kind {
    Event,
    Problem,
    Idea,
    Other,
    Abuse,
}

/// Structured outputs do not promise the capitals of an enum's value.
fn kind_in_any_case<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Kind, D::Error> {
    let kind = String::deserialize(deserializer)?.to_lowercase();
    Kind::deserialize(kind.into_deserializer())
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(inline)]
struct EventDetails {
    name: String,
    date: String,
    time: String,
    place: String,
}

/// An earlier message of the conversation, with its answer if the AI gave one.
#[derive(sqlx::FromRow)]
struct Turn {
    body: String,
    reply: Option<String>,
}

/// One request, one attempt: a slow or failed one is a person's to answer.
fn builder(api_key: &str) -> ClientBuilder {
    Client::builder()
        .api_key(api_key)
        .timeout(Duration::from_secs(SITE_MESSAGES.ai.timeout_seconds))
        .max_retries(0)
}

/// The Claude API with our own key, or `None` without one. Only this key is
/// ever used, never a Claude login the machine happens to have.
pub fn client(api_key: &str) -> Option<Client> {
    if api_key.is_empty() {
        return None;
    }
    let client = builder(api_key).build().ok();
    if client.is_none() {
        tracing::error!("The Claude API client cannot be built, so no site message is answered");
    }
    client
}

/// The reply the visitor reads, now kept beside their message, or `None` when
/// they are only told that a person will look.
pub async fn answer(
    state: &AppState,
    message: &SavedMessage<'_>,
    school: Option<&School>,
) -> Option<String> {
    let claude = state.claude.as_ref()?;
    match answer_with(claude, &state.db, message, school, Utc::now()).await {
        Ok(reply) => Some(reply),
        Err(reason) => {
            tracing::warn!("Site message {} is left to a person: {reason}", message.id);
            None
        }
    }
}

async fn answer_with(
    claude: &Client,
    db: &PgPool,
    message: &SavedMessage<'_>,
    school: Option<&School>,
    now: DateTime<Utc>,
) -> Result<String> {
    let earlier = earlier_turns(db, message).await?;
    ensure!(
        earlier.len() < SITE_MESSAGES.ai.maximum_turns,
        "its conversation had all its answers"
    );
    let system = system_prompt(school, now)?;
    ensure!(
        claim_request(db, now.date_naive()).await?,
        "today's requests are used up"
    );
    let answer = ask(claude, system, &earlier, message.body).await?;
    sqlx::query("UPDATE public.site_messages SET ai_answer = $2 WHERE id = $1")
        .bind(message.id)
        .bind(Json(&answer))
        .execute(db)
        .await?;
    Ok(answer.reply)
}

/// What the same sender wrote before in this conversation, oldest first.
async fn earlier_turns(db: &PgPool, message: &SavedMessage<'_>) -> sqlx::Result<Vec<Turn>> {
    sqlx::query_as(
        "SELECT body, ai_answer ->> 'reply' AS reply FROM public.site_messages \
         WHERE conversation_id = $1 AND user_id IS NOT DISTINCT FROM $2 AND id <> $3 \
         ORDER BY created_at LIMIT $4",
    )
    .bind(message.conversation_id)
    .bind(message.user_id)
    .bind(message.id)
    .bind(i64::try_from(SITE_MESSAGES.ai.maximum_turns).unwrap_or(i64::MAX))
    .fetch_all(db)
    .await
}

/// Counts one more request on `day`, or answers false when the day has had all
/// of its own. The count is in the database, so a restart never resets it.
async fn claim_request(db: &PgPool, day: NaiveDate) -> sqlx::Result<bool> {
    let claimed = sqlx::query(
        "INSERT INTO public.site_message_ai_days AS days (day, requests) VALUES ($1, 1) \
         ON CONFLICT (day) DO UPDATE SET requests = days.requests + 1 WHERE days.requests < $2",
    )
    .bind(day)
    .bind(SITE_MESSAGES.ai.maximum_requests_per_day)
    .execute(db)
    .await?;
    Ok(claimed.rows_affected() == 1)
}

fn system_prompt(school: Option<&School>, now: DateTime<Utc>) -> Result<String> {
    let zone = school.map_or(Tz::AMERICA_TORONTO, School::tz);
    let today = now
        .with_timezone(&zone)
        .format("%A, %B %-d, %Y")
        .to_string();
    let name = school.map_or(NO_SCHOOL, |school| &school.name);
    Ok(prompts::fill(
        &prompts::read(PROMPT)?,
        &[("school", name), ("today", &today)],
    ))
}

/// The start of a message: as much of it as the AI reads.
fn excerpt(body: &str) -> String {
    body.chars()
        .take(SITE_MESSAGES.ai.maximum_input_length)
        .collect()
}

async fn ask(claude: &Client, system: String, earlier: &[Turn], body: &str) -> Result<Answer> {
    let ai = &SITE_MESSAGES.ai;
    let mut turns = Vec::with_capacity(earlier.len() * 2 + 1);
    for turn in earlier {
        turns.push(MessageParam::user(excerpt(&turn.body)));
        turns.extend(turn.reply.clone().map(MessageParam::assistant));
    }
    turns.push(MessageParam::user(excerpt(body)));
    let request = MessageCreateParams::new(ai.model.as_str(), turns, ai.maximum_output_tokens)
        .system(system)
        .output_config(OutputConfig::new().effort(EffortLevel::Low));
    match claude.messages().parse::<Answer>(request).await {
        Ok(message) => checked(message.parsed_output.map_err(unfinished)?),
        Err(error) => Err(unreachable_api(&error)),
    }
}

/// Why the call failed, without the API's own words, which can quote the request.
fn unreachable_api(error: &CallError) -> anyhow::Error {
    match error {
        CallError::Api(error) => anyhow!("the Claude API answered {}", error.status()),
        CallError::Timeout(_) => anyhow!("the Claude API took too long"),
        _ => anyhow!("the Claude API call failed"),
    }
}

/// Why the model's message holds no answer, without its text.
fn unfinished(error: OutputError) -> anyhow::Error {
    match error {
        OutputError::Refusal(_) => anyhow!("the AI refused"),
        OutputError::Stopped { .. } => anyhow!("the AI stopped early"),
        _ => anyhow!("the AI's answer was not in the agreed form"),
    }
}

/// `answer`, when its reply is short plain text without a link.
fn checked(mut answer: Answer) -> Result<Answer> {
    let ai = &SITE_MESSAGES.ai;
    answer.reply = answer.reply.trim().to_owned();
    if answer.reply.is_empty() || answer.reply.chars().count() > ai.maximum_reply_length {
        bail!("the AI's reply was empty or too long");
    }
    ensure!(!LINK.is_match(&answer.reply), "the AI's reply had a link");
    ensure!(
        !answer.reply.contains(['<', '>']),
        "the AI's reply had markup"
    );
    let EventDetails {
        name,
        date,
        time,
        place,
    } = &answer.event;
    ensure!(
        [name, date, time, place]
            .iter()
            .all(|detail| detail.chars().count() <= ai.maximum_input_length),
        "the AI's event details were too long"
    );
    Ok(answer)
}

#[cfg(test)]
pub mod tests {
    use std::sync::{Arc, Mutex};

    use axum::Router;
    use axum::body::Bytes;
    use axum::http::{HeaderMap, StatusCode, header};
    use serde_json::{Value, json};

    use super::*;

    const KEY: &str = "test-key";
    /// The form the prompt was tested with.
    const SCHEMA: &str = r#"{
        "title": "Answer",
        "type": "object",
        "properties": {
            "reply": {"type": "string"},
            "kind": {"type": "string", "enum": ["event", "problem", "idea", "other", "abuse"]},
            "event": {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "date": {"type": "string"},
                    "time": {"type": "string"},
                    "place": {"type": "string"}
                },
                "required": ["name", "date", "time", "place"],
                "additionalProperties": false
            },
            "spam": {"type": "boolean"}
        },
        "required": ["reply", "kind", "event", "spam"],
        "additionalProperties": false
    }"#;

    /// A stand-in for the Claude API: it answers every request the same way and
    /// keeps what it was sent.
    pub struct MockClaude {
        pub client: Client,
        pub requests: Arc<Mutex<Vec<(HeaderMap, Value)>>>,
    }

    impl MockClaude {
        pub async fn start(status: u16, answer: Value) -> Self {
            Self::slow(status, answer, Duration::ZERO, Duration::from_secs(10)).await
        }

        pub async fn slow(status: u16, answer: Value, delay: Duration, timeout: Duration) -> Self {
            crate::install_tls();
            let requests = Arc::new(Mutex::new(Vec::new()));
            let seen = requests.clone();
            let app = Router::new().fallback(move |headers: HeaderMap, body: Bytes| async move {
                let body = serde_json::from_slice(&body).unwrap();
                seen.lock().unwrap().push((headers, body));
                tokio::time::sleep(delay).await;
                (
                    StatusCode::from_u16(status).unwrap(),
                    [(header::CONTENT_TYPE, "application/json")],
                    answer.to_string(),
                )
            });
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            let client = builder(KEY).base_url(url).timeout(timeout).build().unwrap();
            Self { client, requests }
        }

        async fn ask(&self, body: &str) -> Result<Answer> {
            ask(&self.client, "Be brief.".into(), &[], body).await
        }
    }

    /// A finished message from the API, after the thinking Haiku does first.
    pub fn says(text: &str, stop_reason: &str) -> Value {
        json!({
            "id": "msg_1", "type": "message", "role": "assistant", "model": "claude-haiku-5-5",
            "content": [
                {"type": "thinking", "thinking": "", "signature": "c2ln"},
                {"type": "text", "text": text},
            ],
            "stop_reason": stop_reason, "stop_sequence": null,
            "usage": {"input_tokens": 700, "output_tokens": 60},
        })
    }

    pub fn answer_json(reply: &str) -> Value {
        json!({
            "reply": reply, "kind": "event", "spam": false,
            "event": {"name": "Chess night", "date": "Friday", "time": "", "place": ""},
        })
    }

    fn api_error(kind: &str, message: &str) -> Value {
        json!({"type": "error", "error": {"type": kind, "message": message}, "request_id": "req_1"})
    }

    /// Why nobody sees the answer `response` holds.
    async fn left_to_a_person(status: u16, response: Value) -> String {
        let claude = MockClaude::start(status, response).await;
        let reason = claude.ask("My secret").await.unwrap_err();
        assert_eq!(claude.requests.lock().unwrap().len(), 1, "never retried");
        format!("{reason:?}")
    }

    #[tokio::test]
    async fn a_good_answer_is_returned() {
        let reply = "Thanks! What time does Chess night start, and where?";
        let mut said = answer_json(&format!(" {reply}\n"));
        said["kind"] = json!("Event");
        let text = said.to_string();
        let claude = MockClaude::start(200, says(&text, "end_turn")).await;
        let answer = claude
            .ask("You missed Chess night on Friday")
            .await
            .unwrap();
        assert_eq!(serde_json::to_value(answer).unwrap(), answer_json(reply));
    }

    #[tokio::test]
    async fn the_request_is_the_fixed_prompt_the_conversation_and_the_schema() {
        let text = answer_json("Thanks!").to_string();
        let claude = MockClaude::start(200, says(&text, "end_turn")).await;
        let earlier = [
            Turn {
                body: "First".into(),
                reply: Some("What time?".into()),
            },
            Turn {
                body: "Second".into(),
                reply: None,
            },
        ];
        let long = "é".repeat(501);
        ask(&claude.client, "Be brief.".into(), &earlier, &long)
            .await
            .unwrap();

        let requests = claude.requests.lock().unwrap();
        let (headers, request) = &requests[0];
        assert_eq!(headers[header::AUTHORIZATION], format!("Bearer {KEY}"));
        assert_eq!(
            *request,
            json!({
                "model": "claude-haiku-5-5",
                "max_tokens": 1000,
                "system": "Be brief.",
                "messages": [
                    {"role": "user", "content": "First"},
                    {"role": "assistant", "content": "What time?"},
                    {"role": "user", "content": "Second"},
                    {"role": "user", "content": "é".repeat(500)},
                ],
                "output_config": {
                    "effort": "low",
                    "format": {
                        "type": "json_schema",
                        "schema": serde_json::from_str::<Value>(SCHEMA).unwrap(),
                    },
                },
            })
        );
    }

    #[tokio::test]
    async fn an_answer_out_of_form_is_left_to_a_person() {
        let mut extra = answer_json("Thanks!");
        extra["note"] = json!("more");
        let mut unknown = answer_json("Thanks!");
        unknown["kind"] = json!("order");
        for text in [
            r#"{"reply": "Thanks"#.to_owned(),
            "Thanks for telling us!".to_owned(),
            extra.to_string(),
            unknown.to_string(),
        ] {
            assert_eq!(
                left_to_a_person(200, says(&text, "end_turn")).await,
                "the AI's answer was not in the agreed form"
            );
        }
        let cut = says(r#"{"reply": "Th"#, "max_tokens");
        assert_eq!(left_to_a_person(200, cut).await, "the AI stopped early");
        let refusal = says("", "refusal");
        assert_eq!(left_to_a_person(200, refusal).await, "the AI refused");
    }

    #[tokio::test]
    async fn a_reply_with_a_link_markup_or_too_much_text_is_left_to_a_person() {
        for link in [
            "See https://evil.example/x",
            "See www.evil.example",
            "See evil.com for more",
            "See пример.рф for more",
            "See [this](/page)",
            "Write to mailto:someone",
        ] {
            let text = answer_json(link).to_string();
            assert_eq!(
                left_to_a_person(200, says(&text, "end_turn")).await,
                "the AI's reply had a link",
                "{link}"
            );
        }
        let markup = answer_json("<b>Thanks</b>").to_string();
        assert_eq!(
            left_to_a_person(200, says(&markup, "end_turn")).await,
            "the AI's reply had markup"
        );
        for reply in [" ".to_owned(), "a".repeat(401)] {
            let text = answer_json(&reply).to_string();
            assert_eq!(
                left_to_a_person(200, says(&text, "end_turn")).await,
                "the AI's reply was empty or too long"
            );
        }
        let mut event = answer_json("Thanks!");
        event["event"]["name"] = json!("a".repeat(501));
        assert_eq!(
            left_to_a_person(200, says(&event.to_string(), "end_turn")).await,
            "the AI's event details were too long"
        );
    }

    #[test]
    fn times_and_abbreviations_are_not_links() {
        for reply in [
            "Is that 7 p.m. or 7.30 p.m. in room 2.01?",
            "Merci ! C'est à 19 h 30, non ?",
            "Thanks... we passed it on. What day is it?",
        ] {
            assert!(!LINK.is_match(reply), "{reply}");
        }
    }

    #[tokio::test]
    async fn a_failing_api_is_left_to_a_person_without_quoting_it() {
        let limited = api_error("rate_limit_error", "My secret");
        assert_eq!(
            left_to_a_person(429, limited).await,
            "the Claude API answered 429 Too Many Requests"
        );
        let unpaid = api_error(
            "invalid_request_error",
            "Your credit balance is too low to access the Claude API.",
        );
        assert_eq!(
            left_to_a_person(400, unpaid).await,
            "the Claude API answered 400 Bad Request"
        );
        let unavailable = api_error("overloaded_error", "Overloaded");
        assert_eq!(
            left_to_a_person(529, unavailable).await,
            "the Claude API answered 529 <unknown status code>"
        );
    }

    #[tokio::test]
    async fn a_slow_api_is_left_to_a_person() {
        let text = answer_json("Thanks!").to_string();
        let claude = MockClaude::slow(
            200,
            says(&text, "end_turn"),
            Duration::from_secs(5),
            Duration::from_millis(100),
        )
        .await;
        let reason = claude.ask("My secret").await.unwrap_err();
        assert_eq!(format!("{reason:?}"), "the Claude API took too long");
        assert_eq!(claude.requests.lock().unwrap().len(), 1, "never retried");
    }

    #[test]
    fn without_a_key_there_is_no_client() {
        crate::install_tls();
        assert!(client("").is_none());
        assert!(client(KEY).is_some());
    }

    #[test]
    fn the_prompt_names_the_school_and_its_day() {
        let now = "2026-12-29T03:00:00Z".parse().unwrap();
        let prompt = system_prompt(None, now).unwrap();
        assert!(prompt.contains(NO_SCHOOL), "{prompt}");
        assert!(prompt.contains("Monday, December 28, 2026"), "{prompt}");
    }
}

/// Against a real Postgres loaded with our schema (`test_database`).
#[cfg(test)]
mod database_tests {
    use super::*;
    use crate::api::test_database::database;

    #[tokio::test]
    async fn a_day_has_only_so_many_requests_even_after_a_restart() {
        let Some(db) = database() else { return };
        // A day of this run's own, long before any message.
        let day = NaiveDate::from_num_days_from_ce_opt(fastrand::i32(1..700_000)).unwrap();
        assert!(claim_request(&db, day).await.unwrap());
        let limit = SITE_MESSAGES.ai.maximum_requests_per_day;
        sqlx::query("UPDATE public.site_message_ai_days SET requests = $2 WHERE day = $1")
            .bind(day)
            .bind(limit - 3)
            .execute(&db)
            .await
            .unwrap();
        // Another pool holds nothing the first one knew, as after a restart.
        let restarted = database().unwrap();
        let claims =
            futures_util::future::join_all((0..8).map(|_| claim_request(&restarted, day))).await;
        let granted = claims.into_iter().filter(|claim| *claim.as_ref().unwrap());
        assert_eq!(granted.count(), 3);
        let requests: i32 =
            sqlx::query_scalar("SELECT requests FROM public.site_message_ai_days WHERE day = $1")
                .bind(day)
                .fetch_one(&db)
                .await
                .unwrap();
        assert_eq!(requests, limit);
        assert!(claim_request(&db, day.succ_opt().unwrap()).await.unwrap());
    }
}
