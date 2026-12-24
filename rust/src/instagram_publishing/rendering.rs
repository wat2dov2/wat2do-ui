//! Carousel slide rasterization (`rendering.py`).
//!
//! Slides are HTML templates in the frontend
//! (`src/features/admin/components/instagram/slides`), drawn by the website's
//! render route (`INSTAGRAM_SLIDE_RENDER_URL`). At publish time this posts
//! each slide's live event data there and stores the JPEG it returns in media
//! storage; nothing is drawn before then.

use std::time::Duration;

use anyhow::{Result, anyhow, bail};
use futures_util::StreamExt;
use serde_json::{Value, json};

use crate::api::json::httpx_json;
use crate::api::routes::instagram_publishing::positions::PositionPost;
use crate::constants::BUCKET_EVENT_IMAGES;
use crate::settings::Settings;
use crate::storage::Storage;

const MAX_RENDERED_IMAGE_BYTES: usize = 15 * 1024 * 1024;
/// Tries a slide this many times when the route fails on its side (a 5xx, or no answer):
/// the route fetches each poster from media storage, and one connect timeout there
/// failed uwo's whole carousel (2026-12-01).
const RENDER_ATTEMPTS: usize = 3;
const RENDER_RETRY_DELAY: Duration = Duration::from_secs(3);
/// A drawn slide: where it is stored.
#[derive(Debug)]
pub struct Rendered {
    pub url: String,
}

/// The render route and the storage its slides go to.
pub struct Renderer<'a> {
    url: String,
    secret: String,
    timeout: Duration,
    retry_delay: Duration,
    storage: &'a Storage,
}

impl<'a> Renderer<'a> {
    pub fn new(settings: &Settings, storage: &'a Storage) -> Self {
        Self {
            url: settings.instagram_slide_render_url.clone(),
            secret: settings.instagram_slide_render_secret.clone(),
            timeout: Duration::from_secs_f64(settings.instagram_slide_render_timeout_seconds),
            retry_delay: RENDER_RETRY_DELAY,
            storage,
        }
    }

    /// `render_event_asset`: one event's slide.
    pub async fn event(&self, event: &Value) -> Result<Rendered> {
        self.upload(json!({"kind": "event", "event": event, "school": event.get("school")}))
            .await
    }

    /// `render_cover_asset`: the cover, compiled from the carousel's events.
    pub async fn cover(
        &self,
        events: &[Value],
        school: &str,
        body: &str,
        local_date: &str,
        new_event_count: i64,
        batch_kind: &str,
    ) -> Result<Rendered> {
        if events.is_empty() {
            bail!("at least one event is required to render a cover");
        }
        self.upload(json!({
            "kind": "cover",
            "batch_kind": batch_kind,
            "events": events,
            "school": school,
            "body": body,
            "local_date": local_date,
            "new_event_count": new_event_count,
        }))
        .await
    }

    /// `render_outro_asset`: the slide after the events, listing the window's
    /// other events.
    pub async fn outro(
        &self,
        events: &[Value],
        school: &str,
        batch_kind: &str,
    ) -> Result<Rendered> {
        self.upload(json!({
            "kind": "outro",
            "batch_kind": batch_kind,
            "events": events,
            "school": school,
        }))
        .await
    }

    /// The very last slide: the clubs recruiting in the window, a card per post.
    pub async fn positions(&self, posts: &[PositionPost], school: &str) -> Result<Rendered> {
        self.upload(json!({"kind": "positions", "posts": posts, "school": school}))
            .await
    }

    async fn upload(&self, slide: Value) -> Result<Rendered> {
        let jpeg = self.render(&slide).await?;
        let url = self
            .storage
            .upload(BUCKET_EVENT_IMAGES, jpeg, "image/jpeg")
            .await?;
        Ok(Rendered { url })
    }

