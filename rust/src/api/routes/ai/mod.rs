//! `/ai`: reading an event or a hiring position from an uploaded poster.
//!
//! Visitors may use both routes, so they share one limiter by client IP. The
//! poster is checked and re-encoded like an event image upload. Then the model
//! reads it while it is stored, and it is deleted again when nothing was read
//! from it. A page that accepts server-sent events is told each detail as it is
//! read ([`PosterEvent`]); any other gets the whole form at the end.

pub mod extractor;

use std::convert::Infallible;
use std::sync::LazyLock;

use axum::Json;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::sse::{self, Sse};
use axum::response::{IntoResponse, Response};
use chrono::Utc;
use futures_util::{StreamExt, stream};
use serde::Serialize;
use tokio::sync::mpsc::{self, UnboundedSender};

use crate::api::AppState;
use crate::api::client_ip::ClientIp;
use crate::api::errors::ApiError;
use crate::api::multipart::{self, UploadedFile};
use crate::api::rate_limit::RateLimiter;
use crate::api::routes::clubs::duplicates;
use crate::api::validation::{Length, QueryParams, Validator};
use crate::constants::{BUCKET_EVENT_IMAGES, MAX_SCHOOL_LENGTH};
use crate::controlbox::RATE_LIMITS;
use crate::db::read_with_retry;
use crate::openai::{self, Picture};
use crate::schools::{COLUMNS, School, normalize_slug};
use crate::storage::{UploadRefused, file_size_limit, poster_to_read, validate_and_prepare};
use extractor::{EventForm, Form, PositionForm};

/// `ai_parse_event_image_rate_limiter`: both routes, by client IP.
static AI_PARSE: LazyLock<RateLimiter> = LazyLock::new(|| RateLimiter::new(RATE_LIMITS.default));

