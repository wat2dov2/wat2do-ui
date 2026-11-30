//! The assembled application: Starlette routing behaviour on Rust routes,
//! and the proxy to a stand-in Python app on loopback.

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::extract::Request;
use axum::http::{HeaderMap, Method, StatusCode, header};
use axum::response::IntoResponse;
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;

use super::client_ip::Peer;
use super::proxy::{NotServedByRust, Upstream};
use super::{AppState, router};
use crate::settings::{Settings, test_settings};

fn settings() -> &'static Settings {
    Box::leak(Box::new(test_settings(&[(
        "CORS_ORIGINS",
        r#"["https://wat2do.io"]"#,
    )])))
}

fn state(upstream: Option<Arc<Upstream>>) -> AppState {
    let db = crate::db::connect_lazy(
        "postgres://localhost:1/none".parse().unwrap(),
        1,
        Duration::from_secs(1),
        Duration::from_secs(1),
        false,
    );
    AppState::new(settings(), db, upstream).unwrap()
}

struct Reply {
    status: StatusCode,
    headers: HeaderMap,
    body: Vec<u8>,
    rust: bool,
}

async fn send(state: AppState, request: Request<Body>, peer: &str) -> Reply {
    let mut request = request;
    request.extensions_mut().insert(Peer(peer.to_owned()));
    let app = super::app(router(state));
    let response = app.oneshot(request).await.unwrap();
    let rust = response.extensions().get::<NotServedByRust>().is_none();
    let status = response.status();
    let headers = response.headers().clone();
    let body = response
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes()
        .to_vec();
    Reply {
        status,
        headers,
        body,
        rust,
    }
}

fn get(path: &str) -> Request<Body> {
    Request::builder()
        .uri(path)
        .header(header::HOST, "testserver")
        .body(Body::empty())
        .unwrap()
}

#[tokio::test]
async fn health_is_ok_without_python_and_carries_the_api_headers() {
    let reply = send(state(None), get("/health"), "testclient").await;
    assert_eq!(reply.status, StatusCode::OK);
    assert_eq!(
        serde_json::from_slice::<Value>(&reply.body).unwrap(),
        json!({"status": "ok"})
    );
    assert_eq!(reply.headers[header::CONTENT_TYPE], "application/json");
    assert_eq!(reply.headers["x-content-type-options"], "nosniff");
    assert_eq!(reply.headers[header::VARY], "Origin");
    assert!(reply.headers.get("strict-transport-security").is_none());
}

#[tokio::test]
async fn health_fails_until_python_answers() {
    let upstream = Arc::new(Upstream::new(9, Duration::from_secs(1)));
    let reply = send(state(Some(upstream.clone())), get("/health"), "127.0.0.1").await;
    assert_eq!(reply.status, StatusCode::SERVICE_UNAVAILABLE);
    upstream.set_ready();
    // Ready once, but nothing listens on port 9 now: still unhealthy.
    let reply = send(state(Some(upstream)), get("/health"), "127.0.0.1").await;
    assert_eq!(reply.status, StatusCode::SERVICE_UNAVAILABLE);
}

