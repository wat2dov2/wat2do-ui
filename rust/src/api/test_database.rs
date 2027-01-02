//! The Postgres the database tests run against: CI's "Rust database tests"
//! job loads our schema (`backend/database/baseline.sql` and the migrations
//! after it) and names it in `WAT2DO_TEST_DATABASE_URL`. Without it each
//! database test returns at once, so a plain `cargo test` needs no database.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use http_body_util::BodyExt;
use serde_json::Value;
use sqlx::PgPool;
use tower::ServiceExt;

use super::client_ip::Peer;
use super::{AppState, router};

/// The test database, or `None` when this run has none.
pub fn database() -> Option<PgPool> {
    let Some(url) = std::env::var("WAT2DO_TEST_DATABASE_URL")
        .ok()
        .filter(|url| !url.is_empty())
    else {
        // CI's database job sets both, so a missing URL there is a failure.
        assert!(
            std::env::var_os("WAT2DO_DATABASE_TESTS_REQUIRED").is_none(),
            "WAT2DO_DATABASE_TESTS_REQUIRED is set but WAT2DO_TEST_DATABASE_URL is not"
        );
        return None;
    };
    Some(crate::db::connect_lazy(
        url.parse()
            .expect("WAT2DO_TEST_DATABASE_URL is a Postgres URL"),
        10,
        Duration::from_secs(30),
        Duration::from_secs(30),
        false,
    ))
}

/// A client IP nobody else uses, so the per-IP limiters never meet.
pub fn peer() -> String {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    format!("database-test-{}", NEXT.fetch_add(1, Ordering::SeqCst))
}

/// An unsigned GET through the whole app: its JSON body.
pub async fn get(state: &AppState, uri: &str) -> Value {
    let mut request = Request::builder()
        .uri(uri)
        .header(header::HOST, "testserver")
        .body(Body::empty())
        .unwrap();
    request.extensions_mut().insert(Peer(peer()));
    let response = crate::api::app(router(state.clone()))
        .oneshot(request)
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK, "{uri}");
    let body = response.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&body).unwrap()
}

/// Held by a test while it fills `career_labels` or counts what is in it, as
/// the career lists cover every school at once. It starts with an empty table.
pub async fn career_labels(db: &PgPool) -> tokio::sync::MutexGuard<'static, ()> {
    static LABELS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let held = LABELS.lock().await;
    sqlx::query("DELETE FROM public.career_labels")
        .execute(db)
        .await
        .unwrap();
    held
}