/// What a page is told while its poster is read.
#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum PosterEvent<'a, F> {
    /// The form with everything read so far.
    Reading { form: &'a F },
    /// The form with everything the poster says.
    Read { form: &'a F },
    /// Always the last one after `Read`: where the poster is stored, or null
    /// when it could not be and the page has to upload it itself.
    Stored { url: Option<&'a str> },
    /// Always the last one: nothing could be read.
    Failed,
}

/// An upload's refusal as the routes answer it (`HTTPException`): 413 for
/// the size limit, 400 otherwise.
pub fn upload_refusal(refused: UploadRefused) -> ApiError {
    let status = if refused.too_large {
        StatusCode::PAYLOAD_TOO_LARGE
    } else {
        StatusCode::BAD_REQUEST
    };
    ApiError::http(status, refused.detail)
}

/// `validate_and_prepare` off the request's thread: re-encoding an image is CPU work.
pub async fn prepare_upload(
    bucket: &'static str,
    data: Vec<u8>,
    content_type: Option<String>,
) -> Result<(Vec<u8>, String), ApiError> {
    tokio::task::spawn_blocking(move || validate_and_prepare(bucket, data, content_type.as_deref()))
        .await
        .map_err(|error| ApiError::Internal(anyhow::anyhow!("image preparation: {error}")))?
        .map_err(upload_refusal)
}

/// The form and the `school` parameter, read as FastAPI reads them: the body
/// first, then the rate limit, then every parameter's problems together.
async fn read_request(
    client_ip: &str,
    query: &QueryParams,
    request: Request,
) -> Result<(String, UploadedFile), ApiError> {
    let (parts, body) = request.into_parts();
    let keep = file_size_limit(BUCKET_EVENT_IMAGES) + 1;
    let field = multipart::read_field(&parts.headers, body, "file", keep).await?;
    AI_PARSE.check(client_ip)?;
    let mut check = Validator::default();
    let school = check
        .query(query, "school")
        .string(Length::default().min(1).max(MAX_SCHOOL_LENGTH));
    let file = multipart::required_file(field, "file").map_err(|issue| check.push(*issue));
    check.finish()?;
    Ok((school, file.expect("a missing file fails the check")))
}

/// `school_service.get_school`: the registered school with this slug.
async fn registered_school(db: &sqlx::PgPool, school: &str) -> Result<School, ApiError> {
    let slug = normalize_slug(school);
    let found = if slug.is_empty() {
        None
    } else {
        let sql = format!("SELECT {COLUMNS} FROM public.schools WHERE slug = $1 LIMIT 1");
        read_with_retry(|| {
            sqlx::query_as::<_, School>(&sql)
                .bind(&slug)
                .fetch_optional(db)
        })
        .await?
    };
    found.ok_or_else(|| ApiError::validation("School is not registered"))
}

/// Where the events of one poster go, each as JSON.
struct Listener(UnboundedSender<String>);

impl Listener {
    fn tell<F: Form>(&self, event: &PosterEvent<'_, F>) {
        match serde_json::to_string(event) {
            // A visitor who has left hears nothing more.
            Ok(event) => drop(self.0.send(event)),
            Err(error) => tracing::error!("What a poster says cannot be told: {error}"),
        }
    }
}

/// A poster as it is stored, with the school it was sent in at.
struct Poster {
    school: School,
    data: Vec<u8>,
    content_type: String,
}

impl Poster {
    /// What the model reads in it, each detail told as it comes.
    async fn read<F: Form>(&self, state: &AppState, listener: &Listener) -> anyhow::Result<F> {
        let prompt = extractor::prompt::<F>(&self.school, Utc::now())?;
        let stored = self.data.clone();
        let data = tokio::task::spawn_blocking(move || poster_to_read(&stored)).await??;
        let picture = Picture {
            data: &data,
            content_type: "image/webp",
        };
        let settings = state.settings;
        let (key, model) = (&settings.openai_api_key, &settings.openai_extraction_model);
        let mut lines = openai::read_picture(key, model, &prompt, &picture).await?;
        let mut form = F::default();
        loop {
            let line = match lines.next().await {
                Ok(Some(line)) => line,
                Ok(None) => return Ok(form),
                // What came before the end is as good as it would have been.
                Err(error) if form.is_found() => {
                    tracing::warn!("A poster was read in part: {error:#}");
                    return Ok(form);
                }
                Err(error) => return Err(error),
            };
            if let Some(club) = form.take_line(&line, self.school.tz()) {
                match duplicates::listed_as(&state.db, &self.school.slug, &club).await {
                    Ok(Some(id)) => form.set_club(id),
                    Ok(None) => {}
                    Err(error) => tracing::warn!("A poster's club was not looked up: {error}"),
                }
            }
            listener.tell(&PosterEvent::Reading { form: &form });
        }
    }

    /// Reads and stores the poster at once.
    async fn take<F: Form>(self, state: AppState, listener: Listener) -> Result<F, ApiError> {
        let reading = async {
            let read = self.read::<F>(&state, &listener).await;
            match &read {
                Ok(form) if form.is_found() => listener.tell(&PosterEvent::Read { form }),
                Ok(_) => listener.tell(&PosterEvent::<F>::Failed),
                Err(error) => {
                    tracing::error!("A poster could not be read: {error:#}");
                    listener.tell(&PosterEvent::<F>::Failed);
                }
            }
            read
        };
        let storing =
            state
                .storage
                .upload(BUCKET_EVENT_IMAGES, self.data.clone(), &self.content_type);
        let (read, stored) = tokio::join!(reading, storing);
        let url = stored
            .inspect_err(|error| tracing::error!("A poster could not be stored: {error:#}"))
            .ok();
        let mut form = match read {
            Ok(form) if form.is_found() => form,
            nothing => {
                if let Some(path) =
                    url.and_then(|url| state.storage.path_from_url(&url, BUCKET_EVENT_IMAGES))
                {
                    state
                        .storage
                        .delete_file(BUCKET_EVENT_IMAGES, &path)
                        .await?;
                }
                return Err(match nothing {
                    Ok(_) => ApiError::validation(F::NOTHING_FOUND),
                    Err(error) => ApiError::Internal(error),
                });
            }
        };
        listener.tell(&PosterEvent::<F>::Stored {
            url: url.as_deref(),
        });
        if let Some(url) = url {
            form.set_picture(url);
        }
        Ok(form)
    }
}

/// Whether the page takes the poster's details as they are read.
fn accepts_events(headers: &HeaderMap) -> bool {
    headers
        .get(header::ACCEPT)
        .and_then(|accept| accept.to_str().ok())
        .is_some_and(|accept| accept.contains("text/event-stream"))
}

async fn read_form<F: Form>(
    state: AppState,
    client_ip: &str,
    query: &QueryParams,
    request: Request,
) -> Result<Response, ApiError> {
    let in_events = accepts_events(request.headers());
    let (school, file) = read_request(client_ip, query, request).await?;
    let declared = file
        .content_type
        .filter(|content_type| !content_type.is_empty())
        .unwrap_or_else(|| "image/jpeg".to_owned());
    let (school, prepared) = tokio::join!(
        registered_school(&state.db, &school),
        prepare_upload(BUCKET_EVENT_IMAGES, file.data, Some(declared)),
    );
    let school = school?;
    let (data, content_type) = prepared?;
    let poster = Poster {
        school,
        data,
        content_type,
    };
    let (sender, mut told) = mpsc::unbounded_channel();
    // To its end even when the visitor leaves, so that no poster stays stored
    // that nothing was read from.
    let taken = tokio::spawn(poster.take::<F>(state, Listener(sender)));
    if !in_events {
        let form = taken
            .await
            .map_err(|error| ApiError::Internal(anyhow::anyhow!("reading a poster: {error}")))??;
        return Ok(Json(form).into_response());
    }
    let events = stream::poll_fn(move |context| told.poll_recv(context))
        .map(|event| Ok::<_, Infallible>(sse::Event::default().data(event)));
    Ok(Sse::new(events).into_response())
}

#[utoipa::path(
    post,
    path = "/ai/parse-event-image",
    tag = "ai",
    operation_id = "parse_event_image_ai_parse_event_image_post",
    summary = "Parse Event Image"
)]
pub async fn parse_event_image(
    State(state): State<AppState>,
    ClientIp(client_ip): ClientIp,
    query: QueryParams,
    request: Request,
) -> Result<Response, ApiError> {
    read_form::<EventForm>(state, &client_ip, &query, request).await
}

#[utoipa::path(
    post,
    path = "/ai/parse-position-image",
    tag = "ai",
    operation_id = "parse_position_image_ai_parse_position_image_post",
    summary = "Parse Position Image"
)]
pub async fn parse_position_image(
    State(state): State<AppState>,
    ClientIp(client_ip): ClientIp,
    query: QueryParams,
    request: Request,
) -> Result<Response, ApiError> {
    read_form::<PositionForm>(state, &client_ip, &query, request).await
}

#[cfg(test)]
mod tests;