    /// `_render`: the JPEG the route draws for `slide`.
    async fn render(&self, slide: &Value) -> Result<Vec<u8>> {
        if self.url.is_empty() {
            bail!("Instagram slide renderer URL is not configured");
        }
        let client = wreq::Client::builder()
            .timeout(self.timeout)
            .redirect(wreq::redirect::Policy::none())
            .gzip(false)
            .deflate(false)
            .brotli(false)
            .build()?;
        let mut attempt = 1;
        let response = loop {
            let mut request = client
                .post(&self.url)
                .header("Accept", "image/jpeg")
                .header("Content-Type", "application/json")
                .body(httpx_json(slide));
            if !self.secret.is_empty() {
                request = request.bearer_auth(&self.secret);
            }
            let failure = match request.send().await {
                Ok(response) if !response.status().is_server_error() => break response,
                Ok(response) => status_error(response.status().as_u16(), &self.url, None),
                Err(error) => error.without_uri().to_string(),
            };
            if attempt >= RENDER_ATTEMPTS {
                bail!(failure);
            }
            attempt += 1;
            tokio::time::sleep(self.retry_delay).await;
        };
        let status = response.status();
        if !status.is_success() {
            let location = response
                .headers()
                .get("location")
                .and_then(|value| value.to_str().ok())
                .map(str::to_owned);
            bail!(status_error(
                status.as_u16(),
                &self.url,
                location.as_deref()
            ));
        }
        let content_type = response
            .headers()
            .get("content-type")
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .to_lowercase();
        if !content_type.starts_with("image/jpeg") {
            bail!("Instagram slide renderer did not return a JPEG");
        }
        let mut payload = Vec::new();
        let mut chunks = response.bytes_stream();
        while let Some(chunk) = chunks.next().await {
            payload.extend_from_slice(&chunk.map_err(|error| anyhow!("{}", error.without_uri()))?);
            if payload.len() > MAX_RENDERED_IMAGE_BYTES {
                bail!("Instagram slide renderer returned an oversized image");
            }
        }
        if payload.is_empty() {
            bail!("Instagram slide renderer returned an empty image");
        }
        Ok(payload)
    }
}

