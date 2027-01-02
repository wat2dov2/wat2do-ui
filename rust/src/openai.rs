//! A picture read by OpenAI's chat API, line by line as the model writes them.
//! A request that could not be answered is sent again the way OpenAI's own
//! Python library does.

use std::sync::LazyLock;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use base64::Engine;
use bytes::Bytes;
use futures_util::stream::BoxStream;
use futures_util::{StreamExt, TryStreamExt};
use serde_json::{Value, json};

use crate::controlbox::POSTER_READING;

const CHAT_COMPLETIONS_URL: &str = "https://api.openai.com/v1/chat/completions";
/// The library's defaults: two retries, 0.5 s doubling to at most 8 s.
const MAX_RETRIES: u32 = 2;
const INITIAL_RETRY_DELAY: f64 = 0.5;
const MAX_RETRY_DELAY: f64 = 8.0;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);

/// One client for every poster, so that the next one finds the connection open.
static CLIENT: LazyLock<wreq::Client> = LazyLock::new(|| {
    wreq::Client::builder()
        .timeout(Duration::from_secs(POSTER_READING.answer_timeout_seconds))
        .connect_timeout(CONNECT_TIMEOUT)
        .build()
        .expect("the OpenAI client builds")
});

/// A picture as the model is given it.
pub struct Picture<'a> {
    pub data: &'a [u8],
    pub content_type: &'a str,
}

fn question(model: &str, prompt: &str, picture: &Picture) -> Value {
    let url = format!(
        "data:{};base64,{}",
        picture.content_type,
        base64::engine::general_purpose::STANDARD.encode(picture.data)
    );
    json!({
        "model": model,
        "stream": true,
        "reasoning_effort": POSTER_READING.reasoning_effort,
        "service_tier": POSTER_READING.service_tier,
        "messages": [
            {"role": "system", "content": prompt},
            {"role": "user", "content": [{"type": "image_url", "image_url": {"url": url}}]},
        ],
    })
}

/// The server's `x-should-retry`, else timeouts, conflicts, rate limits and
/// server errors.
fn should_retry(status: u16, should_retry_header: Option<&str>) -> bool {
    match should_retry_header {
        Some("true") => true,
        Some("false") => false,
        _ => matches!(status, 408 | 409 | 429) || status >= 500,
    }
}

/// `retry-after-ms`, else `retry-after`, in seconds.
fn retry_after(headers: &wreq::header::HeaderMap) -> Option<f64> {
    let header = |name: &str| {
        headers
            .get(name)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.trim().parse::<f64>().ok())
    };
    header("retry-after-ms")
        .map(|milliseconds| milliseconds / 1000.0)
        .or_else(|| header("retry-after"))
}

/// A server's wait of up to a minute, else exponential backoff with up to 25%
/// jitter.
fn retry_delay(retries_done: u32, server_wait: Option<f64>) -> Duration {
    if let Some(wait) = server_wait.filter(|wait| *wait > 0.0 && *wait <= 60.0) {
        return Duration::from_secs_f64(wait);
    }
    let sleep = (INITIAL_RETRY_DELAY * 2f64.powi(retries_done as i32)).min(MAX_RETRY_DELAY);
    let jitter = 1.0 - 0.25 * fastrand::f64();
    Duration::from_secs_f64((sleep * jitter).max(0.0))
}

/// The lines the model answers with, each once it is whole.
pub struct Lines {
    bytes: BoxStream<'static, wreq::Result<Bytes>>,
    answer: Answer,
}

impl Lines {
    /// The next line, or none once the answer is complete. An answer that was
    /// cut off is an error.
    pub async fn next(&mut self) -> Result<Option<String>> {
        loop {
            if let Some(line) = self.answer.take_line() {
                return Ok(Some(line));
            }
            if self.answer.complete {
                return Ok(None);
            }
            match self.bytes.try_next().await.context("OpenAI reply")? {
                Some(bytes) => self.answer.push(&bytes)?,
                None => bail!("OpenAI's reply was cut off"),
            }
        }
    }
}

/// An answer on its way: the server-sent events received, and the text they
/// carried that is not handed over yet.
#[derive(Default)]
struct Answer {
    received: Vec<u8>,
    text: String,
    complete: bool,
}

impl Answer {
    fn push(&mut self, bytes: &[u8]) -> Result<()> {
        self.received.extend_from_slice(bytes);
        while let Some(end) = self.received.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = self.received.drain(..=end).collect();
            let Some(data) = line.strip_prefix(b"data: ") else {
                continue;
            };
            if data.trim_ascii() == b"[DONE]" {
                self.complete = true;
                return Ok(());
            }
            let event: Value = serde_json::from_slice(data).context("OpenAI reply")?;
            if !event["error"].is_null() {
                bail!("OpenAI stopped its reply");
            }
            self.text.push_str(
                event["choices"][0]["delta"]["content"]
                    .as_str()
                    .unwrap_or(""),
            );
        }
        Ok(())
    }

    fn take_line(&mut self) -> Option<String> {
        let line = match self.text.find('\n') {
            Some(end) => self.text.drain(..=end).collect(),
            None if self.complete && !self.text.is_empty() => std::mem::take(&mut self.text),
            None => return None,
        };
        Some(line)
    }
}

