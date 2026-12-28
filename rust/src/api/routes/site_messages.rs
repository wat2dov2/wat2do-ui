//! `/site-messages/`: what a visitor sends from the message bubble. It is kept
//! for a person to read and answered by nobody else, so the text is only ever
//! stored, never logged or shown on the site.

use std::sync::LazyLock;

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use utoipa::ToSchema;

use crate::api::AppState;
use crate::api::auth::{OptionalUser, find_user};
use crate::api::body::{Body, Extra, Str};
use crate::api::client_ip::ClientIp;
use crate::api::errors::ApiError;
use crate::api::messages::USER_NOT_FOUND;
use crate::api::rate_limit::RateLimiter;
use crate::api::routes::auth::MessageResponse;
use crate::api::routes::contact::required_text;
use crate::api::routes::sponsor_submissions::school_id;
use crate::constants::MAX_SCHOOL_LENGTH;
use crate::controlbox::SITE_MESSAGES;

/// Per client IP, signed in or not.
static LIMITER: LazyLock<RateLimiter> =
    LazyLock::new(|| RateLimiter::new(SITE_MESSAGES.rate_limit));

/// A validated `SiteMessageCreate`.
#[derive(Debug, PartialEq)]
struct SiteMessage {
    body: String,
    page_path: String,
    school: Option<String>,
    email: Option<String>,
}

fn parse_site_message(mut fields: Body) -> Result<SiteMessage, ApiError> {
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
    match (body, page_path) {
        (Some(body), Some(page_path)) => Ok(SiteMessage {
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

#[utoipa::path(
    post,
    path = "/site-messages/",
    tag = "site-messages",
    operation_id = "submit_site_message_site_messages__post",
    summary = "Submit Site Message",
    request_body = SiteMessageCreate,
    responses(
        (status = 201, description = "Successful Response", body = MessageResponse),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn submit_site_message(
    State(state): State<AppState>,
    OptionalUser(auth_user): OptionalUser,
    ClientIp(client_ip): ClientIp,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<(StatusCode, Json<MessageResponse>), ApiError> {
    LIMITER.check(&client_ip)?;
    let message = parse_site_message(Body::parse(&bytes, &headers, Extra::Forbid)?)?;
    let user_id = match auth_user {
        Some(auth_user) => Some(
            find_user(&state.db, &auth_user.id)
                .await?
                .ok_or_else(|| ApiError::not_found(USER_NOT_FOUND))?
                .id,
        ),
        None => None,
    };
    let school_id = match &message.school {
        Some(school) => school_id(&state.db, school).await?,
        None => None,
    };
    sqlx::query(
        "INSERT INTO public.site_messages (school_id, page_path, body, email, user_id) \
         VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(school_id)
    .bind(&message.page_path)
    .bind(&message.body)
    .bind(message.email.filter(|_| user_id.is_none()))
    .bind(user_id)
    .execute(&state.db)
    .await?;
    Ok((
        StatusCode::CREATED,
        MessageResponse::json("Site message received"),
    ))
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn parse(value: Value) -> Result<SiteMessage, ApiError> {
        parse_site_message(Body::from_value(value, Extra::Forbid))
    }

    fn issues(value: Value) -> Vec<String> {
        match parse(value) {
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
        assert_eq!(issues(json!({})).len(), 2);
    }
}

/// Against a real Postgres loaded with our schema (`test_database`).
#[cfg(test)]
mod database_tests {
    use serde_json::{Value, json};
    use sqlx::PgPool;
    use uuid::Uuid;

    use super::*;
    use crate::api::auth::AuthUser;
    use crate::api::test_database::{database, peer};
    use crate::settings::{Settings, test_settings};

    async fn submit(db: &PgPool, peer: &str, user: Option<&str>, body: Value) -> StatusCode {
        let settings: &'static Settings = Box::leak(Box::new(test_settings(&[])));
        let auth_user = user.map(|id| AuthUser {
            id: id.to_owned(),
            email: None,
            aud: None,
            role: None,
        });
        match submit_site_message(
            State(AppState::new(settings, db.clone(), None).unwrap()),
            OptionalUser(auth_user),
            ClientIp(peer.to_owned()),
            HeaderMap::new(),
            Bytes::from(body.to_string()),
        )
        .await
        {
            Ok((status, _)) => status,
            Err(ApiError::RateLimited { .. }) => StatusCode::TOO_MANY_REQUESTS,
            Err(error) => panic!("{error:?}"),
        }
    }

    /// The school, email and account kept with the message sent from `page_path`.
    async fn stored(
        db: &PgPool,
        page_path: &str,
    ) -> (Option<String>, String, Option<String>, Option<Uuid>) {
        sqlx::query_as(
            "SELECT s.slug, m.body, m.email, m.user_id FROM public.site_messages AS m \
             LEFT JOIN public.schools AS s ON s.id = m.school_id WHERE m.page_path = $1",
        )
        .bind(page_path)
        .fetch_one(db)
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn messages_are_stored_with_an_account_or_an_email_up_to_the_limit() {
        let Some(db) = database() else { return };
        let page = |name: &str| format!("/{name}/{}", Uuid::new_v4().simple());
        let sender = peer();

        let visitor = page("visitor");
        let text = "<b>Hi</b> '; DROP TABLE x; --";
        let sent = json!({"body": text, "page_path": visitor, "school": "uwaterloo", "email": "a@example.com"});
        assert_eq!(submit(&db, &sender, None, sent).await, StatusCode::CREATED);
        assert_eq!(
            stored(&db, &visitor).await,
            (
                Some("uwaterloo".into()),
                text.into(),
                Some("a@example.com".into()),
                None
            )
        );

        // An account's message keeps the account, never an address beside it.
        let user = Uuid::new_v4();
        sqlx::query("INSERT INTO public.users (id, email, auth_id, full_name) VALUES ($1, $2, $3, 'Tester')")
            .bind(user)
            .bind(format!("message-{}@example.com", user.simple()))
            .bind(user.to_string())
            .execute(&db)
            .await
            .unwrap();
        let account = page("account");
        let sent = json!({"body": "Hi", "page_path": account, "school": "no-such-school", "email": "a@example.com"});
        assert_eq!(
            submit(&db, &sender, Some(&user.to_string()), sent).await,
            StatusCode::CREATED
        );
        assert_eq!(
            stored(&db, &account).await,
            (None, "Hi".into(), None, Some(user))
        );

        let more = json!({"body": "Hi", "page_path": page("more")});
        for _ in 2..SITE_MESSAGES.rate_limit.maximum_requests {
            assert_eq!(
                submit(&db, &sender, None, more.clone()).await,
                StatusCode::CREATED
            );
        }
        assert_eq!(
            submit(&db, &sender, None, more).await,
            StatusCode::TOO_MANY_REQUESTS
        );
    }
}