/// httpx's `raise_for_status` message for a response that is not a success.
fn status_error(status: u16, url: &str, location: Option<&str>) -> String {
    let kind = match status {
        100..=199 => "Informational response",
        300..=399 => "Redirect response",
        400..=499 => "Client error",
        _ => "Server error",
    };
    let reason = wreq::StatusCode::from_u16(status)
        .ok()
        .and_then(|code| code.canonical_reason())
        .unwrap_or("");
    let mut message = format!("{kind} '{status} {reason}' for url '{url}'");
    if let (300..=399, Some(location)) = (status, location) {
        message.push_str(&format!("\nRedirect location: '{location}'"));
    }
    message.push_str(&format!(
        "\nFor more information check: https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/{status}"
    ));
    message
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::instagram_publishing::fake_http::serve;
    use crate::storage::recording;

    fn event(id: i64) -> Value {
        json!({
            "id": id,
            "title": format!("Campus Event {id}"),
            "description": "An evening of games.\nBring a friend!",
            "category": "Games & Recreation",
            "club": "Wat2Do Club",
            "location": "Student Life Centre",
            "school": "uwaterloo",
            "price": 5.0,
            "dtstart_utc": "2026-07-25T23:30:00+00:00",
            "tz": "America/Toronto",
        })
    }

    fn renderer<'a>(url: &str, storage: &'a Storage) -> Renderer<'a> {
        Renderer {
            url: url.to_owned(),
            secret: "shared-secret".into(),
            timeout: Duration::from_secs(5),
            retry_delay: Duration::ZERO,
            storage,
        }
    }

    #[tokio::test]
    async fn slides_post_live_event_data_and_store_the_jpeg() {
        // test_render_event_asset_posts_the_event_and_uploads_the_jpeg and
        // test_render_cover_asset_posts_every_slide_event_and_the_body
        let jpeg = image::RgbImage::new(4, 4);
        let mut bytes = Vec::new();
        image::DynamicImage::ImageRgb8(jpeg)
            .write_to(
                &mut std::io::Cursor::new(&mut bytes),
                image::ImageFormat::Jpeg,
            )
            .unwrap();
        let rendered = bytes.clone();
        let site = serve(move |_| (200, "image/jpeg", rendered.clone())).await;
        let (storage, uploads) = recording::storage("media", "https://media.test");
        let renderer = renderer(&format!("{}/render", site.url), &storage);

        let slide = renderer.event(&event(1)).await.unwrap();
        let url = &slide.url;
        assert!(url.starts_with("https://media.test/event-images/") && url.ends_with(".jpg"));
        renderer
            .cover(
                &[event(1), event(2)],
                "uwaterloo",
                "This week",
                "2026-07-25",
                4,
                "events",
            )
            .await
            .unwrap();

        let requests = site.recorded();
        assert_eq!(requests[0].target, "/render");
        assert_eq!(
            requests[0].header("authorization"),
            Some("Bearer shared-secret")
        );
        assert_eq!(requests[0].header("accept"), Some("image/jpeg"));
        // httpx's compact JSON, floats as Python writes them.
        assert_eq!(
            requests[0].text(),
            "{\"kind\":\"event\",\"event\":{\"id\":1,\"title\":\"Campus Event 1\",\"description\":\"An evening of games.\\nBring a friend!\",\"category\":\"Games & Recreation\",\"club\":\"Wat2Do Club\",\"location\":\"Student Life Centre\",\"school\":\"uwaterloo\",\"price\":5.0,\"dtstart_utc\":\"2026-07-25T23:30:00+00:00\",\"tz\":\"America/Toronto\"},\"school\":\"uwaterloo\"}"
        );
        let cover = requests[1].json();
        assert_eq!(cover["kind"], "cover");
        assert_eq!(cover["events"][1]["id"], 2);
        assert_eq!(cover["body"], "This week");
        assert_eq!(cover["new_event_count"], 4);
        // Each slide is stored with the thumbnail every event image gets.
        let uploads = uploads.0.lock().unwrap();
        assert_eq!(uploads.len(), 4);
        assert_eq!(uploads[1].body, bytes);
        assert_eq!(uploads[1].header("content-type"), Some("image/jpeg"));
    }

    #[tokio::test]
    async fn outros_positions_and_employer_covers_name_their_kind() {
        // test_employer_cover_passes_its_kind_to_the_shared_renderer and
        // test_render_outro_asset_posts_the_other_events_even_when_there_are_none
        let site = serve(|_| (200, "image/jpeg", vec![0xff, 0xd8])).await;
        let (storage, _) = recording::storage("media", "https://media.test");
        let renderer = renderer(&site.url, &storage);
        // The recording storage cannot thumbnail these bytes; the request is what matters.
        let _ = renderer.outro(&[], "uwaterloo", "events").await;
        let _ = renderer
            .outro(&[event(3)], "uwaterloo", "employers_on_campus")
            .await;
        let _ = renderer
            .cover(&[event(1)], "uwaterloo", "", "", 0, "employers_on_campus")
            .await;
        let post = PositionPost {
            club: "Robotics".into(),
            ig_handle: None,
            roles: vec!["VP Finance".into(), "Webmaster".into()],
            deadline: chrono::NaiveDate::from_ymd_opt(2027, 1, 5),
            source_image_url: Some("https://media.test/a.jpg".into()),
        };
        let _ = renderer.positions(&[post], "uwaterloo").await;
        let requests = site.recorded();
        assert_eq!(
            requests[3].text(),
            r#"{"kind":"positions","posts":[{"club":"Robotics","ig_handle":null,"roles":["VP Finance","Webmaster"],"deadline":"2027-01-05","source_image_url":"https://media.test/a.jpg"}],"school":"uwaterloo"}"#
        );
        assert_eq!(
            requests[0].text(),
            r#"{"kind":"outro","batch_kind":"events","events":[],"school":"uwaterloo"}"#
        );
        assert_eq!(requests[1].json()["events"][0]["id"], 3);
        assert_eq!(requests[1].json()["batch_kind"], "employers_on_campus");
        assert_eq!(requests[2].json()["batch_kind"], "employers_on_campus");
    }

    #[tokio::test]
    async fn a_server_error_is_tried_again() {
        let calls = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let seen = calls.clone();
        let site = serve(move |_| {
            if seen.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 {
                (500, "text/plain", b"fetch failed".to_vec())
            } else {
                (200, "image/jpeg", vec![0xff, 0xd8])
            }
        })
        .await;
        let (storage, _) = recording::storage("media", "https://media.test");
        let jpeg = renderer(&site.url, &storage)
            .render(&event(1))
            .await
            .unwrap();
        assert_eq!(jpeg, vec![0xff, 0xd8]);
        assert_eq!(site.recorded().len(), 2);
    }

    #[tokio::test]
    async fn bad_renders_fail_with_python_messages() {
        // test_render_rejects_a_non_jpeg_response, test_render_requires_a_configured_renderer
        // and test_render_cover_asset_requires_at_least_one_event
        let (storage, _) = recording::storage("media", "https://media.test");
        let html = serve(|_| (200, "text/html", b"<html>".to_vec())).await;
        assert_eq!(
            renderer(&html.url, &storage)
                .event(&event(1))
                .await
                .unwrap_err()
                .to_string(),
            "Instagram slide renderer did not return a JPEG"
        );
        assert_eq!(
            renderer("", &storage)
                .event(&event(1))
                .await
                .unwrap_err()
                .to_string(),
            "Instagram slide renderer URL is not configured"
        );
        assert_eq!(
            renderer(&html.url, &storage)
                .cover(&[], "uwaterloo", "", "", 0, "events")
                .await
                .unwrap_err()
                .to_string(),
            "at least one event is required to render a cover"
        );
        let empty = serve(|_| (200, "image/jpeg", Vec::new())).await;
        assert_eq!(
            renderer(&empty.url, &storage)
                .event(&event(1))
                .await
                .unwrap_err()
                .to_string(),
            "Instagram slide renderer returned an empty image"
        );
        let down = serve(|_| (503, "text/plain", b"busy".to_vec())).await;
        let url = format!("{}/api/render", down.url);
        assert_eq!(
            renderer(&url, &storage)
                .event(&event(1))
                .await
                .unwrap_err()
                .to_string(),
            format!(
                "Server error '503 Service Unavailable' for url '{url}'\n\
                 For more information check: https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/503"
            )
        );
    }
}