/// Asks `model` about `picture`. Nothing of the input is in an error.
pub async fn read_picture(
    api_key: &str,
    model: &str,
    prompt: &str,
    picture: &Picture<'_>,
) -> Result<Lines> {
    if api_key.is_empty() {
        bail!("there is no OpenAI key");
    }
    let body = question(model, prompt, picture);
    let mut retries_done = 0;
    loop {
        let sent = CLIENT
            .post(CHAT_COMPLETIONS_URL)
            .bearer_auth(api_key)
            .json(&body)
            .send()
            .await;
        let (failure, wait) = match sent {
            Ok(response) if response.status().is_success() => {
                return Ok(Lines {
                    bytes: response.bytes_stream().boxed(),
                    answer: Answer::default(),
                });
            }
            Ok(response) => {
                let status = response.status().as_u16();
                let header = response.headers().get("x-should-retry");
                let failure = anyhow::anyhow!("OpenAI answered {status}");
                if !should_retry(status, header.and_then(|value| value.to_str().ok())) {
                    return Err(failure);
                }
                (failure, retry_after(response.headers()))
            }
            // A request that ran out of time is not sent again: somebody is waiting.
            Err(error) if error.is_connect() => (error.into(), None),
            Err(error) => return Err(error.into()),
        };
        if retries_done == MAX_RETRIES {
            return Err(failure);
        }
        tokio::time::sleep(retry_delay(retries_done, wait)).await;
        retries_done += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What `chunks` of a reply hand over as lines, and whether it is complete.
    fn lines(chunks: &[&[u8]]) -> (Vec<String>, bool) {
        let mut answer = Answer::default();
        let mut lines = Vec::new();
        for chunk in chunks {
            answer.push(chunk).unwrap();
            lines.extend(std::iter::from_fn(|| answer.take_line()));
        }
        (lines, answer.complete)
    }

    fn event(text: &str) -> String {
        format!(
            "data: {}\n\n",
            json!({"choices": [{"delta": {"content": text}}]})
        )
    }

    #[test]
    fn the_picture_is_asked_about_with_our_settings() {
        let picture = Picture {
            data: b"img",
            content_type: "image/png",
        };
        let asked = question("a-model", "Read it.", &picture);
        assert_eq!(asked["model"], "a-model");
        assert_eq!(asked["stream"], true);
        assert_eq!(asked["reasoning_effort"], POSTER_READING.reasoning_effort);
        assert_eq!(asked["service_tier"], POSTER_READING.service_tier);
        assert_eq!(
            asked["messages"],
            json!([
                {"role": "system", "content": "Read it."},
                {"role": "user", "content": [
                    {"type": "image_url", "image_url": {"url": "data:image/png;base64,aW1n"}},
                ]},
            ])
        );
    }

    #[test]
    fn each_line_is_handed_over_once_it_is_whole() {
        let whole = [event("{\"a\""), event(": 1}\n{\"b\": \"é"), event("\"}")].concat();
        let done = "data: [DONE]\n\n";
        let first = "{\"a\": 1}\n".to_owned();
        assert_eq!(lines(&[whole.as_bytes()]), (vec![first.clone()], false));
        let both = vec![first, "{\"b\": \"é\"}".to_owned()];
        assert_eq!(
            lines(&[whole.as_bytes(), done.as_bytes()]),
            (both.clone(), true)
        );
        // However the connection cuts it, in the middle of a letter too.
        let bytes: Vec<&[u8]> = [whole.as_bytes(), done.as_bytes()]
            .into_iter()
            .flat_map(|part| part.chunks(1))
            .collect();
        assert_eq!(lines(&bytes), (both, true));
    }

    #[test]
    fn what_is_no_text_is_passed_over_and_an_error_ends_the_reply() {
        let other = concat!(
            ": keep-alive\n\n",
            "data: {\"choices\": [{\"delta\": {\"role\": \"assistant\"}}]}\n\n",
            "data: {\"choices\": [], \"usage\": {}}\n\n",
        );
        assert_eq!(lines(&[other.as_bytes()]), (Vec::new(), false));
        let error = b"data: {\"error\": {\"message\": \"overloaded\"}}\n\n";
        assert!(Answer::default().push(error).is_err());
    }

    #[tokio::test]
    async fn no_key_means_no_call() {
        let picture = Picture {
            data: b"",
            content_type: "image/png",
        };
        assert!(read_picture("", "m", "p", &picture).await.is_err());
    }

    #[test]
    fn retries_follow_the_library() {
        assert!(should_retry(429, None));
        assert!(should_retry(500, None));
        assert!(should_retry(408, None));
        assert!(should_retry(409, None));
        assert!(!should_retry(400, None));
        assert!(!should_retry(500, Some("false")));
        assert!(should_retry(400, Some("true")));
        assert_eq!(retry_delay(0, Some(2.5)), Duration::from_secs_f64(2.5));
        // A server wait over a minute is ignored for the backoff.
        assert!(retry_delay(0, Some(120.0)) <= Duration::from_millis(500));
        let second = retry_delay(1, None);
        assert!(second >= Duration::from_millis(750) && second <= Duration::from_secs(1));
        assert!(retry_delay(10, None) <= Duration::from_secs(8));
    }
}