#[tokio::test]
async fn wrong_methods_and_head_get_starlettes_405() {
    for method in [Method::POST, Method::HEAD, Method::OPTIONS, Method::DELETE] {
        let request = Request::builder()
            .method(method.clone())
            .uri("/health")
            .body(Body::empty())
            .unwrap();
        let reply = send(state(None), request, "testclient").await;
        assert_eq!(reply.status, StatusCode::METHOD_NOT_ALLOWED, "{method}");
        assert_eq!(reply.headers[header::ALLOW], "GET");
        assert_eq!(reply.headers[header::CONTENT_TYPE], "application/json");
        if method == Method::HEAD {
            // A HEAD response has no body but keeps the JSON's length, as Starlette's does.
            assert!(reply.body.is_empty());
            assert_eq!(reply.headers[header::CONTENT_LENGTH], "31");
        } else {
            assert_eq!(reply.body, br#"{"detail":"Method Not Allowed"}"#);
        }
        assert_eq!(reply.headers["x-frame-options"], "SAMEORIGIN");
    }
}

#[tokio::test]
async fn trailing_slash_redirects_like_starlette() {
    let reply = send(state(None), get("/health/?x=1&y=%20"), "testclient").await;
    assert_eq!(reply.status, StatusCode::TEMPORARY_REDIRECT);
    assert_eq!(
        reply.headers[header::LOCATION],
        "http://testserver/health?x=1&y=%20"
    );
    assert!(reply.body.is_empty());
    assert_eq!(reply.headers["x-content-type-options"], "nosniff");

    // Behind the frontend the scheme comes from X-Forwarded-Proto.
    let request = Request::builder()
        .method(Method::POST)
        .uri("/site-banner/")
        .header(header::HOST, "127.0.0.1:8000")
        .header("x-forwarded-proto", "https")
        .body(Body::empty())
        .unwrap();
    let reply = send(state(None), request, "127.0.0.1").await;
    assert_eq!(reply.status, StatusCode::TEMPORARY_REDIRECT);
    assert_eq!(
        reply.headers[header::LOCATION],
        "https://127.0.0.1:8000/site-banner"
    );
}

#[tokio::test]
async fn routes_match_the_decoded_path() {
    let reply = send(state(None), get("/heal%74h"), "testclient").await;
    assert_eq!(reply.status, StatusCode::OK);
    assert!(reply.rust);
}

#[tokio::test]
async fn preflights_for_rust_routes_are_answered_here() {
    let request = Request::builder()
        .method(Method::OPTIONS)
        .uri("/site-banner")
        .header(header::ORIGIN, "https://wat2do.io")
        .header("access-control-request-method", "GET")
        .body(Body::empty())
        .unwrap();
    let reply = send(state(None), request, "testclient").await;
    assert_eq!(reply.status, StatusCode::OK);
    assert_eq!(
        reply.headers[header::ACCESS_CONTROL_ALLOW_ORIGIN],
        "https://wat2do.io"
    );
    // Starlette answers preflights before its security headers middleware and routing.
    assert!(reply.headers.get("content-security-policy").is_none());
    assert!(reply.headers.get(header::ALLOW).is_none());
}

#[tokio::test]
async fn other_paths_are_not_served_by_rust() {
    let reply = send(state(None), get("/python-only/"), "testclient").await;
    assert!(!reply.rust);
}

#[test]
fn committed_openapi_fragment_is_current() {
    let committed = include_str!("../../../backend/core/rust_openapi.json");
    assert_eq!(
        super::openapi_json().unwrap(),
        committed,
        "backend/core/rust_openapi.json is stale: run \
         `cargo run --bin wat2do-api -- openapi > ../backend/core/rust_openapi.json` in rust/"
    );
}

/// A stand-in for the Python app: echoes what it received.
async fn start_python() -> u16 {
    let app = axum::Router::new().fallback(|request: Request| async move {
        let (parts, body) = request.into_parts();
        let bytes = body.collect().await.unwrap().to_bytes();
        let headers: Vec<(String, String)> = parts
            .headers
            .iter()
            .map(|(name, value)| {
                (
                    name.to_string(),
                    value.to_str().unwrap_or_default().to_owned(),
                )
            })
            .collect();
        let echo = json!({
            "method": parts.method.as_str(),
            "uri": parts.uri.to_string(),
            "headers": headers,
            "body_length": bytes.len(),
            "body_sum": bytes.iter().map(|byte| u64::from(*byte)).sum::<u64>(),
        });
        let mut response = (StatusCode::IM_A_TEAPOT, axum::Json(echo)).into_response();
        response
            .headers_mut()
            .append(header::SET_COOKIE, "a=1; Path=/".parse().unwrap());
        response
            .headers_mut()
            .append(header::SET_COOKIE, "b=2; HttpOnly".parse().unwrap());
        response
            .headers_mut()
            .insert(header::LOCATION, "/elsewhere".parse().unwrap());
        response
    });
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
        .await
        .unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    port
}

fn echoed_header(echo: &Value, name: &str) -> Vec<String> {
    echo["headers"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|pair| pair[0] == name)
        .map(|pair| pair[1].as_str().unwrap().to_owned())
        .collect()
}

#[tokio::test]
async fn proxied_requests_and_responses_pass_through_untouched() {
    let port = start_python().await;
    let upstream = Arc::new(Upstream::new(port, Duration::from_secs(5)));
    let upload: Vec<u8> = (0..5 * 1024 * 1024)
        .map(|index| (index % 251) as u8)
        .collect();
    let expected_sum: u64 = upload.iter().map(|byte| u64::from(*byte)).sum();
    let request = Request::builder()
        .method(Method::POST)
        .uri("/uploads/image?school=uwaterloo&a=%2F")
        .header(header::HOST, "127.0.0.1:8000")
        .header(header::CONTENT_TYPE, "multipart/form-data; boundary=x")
        .header(header::COOKIE, "refresh=abc; other=1")
        .header(header::AUTHORIZATION, "Bearer token")
        .header("x-forwarded-for", "203.0.113.9, 130.176.1.1")
        .header("x-forwarded-proto", "https")
        .header("x-wat2do-viewer-ip", "203.0.113.9")
        .header(header::CONNECTION, "keep-alive")
        .body(Body::from(upload))
        .unwrap();
    let reply = send(state(Some(upstream)), request, "127.0.0.1").await;
    assert_eq!(reply.status, StatusCode::IM_A_TEAPOT);
    let cookies: Vec<_> = reply.headers.get_all(header::SET_COOKIE).iter().collect();
    assert_eq!(cookies, ["a=1; Path=/", "b=2; HttpOnly"]);
    assert_eq!(reply.headers[header::LOCATION], "/elsewhere");
    // Proxied responses get no Rust headers but compression's Vary; Python adds its own.
    assert!(reply.headers.get("x-content-type-options").is_none());
    assert_eq!(reply.headers[header::VARY], "accept-encoding");
    let echo: Value = serde_json::from_slice(&reply.body).unwrap();
    assert_eq!(echo["method"], "POST");
    assert_eq!(echo["uri"], "/uploads/image?school=uwaterloo&a=%2F");
    assert_eq!(echo["body_length"], 5 * 1024 * 1024);
    assert_eq!(echo["body_sum"], expected_sum);
    assert_eq!(echoed_header(&echo, "host"), ["127.0.0.1:8000"]);
    assert_eq!(echoed_header(&echo, "cookie"), ["refresh=abc; other=1"]);
    assert_eq!(echoed_header(&echo, "authorization"), ["Bearer token"]);
    assert_eq!(
        echoed_header(&echo, "x-forwarded-for"),
        ["203.0.113.9, 130.176.1.1"]
    );
    assert_eq!(echoed_header(&echo, "x-forwarded-proto"), ["https"]);
    assert_eq!(echoed_header(&echo, "x-wat2do-viewer-ip"), ["203.0.113.9"]);
}

#[tokio::test]
async fn untrusted_peers_are_presented_to_python_as_the_client() {
    let port = start_python().await;
    let upstream = Arc::new(Upstream::new(port, Duration::from_secs(5)));
    let request = Request::builder()
        .uri("/python-only/?x=%20")
        .header("x-forwarded-for", "1.2.3.4")
        .header("x-forwarded-proto", "https")
        .body(Body::empty())
        .unwrap();
    let reply = send(state(Some(upstream)), request, "172.17.0.5").await;
    let echo: Value = serde_json::from_slice(&reply.body).unwrap();
    assert_eq!(echo["uri"], "/python-only/?x=%20");
    // uvicorn on loopback trusts these headers, so they now say what it saw before.
    assert_eq!(echoed_header(&echo, "x-forwarded-for"), ["172.17.0.5"]);
    assert!(echoed_header(&echo, "x-forwarded-proto").is_empty());
}

#[tokio::test]
async fn an_unreachable_python_app_is_a_502() {
    let upstream = Arc::new(Upstream::new(9, Duration::from_secs(1)));
    let reply = send(state(Some(upstream)), get("/python-only/"), "127.0.0.1").await;
    assert_eq!(reply.status, StatusCode::BAD_GATEWAY);
}

fn request(method: Method, path: &str, body: Option<Value>) -> Request<Body> {
    let builder = Request::builder()
        .method(method)
        .uri(path)
        .header(header::HOST, "testserver");
    match body {
        Some(json) => builder
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json.to_string()))
            .unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    }
}

#[tokio::test]
async fn event_routes_need_a_signed_in_user_before_anything_else() {
    // tests/routers/test_events.py, test_going_events.py, test_v1_saved_events.py,
    // test_reports.py, test_calendar.py: anonymous callers get 401 (no database needed).
    let occurrence_body = json!({"title": "Test", "location": "Here", "club_id": 7});
    for (method, path, body) in [
        (Method::POST, "/events/", Some(occurrence_body.clone())),
        (Method::GET, "/events/admin", None),
        (Method::PATCH, "/events/1", Some(json!({"title": "x"}))),
        (Method::DELETE, "/events/1", None),
        (Method::GET, "/going-events/", None),
        (
            Method::PUT,
            "/going-events/42",
            Some(json!({"occurrence_ids": []})),
        ),
        (Method::DELETE, "/going-events/42", None),
        (Method::GET, "/v1/saved-events/", None),
        (Method::PUT, "/v1/saved-events/42", None),
        (Method::GET, "/reports/", None),
        (
            Method::PATCH,
            "/reports/x",
            Some(json!({"status": "resolved"})),
        ),
        (Method::GET, "/calendar/token", None),
        (Method::POST, "/calendar/token/regenerate", None),
    ] {
        let reply = send(
            state(None),
            request(method.clone(), path, body),
            "testclient",
        )
        .await;
        assert_eq!(reply.status, StatusCode::UNAUTHORIZED, "{method} {path}");
        assert_eq!(reply.headers[header::WWW_AUTHENTICATE], "Bearer");
        assert!(reply.rust, "{method} {path}");
    }
}

#[tokio::test]
async fn event_routes_validate_parameters_like_fastapi() {
    // test_get_event_stats_requires_school
    let reply = send(state(None), get("/events/stats"), "testclient").await;
    assert_eq!(reply.status, StatusCode::UNPROCESSABLE_ENTITY);
    // Only a school's stats may be kept by a cache, never an error.
    assert!(reply.headers.get(header::CACHE_CONTROL).is_none());
    assert_eq!(
        serde_json::from_slice::<Value>(&reply.body).unwrap(),
        json!({"detail": [{"type": "missing", "loc": ["query", "school"], "msg": "Field required", "input": null}]})
    );
    // A refused read of the public catalog is never kept either.
    for path in ["/events/abc", "/clubs/abc", "/positions/abc"] {
        let reply = send(state(None), get(path), "testclient").await;
        assert_eq!(reply.status, StatusCode::UNPROCESSABLE_ENTITY, "{path}");
        assert!(reply.headers.get(header::CACHE_CONTROL).is_none(), "{path}");
    }
    let reply = send(
        state(None),
        get("/events/?page_size=0&sort_order=up"),
        "testclient",
    )
    .await;
    let detail = serde_json::from_slice::<Value>(&reply.body).unwrap();
    assert_eq!(detail["detail"][0]["loc"], json!(["query", "page_size"]));
    assert_eq!(detail["detail"][1]["loc"], json!(["query", "sort_order"]));
    // Anonymous interaction batches are validated before anything is recorded.
    let reply = send(
        state(None),
        request(
            Method::POST,
            "/interactions/batch",
            Some(json!({"session_id": "", "interactions": "x"})),
        ),
        "testclient",
    )
    .await;
    assert_eq!(reply.status, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn admin_tools_and_webhooks_refuse_anonymous_callers() {
    // test_outreach_is_admin_only, test_pain_points_are_admin_only,
    // test_event_change_alerts_rejects_other_callers (no database needed).
    let lead = "/outreach/leads/99999999-9999-4999-8999-999999999992";
    let pain_point = "/competitor-pain-points/88888888-8888-4888-8888-888888888881";
    for (method, path, body) in [
        (Method::GET, "/outreach/leads/", None),
        (Method::PATCH, lead, Some(json!({"status": "contacted"}))),
        (Method::GET, "/competitor-pain-points/", None),
        (Method::GET, "/competitor-pain-points/reports", None),
        (Method::GET, "/competitor-pain-points/features", None),
        (Method::PATCH, pain_point, Some(json!({"status": "seen"}))),
        (Method::GET, "/webhooks/automate/logs", None),
        (
            Method::POST,
            "/webhooks/automate",
            Some(json!({"event": "x"})),
        ),
        (Method::POST, "/webhooks/event-change-alerts", None),
    ] {
        let reply = send(
            state(None),
            request(method.clone(), path, body),
            "testclient",
        )
        .await;
        assert_eq!(reply.status, StatusCode::UNAUTHORIZED, "{method} {path}");
        assert_eq!(
            serde_json::from_slice::<Value>(&reply.body).unwrap(),
            json!({"detail": "Not authenticated"}),
            "{method} {path}"
        );
        assert!(reply.rust, "{method} {path}");
    }
    // FastAPI decodes a JSON body before it checks the caller.
    let mut malformed = request(Method::PATCH, lead, None);
    *malformed.body_mut() = Body::from("{");
    malformed
        .headers_mut()
        .insert(header::CONTENT_TYPE, "application/json".parse().unwrap());
    let reply = send(state(None), malformed, "testclient").await;
    assert_eq!(reply.status, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn responses_are_compressed_for_clients_that_accept_it() {
    let mut request = get("/events/?page_size=0&sort_order=up");
    request
        .headers_mut()
        .insert(header::ACCEPT_ENCODING, "gzip".parse().unwrap());
    let reply = send(state(None), request, "testclient").await;
    assert_eq!(reply.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(reply.headers[header::CONTENT_ENCODING], "gzip");
    let plain = send(
        state(None),
        get("/events/?page_size=0&sort_order=up"),
        "testclient",
    )
    .await;
    assert!(plain.headers.get(header::CONTENT_ENCODING).is_none());
}

#[tokio::test]
async fn method_errors_name_fastapis_first_registered_method() {
    // `/reports/` registered POST before GET.
    let reply = send(
        state(None),
        request(Method::PATCH, "/reports/", None),
        "testclient",
    )
    .await;
    assert_eq!(reply.status, StatusCode::METHOD_NOT_ALLOWED);
    assert_eq!(reply.headers[header::ALLOW], "POST");
    let reply = send(
        state(None),
        request(Method::POST, "/going-events/1", None),
        "testclient",
    )
    .await;
    assert_eq!(reply.headers[header::ALLOW], "PUT");
    let reply = send(
        state(None),
        request(Method::HEAD, "/events/", None),
        "testclient",
    )
    .await;
    assert_eq!(reply.headers[header::ALLOW], "GET");
}

#[tokio::test]
async fn calendar_paths_without_the_ics_suffix_go_to_python() {
    let reply = send(state(None), get("/calendar/feed/abc"), "testclient").await;
    assert!(!reply.rust);
    let reply = send(state(None), get("/calendar/feed/.ics"), "testclient").await;
    assert!(!reply.rust);
    // An encoded slash is a second segment, as in Starlette: no Rust route.
    let reply = send(state(None), get("/calendar/feed/a%2Fb.ics"), "testclient").await;
    assert!(!reply.rust);
}

#[tokio::test]
async fn instagram_publishing_and_preference_routes_need_a_signed_in_user() {
    // tests/routers/test_follow_candidates.py, test_instagram_account_stats.py,
    // test_notification_preferences.py: anonymous callers get 401.
    let batch = "/instagram-publishing/batches/00000000-0000-0000-0000-000000000001";
    for (method, path, body) in [
        (Method::GET, "/instagram-publishing/batches/", None),
        (Method::GET, batch, None),
        (
            Method::PATCH,
            batch,
            Some(json!({"version": 1, "event_ids": [1]})),
        ),
        (
            Method::POST,
            "/instagram-publishing/batches/00000000-0000-0000-0000-000000000001/publish",
            Some(json!({"version": 1})),
        ),
        (Method::GET, "/instagram-publishing/songs/", None),
        (
            Method::POST,
            "/instagram-publishing/songs/",
            Some(json!({"query": "sza saturn"})),
        ),
        (
            Method::DELETE,
            "/instagram-publishing/songs/00000000-0000-0000-0000-000000000001",
            None,
        ),
        (Method::GET, "/instagram-publishing/accounts/", None),
        (
            Method::GET,
            "/instagram-publishing/follow-candidates/",
            None,
        ),
        (
            Method::POST,
            "/instagram-publishing/follow-candidates/decisions",
            Some(json!({"decisions": []})),
        ),
        (Method::GET, "/instagram-publishing/follows/", None),
        (Method::GET, "/instagram-publishing/follows/events", None),
        (Method::GET, "/notification-preferences", None),
        (
            Method::PATCH,
            "/notification-preferences",
            Some(json!({"preferences": []})),
        ),
        (Method::GET, "/notifications/", None),
        (
            Method::POST,
            "/notifications/read",
            Some(json!({"notification_ids": []})),
        ),
    ] {
        let reply = send(
            state(None),
            request(method.clone(), path, body),
            "testclient",
        )
        .await;
        assert_eq!(reply.status, StatusCode::UNAUTHORIZED, "{method} {path}");
        assert!(reply.rust, "{method} {path}");
    }
    // FastAPI reads a JSON body before it checks who is asking.
    let mut malformed = request(Method::POST, "/instagram-publishing/songs/", None);
    malformed
        .headers_mut()
        .insert(header::CONTENT_TYPE, "application/json".parse().unwrap());
    *malformed.body_mut() = Body::from("{");
    let reply = send(state(None), malformed, "testclient").await;
    assert_eq!(reply.status, StatusCode::UNPROCESSABLE_ENTITY);
    // `/songs/` registered GET before POST, and Starlette names the first route's methods.
    let reply = send(
        state(None),
        request(Method::PUT, "/instagram-publishing/songs/", None),
        "testclient",
    )
    .await;
    assert_eq!(reply.headers[header::ALLOW], "GET");
}

#[tokio::test]
async fn unsubscribe_pages_need_no_sign_in() {
    // test_unsubscribe_confirmation_posts_token_in_query, for a token we did not sign.
    let reply = send(
        state(None),
        get("/notification-preferences/unsubscribe?token=signed-token"),
        "testclient",
    )
    .await;
    assert_eq!(reply.status, StatusCode::OK);
    assert_eq!(
        reply.headers[header::CONTENT_TYPE],
        "text/html; charset=utf-8"
    );
    let page = String::from_utf8(reply.body).unwrap();
    assert!(page.contains("This unsubscribe link is invalid."));
    let reply = send(
        state(None),
        request(
            Method::POST,
            "/notification-preferences/unsubscribe?token=signed-token",
            None,
        ),
        "testclient",
    )
    .await;
    assert_eq!(reply.status, StatusCode::OK);
    let page = String::from_utf8(reply.body).unwrap();
    assert!(page.contains("If the link was valid"));
    let reply = send(
        state(None),
        get("/notification-preferences/unsubscribe"),
        "testclient",
    )
    .await;
    assert_eq!(reply.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        serde_json::from_slice::<Value>(&reply.body).unwrap()["detail"][0]["loc"],
        json!(["query", "token"])
    );
}
