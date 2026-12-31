//! The career tier through its own routes, against a real Postgres loaded with
//! our schema and a stand-in for Stripe that keeps customers, subscriptions
//! and payment pages as Stripe does.
//!
//! They run only when `WAT2DO_TEST_DATABASE_URL` names that database (CI's
//! "Rust database tests" job); without it each test returns at once.

use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};

use axum::Json;
use axum::body::{Body, Bytes};
use axum::extract::{Request, State};
use axum::http::{HeaderMap, Method, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use chrono::{DateTime, Duration, SecondsFormat, Utc};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use sqlx::PgPool;
use tower::ServiceExt;
use uuid::Uuid;

use super::memberships;
use super::model::TOPIC_FILTERS;
use crate::api::auth::test_tokens::{access_token, claims, sign, sign_with_another_key};
use crate::api::auth::{User, sha256_hex};
use crate::api::client_ip::Peer;
use crate::api::messages::{
    DATA_KEY_INVALID, DATA_MINUTE_LIMIT, DATA_MONTH_LIMIT, DATA_PLAN_ENDED,
    PREMIUM_API_KEYS_TOO_MANY, PREMIUM_COMPANY_PLAN_REQUIRED, PREMIUM_PAYMENTS_OFF,
    PREMIUM_PLAN_NOT_RUNNING, PREMIUM_PLAN_RUNNING, USER_HAS_MEMBERSHIP,
};
use crate::api::stripe::{Stripe, tests::signed};
use crate::api::test_database::{career_labels, database, peer};
use crate::api::{AppState, app, router};
use crate::controlbox::PREMIUM;
use crate::ingestion::fetch::MEDIA_ID_EPOCH_MS;
use crate::settings::{Settings, test_settings};

const WEBHOOK_SECRET: &str = "whsec_premium";

/// Every route of the tier, as somebody signed in would call it.
const ROUTES: [(&str, &str, &str); 13] = [
    ("GET", "/premium", ""),
    ("GET", "/premium/events", ""),
    ("GET", "/premium/positions", ""),
    ("GET", "/premium/data-sample", ""),
    ("POST", "/premium/visits", r#"{"from":"no-such-link"}"#),
    ("POST", "/premium/checkout", r#"{"plan":"month"}"#),
    ("GET", "/premium/billing", ""),
    ("POST", "/premium/billing/portal", ""),
    ("POST", "/premium/billing/cancel", r#"{"plan":"month"}"#),
    ("POST", "/premium/billing/resume", r#"{"plan":"month"}"#),
    ("GET", "/premium/api-keys", ""),
    ("POST", "/premium/api-keys", ""),
    (
        "DELETE",
        "/premium/api-keys/00000000-0000-0000-0000-000000000001",
        "",
    ),
];

// --- The stand-in for Stripe -------------------------------------------------

/// What the stand-in keeps, and every call it got as "METHOD path body".
#[derive(Default)]
struct Books {
    calls: Vec<String>,
    subscriptions: Vec<Value>,
    invoices: Vec<Value>,
    charges: Vec<Value>,
    sessions: Vec<Value>,
    portals: Vec<Value>,
    down: bool,
}

type Shelf = Arc<Mutex<Books>>;

async fn answer(
    State(books): State<Shelf>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let mut books = books.lock().unwrap();
    let body = String::from_utf8(body.to_vec()).unwrap();
    let path = uri.path().to_owned();
    books.calls.push(format!("{method} {path} {body}"));
    if books.down {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    let read = |text: &str, name: &str| {
        url::form_urlencoded::parse(text.as_bytes())
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.into_owned())
    };
    let query = uri.query().unwrap_or_default();
    let of_customer = |rows: &[Value]| {
        let customer = read(query, "customer").unwrap();
        let rows: Vec<&Value> = rows
            .iter()
            .filter(|row| row["customer"] == customer.as_str())
            .collect();
        json!({ "data": rows })
    };
    let steps: Vec<&str> = path.trim_start_matches('/').split('/').collect();
    let reply = match (method.as_str(), steps.as_slice()) {
        // Stripe answers one idempotency key with one customer.
        ("POST", ["customers"]) => {
            json!({"id": format!("cus_{}", read(&body, "metadata[user_id]").unwrap())})
        }
        ("GET", ["customers", id]) => json!({
            "id": id,
            "invoice_settings": {"default_payment_method": {"card":
                {"brand": "visa", "last4": "4242", "exp_month": 4, "exp_year": 2030}}},
        }),
        // Nor its last invoice, of which it otherwise gives the id alone.
        ("GET", ["subscriptions"])
            if read(query, "expand[1]").as_deref() == Some("data.latest_invoice") =>
        {
            of_customer(&books.subscriptions)
        }
        ("POST", ["subscriptions", id]) => {
            let subscription = books
                .subscriptions
                .iter_mut()
                .find(|subscription| subscription["id"] == *id)
                .unwrap();
            if let Some(stops) = read(&body, "cancel_at_period_end") {
                subscription["cancel_at_period_end"] = json!(stops == "true");
            }
            if read(&body, "cancel_at").as_deref() == Some("") {
                subscription["cancel_at"] = Value::Null;
            }
            subscription.clone()
        }
        // Stripe leaves an invoice's payments out unless it is asked for them.
        ("GET", ["invoices"]) if read(query, "expand[0]").as_deref() == Some("data.payments") => {
            of_customer(&books.invoices)
        }
        ("GET", ["charges"]) => of_customer(&books.charges),
        ("GET", ["checkout", "sessions"]) => of_customer(&books.sessions),
        ("POST", ["checkout", "sessions"]) => {
            let id = format!("cs_{}", Uuid::new_v4().simple());
            let session = json!({
                "id": id,
                "url": format!("https://checkout.stripe.com/{id}"),
                "customer": read(&body, "customer"),
                "metadata": {
                    "plan": read(&body, "metadata[plan]"),
                    "link_code": read(&body, "metadata[link_code]"),
                },
                "subscription_data": {"metadata": {
                    "plan": read(&body, "subscription_data[metadata][plan]"),
                    "link_code": read(&body, "subscription_data[metadata][link_code]"),
                }},
                "success_url": read(&body, "success_url"),
                "cancel_url": read(&body, "cancel_url"),
            });
            books.sessions.push(session.clone());
            session
        }
        ("POST", ["checkout", "sessions", id, "expire"]) => {
            books.sessions.retain(|session| session["id"] != *id);
            json!({"id": id})
        }
        ("GET", ["billing_portal", "configurations"]) => json!({ "data": books.portals }),
        ("POST", ["billing_portal", "configurations"]) => {
            // One idempotency key makes one configuration.
            let id = format!("bpc_{}", headers["idempotency-key"].to_str().unwrap());
            let configuration = json!({
                "id": id,
                "metadata": {
                    "wat2do": read(&body, "metadata[wat2do]"),
                    "settings": read(&body, "metadata[settings]"),
                },
            });
            if !books.portals.contains(&configuration) {
                books.portals.push(configuration.clone());
            }
            configuration
        }
        ("POST", ["billing_portal", "sessions"]) => {
            // An account may have no default, so a session has to name one it knows.
            let named = read(&body, "configuration");
            if !books
                .portals
                .iter()
                .any(|portal| portal["id"].as_str() == named.as_deref())
            {
                return StatusCode::BAD_REQUEST.into_response();
            }
            json!({"url": format!("https://billing.stripe.com/{}", read(&body, "return_url").unwrap())})
        }
        _ => return StatusCode::NOT_FOUND.into_response(),
    };
    Json(reply).into_response()
}

/// The API with a stand-in for Stripe behind it.
struct Site {
    db: PgPool,
    state: AppState,
    books: Shelf,
}

struct Reply {
    status: StatusCode,
    headers: HeaderMap,
    text: String,
}

impl Reply {
    fn json(&self) -> Value {
        serde_json::from_str(&self.text).unwrap_or_else(|_| panic!("not JSON: {}", self.text))
    }

    /// The refusal's own sentence.
    fn refused(&self, status: StatusCode) -> String {
        assert_eq!(self.status, status, "{}", self.text);
        self.json()["detail"].as_str().unwrap().to_owned()
    }

    fn ok(&self) -> Value {
        assert_eq!(self.status, StatusCode::OK, "{}", self.text);
        self.json()
    }
}

impl Site {
    async fn new(db: PgPool) -> Self {
        Self::with_key(db, "sk_test_stand_in").await
    }

    async fn with_key(db: PgPool, key: &str) -> Self {
        let books = Shelf::default();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let stripe = axum::Router::new()
            .fallback(answer)
            .with_state(books.clone());
        tokio::spawn(async move { axum::serve(listener, stripe).await });
        let settings: &'static Settings = Box::leak(Box::new(test_settings(&[
            ("FRONTEND_URL", "https://wat2do.io"),
            ("STRIPE_SECRET_KEY", key),
            ("STRIPE_API_URL", &url),
            ("STRIPE_PREMIUM_WEBHOOK_SECRET", WEBHOOK_SECRET),
        ])));
        let state = AppState::new(settings, db.clone(), None).unwrap();
        assert!(!state.premium_open, "it ships closed");
        Self { db, state, books }
    }

    /// The API as it is once `premium.json` opens the tier.
    async fn opened(db: PgPool, key: &str) -> Self {
        let mut site = Self::with_key(db, key).await;
        site.state.premium_open = true;
        site
    }

    async fn send(&self, request: Request<Body>) -> Reply {
        let mut request = request;
        if request.extensions().get::<Peer>().is_none() {
            request.extensions_mut().insert(Peer(peer()));
        }
        let response = app(router(self.state.clone()))
            .oneshot(request)
            .await
            .unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        Reply {
            status,
            headers,
            text: String::from_utf8(body.to_vec()).unwrap(),
        }
    }

    /// A call with `token` as its Bearer token, from a page of `origin`.
    async fn call(&self, token: Option<&str>, method: &str, path: &str, body: &str) -> Reply {
        self.call_from("https://wat2do.io", token, method, path, body)
            .await
    }

    async fn call_from(
        &self,
        origin: &str,
        token: Option<&str>,
        method: &str,
        path: &str,
        body: &str,
    ) -> Reply {
        let mut request = Request::builder()
            .method(method)
            .uri(path)
            .header(header::HOST, "testserver")
            .header(header::ORIGIN, origin)
            .header(header::CONTENT_TYPE, "application/json");
        if let Some(token) = token {
            request = request.header(header::AUTHORIZATION, format!("Bearer {token}"));
        }
        self.send(request.body(Body::from(body.to_owned())).unwrap())
            .await
    }

    async fn as_user(&self, user: &User, method: &str, path: &str, body: &str) -> Reply {
        self.call(Some(&token(user)), method, path, body).await
    }

    async fn get(&self, user: &User, path: &str) -> Value {
        self.as_user(user, "GET", path, "").await.ok()
    }

    /// One event of the webhook, signed as Stripe signs it.
    async fn webhook(&self, kind: &str, object: Value) -> Reply {
        let payload = json!({"type": kind, "data": {"object": object}}).to_string();
        let signature = signed(WEBHOOK_SECRET, Utc::now().timestamp(), &payload);
        self.signed_webhook(&payload, &signature).await
    }

    async fn signed_webhook(&self, payload: &str, signature: &str) -> Reply {
        let request = Request::builder()
            .method("POST")
            .uri("/webhooks/stripe/premium")
            .header("stripe-signature", signature)
            .body(Body::from(payload.to_owned()))
            .unwrap();
        self.send(request).await
    }

    fn calls(&self) -> Vec<String> {
        self.books.lock().unwrap().calls.clone()
    }

    /// Give somebody a plan at Stripe, already copied here. Its id.
    async fn subscribe(&self, user: &User, plan: &str) -> String {
        let id = format!("sub_{}", Uuid::new_v4().simple());
        let customer = format!("cus_{}", user.id);
        sqlx::query(
            "INSERT INTO public.premium_customers (user_id, stripe_customer_id) VALUES ($1, $2) \
             ON CONFLICT DO NOTHING",
        )
        .bind(user.id)
        .bind(&customer)
        .execute(&self.db)
        .await
        .unwrap();
        self.books
            .lock()
            .unwrap()
            .subscriptions
            .push(subscription(&id, &customer, plan));
        let reply = self
            .webhook("checkout.session.completed", json!({"customer": customer}))
            .await;
        assert_eq!(reply.status, StatusCode::OK, "{}", reply.text);
        id
    }

    /// Change a subscription at Stripe alone.
    fn change(&self, id: &str, change: impl Fn(&mut Value)) {
        let mut books = self.books.lock().unwrap();
        let subscription = books
            .subscriptions
            .iter_mut()
            .find(|subscription| subscription["id"] == id)
            .unwrap();
        change(subscription);
    }

    /// The copy kept of one person's subscriptions: status and end, by id.
    async fn kept(&self, user: &User) -> Vec<(String, String, Option<DateTime<Utc>>)> {
        sqlx::query_as(
            "SELECT stripe_subscription_id, status, ends_at FROM public.premium_memberships \
             WHERE user_id = $1 ORDER BY stripe_subscription_id",
        )
        .bind(user.id)
        .fetch_all(&self.db)
        .await
        .unwrap()
    }
}

/// A subscription as Stripe's API has one, paid until thirty days from now.
fn subscription(id: &str, customer: &str, plan: &str) -> Value {
    let cents = match plan {
        "month" => 500,
        "term" => 1200,
        _ => 9900,
    };
    json!({
        "id": id, "customer": customer, "status": "active", "metadata": {"plan": plan},
        "cancel_at_period_end": false, "cancel_at": null, "ended_at": null,
        "default_payment_method": null,
        "items": {"data": [{
            "current_period_end": (Utc::now() + Duration::days(30)).timestamp(),
            "price": {"unit_amount": cents, "currency": "cad"},
        }]},
    })
}

// --- People, schools, events and positions -----------------------------------

fn token(user: &User) -> String {
    access_token(&user.id.to_string())
}

/// One person's sign-in that ran out a minute ago.
fn expired(user: &User) -> Value {
    let mut old = claims(&user.id.to_string());
    let now = Utc::now().timestamp();
    old["email"] = json!(user.email);
    old["iat"] = json!(now - 960);
    old["exp"] = json!(now - 60);
    old
}

async fn person(db: &PgPool, domain: &str, role: &str, school_id: Option<i32>) -> User {
    let id = Uuid::new_v4();
    let email = format!("{}@{domain}", id.simple());
    sqlx::query(
        "INSERT INTO public.users (id, email, auth_id, full_name, role, school_id) \
         VALUES ($1, $2, $3, 'Career Tester', $4, $5)",
    )
    .bind(id)
    .bind(&email)
    .bind(id.to_string())
    .bind(role)
    .bind(school_id)
    .execute(db)
    .await
    .unwrap();
    User {
        id,
        email,
        role: role.into(),
        school_id,
        school: None,
    }
}

/// An account the tier is open to.
async fn preview(db: &PgPool, school_id: Option<i32>) -> User {
    person(db, "preview.test", "user", school_id).await
}

async fn school(db: &PgPool) -> (i32, String) {
    let slug = format!("career-{}", &Uuid::new_v4().simple().to_string()[..12]);
    let id = sqlx::query_scalar(
        "INSERT INTO public.schools (slug, name, timezone, primary_color, secondary_color, \
             url_with_semester_dates) \
         VALUES ($1, 'School ' || $1, 'America/Toronto', '#000000', '#ffffff', \
             'https://example.com') RETURNING id",
    )
    .bind(&slug)
    .fetch_one(db)
    .await
    .unwrap();
    (id, slug)
}

async fn club(db: &PgPool, school_id: i32, name: &str) -> i32 {
    sqlx::query_scalar(
        "INSERT INTO public.clubs (club_name, school_id, status) VALUES ($1, $2, 'approved') \
         RETURNING id",
    )
    .bind(name)
    .bind(school_id)
    .fetch_one(db)
    .await
    .unwrap()
}

/// What the label pass found in one row.
struct Label<'a> {
    topics: &'a [&'a str],
    exam: Option<&'a str>,
    online: bool,
    open_to: &'a str,
    companies: &'a [&'a str],
}

const CAREER: Label<'static> = Label {
    topics: &["tech"],
    exam: None,
    online: false,
    open_to: "unknown",
    companies: &[],
};

async fn label(db: &PgPool, kind: &str, item_id: i64, label: &Label<'_>) {
    sqlx::query(
        "INSERT INTO public.career_labels (kind, item_id, is_career, topics, exam, online, \
             open_to, companies, company_role, source_hash) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'hash')",
    )
    .bind(kind)
    .bind(item_id)
    .bind(!label.topics.is_empty())
    .bind(label.topics)
    .bind(label.exam)
    .bind(label.online)
    .bind(label.open_to)
    .bind(label.companies)
    .bind((!label.companies.is_empty()).then_some("hosts"))
    .execute(db)
    .await
    .unwrap();
}

/// An event `minutes` from now, for an hour, with its labels.
async fn event(
    db: &PgPool,
    school_id: i32,
    club: &str,
    title: &str,
    minutes: i64,
    labels: &Label<'_>,
) -> i64 {
    let id: i32 = sqlx::query_scalar(
        "INSERT INTO public.events (title, location, club, school_id, description, source_url, \
             source_image_url) \
         VALUES ($1, 'Room 1', $2, $3, 'THE-CAPTION', $4, 'https://example.com/THE-PICTURE.jpg') \
         RETURNING id",
    )
    .bind(title)
    .bind(club)
    .bind(school_id)
    .bind(format!(
        "https://www.instagram.com/p/{}/",
        &Uuid::new_v4().simple().to_string()[..11]
    ))
    .fetch_one(db)
    .await
    .unwrap();
    let starts = Utc::now() + Duration::minutes(minutes);
    sqlx::query(
        "INSERT INTO public.event_dates (event_id, dtstart_utc, dtend_utc) VALUES ($1, $2, $3)",
    )
    .bind(id)
    .bind(starts)
    .bind(starts + Duration::hours(1))
    .execute(db)
    .await
    .unwrap();
    label(db, "event", id.into(), labels).await;
    id.into()
}

/// A position of `club_id` due `days` from now, or with no deadline.
async fn position(
    db: &PgPool,
    (school_id, club_id): (i32, i32),
    title: &str,
    days: Option<i64>,
    labels: &Label<'_>,
) -> i64 {
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO public.positions (club_id, school_id, title, description, position_type, \
             source_url, source_image_url, contact_email, deadline_date) \
         VALUES ($1, $2, $3, 'THE-CAPTION', 'internship', $4, \
             'https://example.com/THE-PICTURE.jpg', 'recruiter@example.com', $5) RETURNING id",
    )
    .bind(club_id)
    .bind(school_id)
    .bind(title)
    .bind(format!("https://example.com/{}", Uuid::new_v4().simple()))
    .bind(days.map(|days| (Utc::now() + Duration::days(days)).date_naive()))
    .fetch_one(db)
    .await
    .unwrap();
    label(db, "position", id, labels).await;
    id
}

/// Say that a position's text closes it `days` from now.
async fn closes(db: &PgPool, position_id: i64, days: i64) {
    sqlx::query(
        "UPDATE public.career_labels SET closes_on = $2 WHERE kind = 'position' AND item_id = $1",
    )
    .bind(position_id)
    .bind((Utc::now() + Duration::days(days)).date_naive())
    .execute(db)
    .await
    .unwrap();
}

/// Have a position come from an Instagram post `days` old, by its shortcode.
async fn posted(db: &PgPool, position_id: i64, days: i64) {
    let at = (Utc::now() - Duration::days(days)).timestamp_millis();
    let mut rest = ((at - MEDIA_ID_EPOCH_MS) as u64) << 23 | (position_id as u64 & 0x7f_ffff);
    let mut code = String::new();
    for _ in 0..11 {
        code.insert(0, char::from(SHORTCODE_LETTERS[(rest % 64) as usize]));
        rest /= 64;
    }
    sqlx::query("UPDATE public.positions SET source_url = $2 WHERE id = $1")
        .bind(position_id)
        .bind(format!("https://www.instagram.com/p/{code}/"))
        .execute(db)
        .await
        .unwrap();
}

const SHORTCODE_LETTERS: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

fn titles(list: &Value) -> Vec<&str> {
    list["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["title"].as_str().unwrap())
        .collect()
}

// --- The gate ----------------------------------------------------------------

#[tokio::test]
async fn the_tier_does_not_exist_for_anybody_but_the_preview_account() {
    let Some(db) = database() else { return };
    let site = Site::new(db.clone()).await;
    let student = person(&db, "example.com", "user", None).await;
    let admin = person(&db, "example.com", "admin", None).await;
    let owner = preview(&db, None).await;
    // Somebody else's token that only claims the preview account's address.
    let mut claiming = claims(&student.id.to_string());
    claiming["email"] = json!(owner.email);
    let strangers = [
        ("signed out", None),
        ("no real token", Some("nonsense".to_owned())),
        ("another account", Some(token(&student))),
        ("an admin", Some(token(&admin))),
        ("a borrowed address", Some(sign(&claiming))),
        ("another's expired token", Some(sign(&expired(&student)))),
        (
            "an expired token we never signed",
            Some(sign_with_another_key(&expired(&owner))),
        ),
        ("an API key", Some("w2d_nonsense".to_owned())),
    ];
    for (who, token) in &strangers {
        for (method, path, body) in ROUTES {
            // Not even a request that could never be read says there is a route.
            for body in [body, "{not json"] {
                let reply = site.call(token.as_deref(), method, path, body).await;
                let said = (reply.status, reply.text.as_str());
                // Word for word what the API says of a path it does not have.
                let nowhere = (StatusCode::NOT_FOUND, r#"{"detail":"Not Found"}"#);
                assert_eq!(said, nowhere, "{who}: {method} {path}");
            }
        }
    }
    assert!(site.calls().is_empty(), "a stranger reached Stripe");

    for (method, path, body) in ROUTES {
        let reply = site.as_user(&owner, method, path, body).await;
        // A key id that was never made is the one honest 404 here.
        let known = reply.status != StatusCode::NOT_FOUND || method == "DELETE";
        assert!(known, "{method} {path}: {}", reply.text);
        if reply.status == StatusCode::OK {
            assert_eq!(
                reply.headers[header::CACHE_CONTROL],
                "private, no-store",
                "{path}"
            );
        }
        // An old sign-in is told so, which is what makes the page renew it.
        let old = sign(&expired(&owner));
        let reply = site.call(Some(&old), method, path, body).await;
        assert_eq!(reply.status, StatusCode::UNAUTHORIZED, "{method} {path}");
    }
}

// --- The lists ---------------------------------------------------------------

#[tokio::test]
async fn everything_reads_sensibly_before_the_first_label() {
    let Some(db) = database() else { return };
    let _labels = career_labels(&db).await;
    let site = Site::new(db.clone()).await;
    let owner = preview(&db, None).await;

    let tier = site.get(&owner, "/premium").await;
    assert_eq!(tier["access"], "none");
    assert_eq!(tier["company_access"], "none");
    assert_eq!(tier["test_mode"], true);
    assert_eq!(
        tier["prices"],
        json!({"currency": "cad", "month_cents": 500, "term_cents": 1200, "term_months": 4,
            "company_month_cents": 9900})
    );
    assert_eq!(
        tier["counts"],
        json!({
            "events": {"total": 0, "at_school": 0, "online": 0, "open": 0},
            "events_by_topic": {}, "positions": 0, "positions_by_topic": {}, "companies": 0,
        })
    );
    assert!(tier["schools"].as_i64().unwrap() > 50);
    assert_eq!(
        tier["data_limits"],
        json!({"page_size": 100, "per_minute": 60, "per_month": 50_000})
    );
    for list in ["/premium/events", "/premium/positions"] {
        let page = site.get(&owner, list).await;
        assert_eq!(page["items"], json!([]), "{list}");
        assert_eq!(page["total"], 0, "{list}");
        assert_eq!(page["locked"], true, "{list}");
    }
    assert_eq!(site.get(&owner, "/premium/data-sample").await, Value::Null);
}

#[tokio::test]
async fn without_a_membership_only_the_first_three_items_ever_leave_the_server() {
    let Some(db) = database() else { return };
    let _labels = career_labels(&db).await;
    let site = Site::new(db.clone()).await;
    let (school_id, slug) = school(&db).await;
    let club_id = club(&db, school_id, "Robotics").await;
    let student = preview(&db, Some(school_id)).await;
    for number in 1..=7 {
        let title = format!("Career night {number}");
        event(&db, school_id, "Robotics", &title, number * 60, &CAREER).await;
        let title = format!("Career role {number}");
        position(&db, (school_id, club_id), &title, Some(number), &CAREER).await;
    }

    for (list, name) in [("events", "Career night"), ("positions", "Career role")] {
        let first = [1, 2, 3].map(|number| format!("{name} {number}"));
        for narrowed in ["", "?topic=tech", "?page=1"] {
            let reply = site
                .as_user(&student, "GET", &format!("/premium/{list}{narrowed}"), "")
                .await;
            let page = reply.ok();
            assert_eq!(titles(&page), first, "{list}{narrowed}");
            assert_eq!(page["total"], 7);
            assert_eq!(page["locked"], true);
            for number in 4..=7 {
                let hidden = format!("{name} {number}");
                assert!(!reply.text.contains(&hidden), "{list}{narrowed}: {hidden}");
            }
        }
        // Further pages, a search and one school's list say how many there are, and no more.
        for narrowed in [
            "?page=2",
            "?q=night+5",
            "?q=role+5",
            &format!("?school={slug}"),
        ] {
            let page = site
                .get(&student, &format!("/premium/{list}{narrowed}"))
                .await;
            assert_eq!(page["items"], json!([]), "{list}{narrowed}");
            assert_eq!(page["locked"], true);
        }
        let fifth = format!("{name} 5").replace(' ', "+");
        let page = site
            .get(&student, &format!("/premium/{list}?q={fifth}"))
            .await;
        assert_eq!(page["total"], 1);
    }

    site.subscribe(&student, "term").await;
    assert_eq!(site.get(&student, "/premium").await["access"], "member");
    for (list, name) in [("events", "Career night"), ("positions", "Career role")] {
        let page = site.get(&student, &format!("/premium/{list}")).await;
        let all: Vec<String> = (1..=7).map(|number| format!("{name} {number}")).collect();
        assert_eq!(titles(&page), all);
        assert_eq!(page["locked"], false);
        let fifth = format!("{name} 5").replace(' ', "+");
        let page = site
            .get(&student, &format!("/premium/{list}?q={fifth}"))
            .await;
        assert_eq!(titles(&page), [format!("{name} 5")]);
        let page = site
            .get(&student, &format!("/premium/{list}?school={slug}"))
            .await;
        assert_eq!(page["total"], 7);
    }
}

#[tokio::test]
async fn a_company_plan_alone_does_not_open_the_student_lists() {
    let Some(db) = database() else { return };
    let site = Site::new(db.clone()).await;
    let recruiter = preview(&db, None).await;
    site.subscribe(&recruiter, "company").await;
    let tier = site.get(&recruiter, "/premium").await;
    assert_eq!(tier["access"], "none");
    assert_eq!(tier["company_access"], "member");
}

#[tokio::test]
async fn a_list_holds_what_a_student_can_go_to_the_nearest_first() {
    let Some(db) = database() else { return };
    let _labels = career_labels(&db).await;
    let site = Site::new(db.clone()).await;
    let (home, home_slug) = school(&db).await;
    let (away, away_slug) = school(&db).await;
    let student = preview(&db, Some(home)).await;
    site.subscribe(&student, "month").await;

    let with = |open_to: &'static str, online: bool| Label {
        open_to,
        online,
        ..CAREER
    };
    let hour = 60;
    let unsaid = event(&db, away, "Tech Club", "Away, unsaid", hour, &CAREER).await;
    event(
        &db,
        home,
        "Tech Club",
        "Home, late",
        9 * hour,
        &with("members", false),
    )
    .await;
    let online = event(
        &db,
        away,
        "Tech Club",
        "Away, online",
        5 * hour,
        &with("unknown", true),
    )
    .await;
    event(
        &db,
        away,
        "Tech Club",
        "Away, open",
        7 * hour,
        &with("any_student", false),
    )
    .await;
    let mcat = Label {
        topics: &["medicine", "general_career"],
        exam: Some("mcat"),
        companies: &["RBC", "Kaplan"],
        open_to: "everyone",
        ..CAREER
    };
    event(&db, away, "Premed", "Away, MCAT", 8 * hour, &mcat).await;
    // None of these is for the student.
    event(
        &db,
        away,
        "Tech Club",
        "Theirs only",
        hour,
        &with("own_school", true),
    )
    .await;
    event(
        &db,
        away,
        "Tech Club",
        "Members only",
        hour,
        &with("members", false),
    )
    .await;
    event(&db, home, "Tech Club", "Over", -3 * hour, &CAREER).await;
    for greek in [
        "Alpha Kappa Psi",
        "Sigma Chi at Home",
        "ΠΚΑ",
        "Panhellenic Council",
    ] {
        event(&db, home, greek, "Greek", hour, &CAREER).await;
    }
    let not_career = Label {
        topics: &[],
        ..CAREER
    };
    event(&db, home, "Tech Club", "Bake sale", hour, &not_career).await;
    let cancelled = event(&db, home, "Tech Club", "Cancelled", hour, &CAREER).await;
    sqlx::query("UPDATE public.all_events SET cancelled = true WHERE id = $1")
        .bind(cancelled)
        .execute(&db)
        .await
        .unwrap();

    for (id, location) in [
        (unsaid, "Google Waterloo"),
        (online, "Online (Google Meet)"),
    ] {
        sqlx::query("UPDATE public.all_events SET location = $2 WHERE id = $1")
            .bind(id)
            .bind(location)
            .execute(&db)
            .await
            .unwrap();
    }

    let page = site.get(&student, "/premium/events").await;
    let order = [
        "Home, late",
        "Away, online",
        "Away, open",
        "Away, MCAT",
        "Away, unsaid",
    ];
    assert_eq!(titles(&page), order);
    assert_eq!(page["total"], 5);

    let item = &page["items"][3];
    assert_eq!(item["topics"], json!(["medicine", "general_career"]));
    assert_eq!(item["exam"], "mcat");
    assert_eq!(item["companies"], json!(["RBC", "Kaplan"]));
    assert_eq!(item["company_role"], "hosts");
    assert_eq!(item["school"], away_slug);

    for (narrowed, expected) in [
        ("topic=medicine".to_owned(), vec!["Away, MCAT"]),
        ("topic=mcat".to_owned(), vec!["Away, MCAT"]),
        ("topic=lsat".to_owned(), vec![]),
        ("online=true".to_owned(), vec!["Away, online"]),
        ("open=true".to_owned(), vec!["Away, open", "Away, MCAT"]),
        (format!("school={home_slug}"), vec!["Home, late"]),
        ("school=no-such-school".to_owned(), vec![]),
        ("q=kaplan".to_owned(), vec!["Away, MCAT"]),
        // At Google, and not on Google Meet.
        ("q=google".to_owned(), vec!["Away, unsaid"]),
        (format!("q=School+{home_slug}"), vec!["Home, late"]),
        ("q=%25".to_owned(), vec![]),
    ] {
        let page = site
            .get(&student, &format!("/premium/events?{narrowed}"))
            .await;
        assert_eq!(titles(&page), expected, "{narrowed}");
        assert_eq!(page["total"], expected.len(), "{narrowed}");
    }

    let counts = &site.get(&student, "/premium").await["counts"];
    // The one that does not say who may come is in none of the three parts.
    assert_eq!(
        counts["events"],
        json!({"total": 5, "at_school": 1, "online": 1, "open": 2})
    );
    assert_eq!(counts["companies"], 2);
    let open = json!({"total": 1, "at_school": 0, "online": 0, "open": 1});
    assert_eq!(
        counts["events_by_topic"],
        json!({
            "general_career": open, "mcat": open, "medicine": open,
            "tech": {"total": 4, "at_school": 1, "online": 1, "open": 1},
        })
    );

    for bad in ["topic=art", "page=0", "online=maybe"] {
        let reply = site
            .as_user(&student, "GET", &format!("/premium/events?{bad}"), "")
            .await;
        assert_eq!(reply.status, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
    }
}

/// Fraternities and sororities are left out, professional ones too; honour
/// societies are not, though their names look the same.
#[tokio::test]
async fn honour_societies_are_listed_and_fraternities_are_not() {
    let Some(db) = database() else { return };
    let _labels = career_labels(&db).await;
    let site = Site::new(db.clone()).await;
    let (home, _) = school(&db).await;
    let student = preview(&db, Some(home)).await;
    let fraternities = [
        "Theta Tau",
        "Delta Sigma Pi",
        "Phi Alpha Delta",
        "Alpha Kappa Psi",
        "Phi Sigma Pi Co-Ed Honor Fraternity",
        "Panhellenic Council",
        "Columbia ΠΚΑ",
    ];
    let honour_societies = [
        "Beta Alpha Psi & Accounting Society",
        "Psi Chi",
        "Tau Beta Pi - Michigan Gamma Chapter",
        "IEEE-Eta Kappa Nu, Zeta Chi Chapter",
        "Beta Gamma Sigma",
        "Phi Beta Kappa",
        "Phi Kappa Phi",
        "Upsilon Phi Delta Honor Society",
        "Phi Alpha Theta Honour Society",
        "Sigma Tau Delta (English Honors Society)",
    ];
    for name in fraternities.iter().chain(&honour_societies) {
        event(&db, home, name, name, 60, &CAREER).await;
        let club_id = club(&db, home, name).await;
        position(&db, (home, club_id), name, Some(2), &CAREER).await;
    }
    site.subscribe(&student, "month").await;
    let expected: BTreeSet<&str> = honour_societies.into();
    for list in ["/premium/events", "/premium/positions"] {
        let page = site.get(&student, list).await;
        let listed: BTreeSet<&str> = titles(&page).into_iter().collect();
        assert_eq!(listed, expected, "{list}");
    }
    let counts = &site.get(&student, "/premium").await["counts"];
    assert_eq!(counts["events"]["total"], expected.len());
    assert_eq!(counts["positions"], expected.len());
}

#[tokio::test]
async fn positions_come_by_deadline_and_closed_ones_not_at_all() {
    let Some(db) = database() else { return };
    let _labels = career_labels(&db).await;
    let site = Site::new(db.clone()).await;
    let (home, _) = school(&db).await;
    let (away, _) = school(&db).await;
    let student = preview(&db, Some(home)).await;
    site.subscribe(&student, "month").await;
    let ours = (home, club(&db, home, "Finance Club").await);
    let theirs = (away, club(&db, away, "Finance Club").await);
    let greek = (home, club(&db, home, "Delta Sigma Pi").await);
    let lsat = Label {
        topics: &["law"],
        exam: Some("lsat"),
        companies: &["rbc"],
        ..CAREER
    };
    position(&db, ours, "No deadline", None, &CAREER).await;
    position(&db, ours, "Due later", Some(20), &CAREER).await;
    position(&db, ours, "Due soon", Some(2), &lsat).await;
    position(&db, theirs, "Theirs, sooner", Some(1), &CAREER).await;
    position(&db, ours, "Closed", Some(-3), &CAREER).await;
    position(&db, greek, "Greek", Some(2), &CAREER).await;
    let members = Label {
        open_to: "members",
        ..CAREER
    };
    position(&db, theirs, "Their members", Some(2), &members).await;
    // What the text and the post say of the ones without a deadline of their own.
    let said = position(&db, ours, "Text says next week", None, &CAREER).await;
    closes(&db, said, 7).await;
    posted(&db, said, 95).await;
    let over = position(&db, ours, "Text says last week", None, &CAREER).await;
    closes(&db, over, -7).await;
    let sooner = position(&db, ours, "Text closes sooner", Some(30), &CAREER).await;
    closes(&db, sooner, -2).await;
    let recent = position(&db, ours, "Posted 85 days ago", None, &CAREER).await;
    posted(&db, recent, 85).await;
    let old = position(&db, ours, "Posted 95 days ago", None, &CAREER).await;
    posted(&db, old, 95).await;

    let page = site.get(&student, "/premium/positions").await;
    assert_eq!(
        titles(&page),
        [
            "Due soon",
            "Text says next week",
            "Due later",
            "Posted 85 days ago",
            "No deadline",
            "Theirs, sooner"
        ]
    );
    assert_eq!(page["total"], 6);
    assert_eq!(page["items"][0]["closes_on"], Value::Null);
    let next_week = (Utc::now() + Duration::days(7)).date_naive();
    assert_eq!(page["items"][1]["closes_on"], next_week.to_string());
    assert_eq!(page["items"][0]["exam"], "lsat");
    assert_eq!(page["items"][0]["club_name"], "Finance Club");
    let page = site.get(&student, "/premium/positions?topic=lsat").await;
    assert_eq!(titles(&page), ["Due soon"]);
    let counts = &site.get(&student, "/premium").await["counts"];
    assert_eq!(counts["positions"], 6);
    assert_eq!(counts["companies"], 1);
    assert_eq!(
        counts["positions_by_topic"],
        json!({"law": 1, "lsat": 1, "tech": 5})
    );
}

#[tokio::test]
async fn a_student_without_a_school_gets_what_no_school_keeps_to_itself() {
    let Some(db) = database() else { return };
    let _labels = career_labels(&db).await;
    let site = Site::new(db.clone()).await;
    let (away, _) = school(&db).await;
    let student = preview(&db, None).await;
    event(&db, away, "Tech Club", "Anyone's", 60, &CAREER).await;
    let own = Label {
        open_to: "own_school",
        ..CAREER
    };
    event(&db, away, "Tech Club", "Theirs", 60, &own).await;
    let page = site.get(&student, "/premium/events").await;
    assert_eq!(titles(&page), ["Anyone's"]);
    assert_eq!(page["total"], 1);
    let tier = site.get(&student, "/premium").await;
    assert_eq!(
        tier["counts"]["events"],
        json!({"total": 1, "at_school": 0, "online": 0, "open": 0})
    );
}

/// The page prints a topic's count from one answer and its list's total from the other.
#[tokio::test]
async fn a_topics_count_is_the_total_of_its_list() {
    let Some(db) = database() else { return };
    let _labels = career_labels(&db).await;
    let site = Site::new(db.clone()).await;
    let (home, _) = school(&db).await;
    let (away, _) = school(&db).await;
    let member = preview(&db, Some(home)).await;
    site.subscribe(&member, "month").await;
    site.subscribe(&member, "company").await;
    let visitor = preview(&db, Some(home)).await;
    let elsewhere = preview(&db, None).await;
    let labels: [(&[&str], Option<&str>); 7] = [
        // Of finance and quant both, and still one event.
        (&["finance", "quant"], None),
        (&["quant", "tech"], None),
        (&["finance"], None),
        (&["general_career"], Some("lsat")),
        (&["law"], Some("lsat")),
        (&["general_career"], Some("mcat")),
        (&["medicine"], None),
    ];
    for (minutes, (topics, exam)) in (60..).zip(labels) {
        for (school_id, open_to, online) in [
            (home, "own_school", true),
            (away, "unknown", true),
            (away, "everyone", false),
            (away, "unknown", false),
            (away, "own_school", false),
        ] {
            let about = Label {
                topics,
                exam,
                online,
                open_to,
                ..CAREER
            };
            event(&db, school_id, "Careers", "Talk", minutes, &about).await;
            let club_id = club(&db, school_id, "Careers").await;
            position(&db, (school_id, club_id), "Role", Some(5), &about).await;
        }
    }

    // Of the five of each label, a student gets three from the other school, all but
    // the one it keeps to itself, and the one at home if it is theirs.
    for (reader, own) in [(&member, 1), (&visitor, 1), (&elsewhere, 0)] {
        let counts = &site.get(reader, "/premium").await["counts"];
        let expected = [
            ("finance", 3),
            ("quant", 2),
            ("law", 2),
            ("lsat", 2),
            ("medicine", 2),
            ("mcat", 1),
            ("tech", 1),
            ("general_career", 2),
        ];
        for topic in TOPIC_FILTERS {
            let events = expected
                .iter()
                .find(|(name, _)| name == topic)
                .map_or(0, |(_, events)| *events);
            let counted = &counts["events_by_topic"][topic];
            if events == 0 {
                assert_eq!(*counted, Value::Null, "{topic}");
            } else {
                let parts = json!({"total": events * (3 + own), "at_school": events * own,
                    "online": events, "open": events});
                assert_eq!(*counted, parts, "{topic}");
            }
            for (list, count) in [
                ("events", &counted["total"]),
                ("positions", &counts["positions_by_topic"][topic]),
            ] {
                let page = site
                    .get(reader, &format!("/premium/{list}?topic={topic}"))
                    .await;
                let count = count.as_i64().unwrap_or(0);
                assert_eq!(page["total"], count, "{list}: {topic}");
                assert_eq!(count, events * (3 + own), "{list}: {topic}");
            }
        }
        for (list, count) in [
            ("events", &counts["events"]["total"]),
            ("positions", &counts["positions"]),
        ] {
            let page = site.get(reader, &format!("/premium/{list}")).await;
            assert_eq!(page["total"], *count, "{list}");
        }
    }

    // The company data means the same by a topic, but keeps no school's own to itself.
    let key = data_key(&site, &member).await;
    for (topic, events) in [("finance", 3), ("medicine", 2), ("law", 2), ("quant", 2)] {
        for list in ["events", "positions"] {
            let path = format!("/data/v1/{list}?topic={topic}");
            let page = site.call(Some(&key), "GET", &path, "").await.ok();
            assert_eq!(page["data"].as_array().unwrap().len(), events * 5, "{path}");
        }
    }
}

// --- The company data --------------------------------------------------------

/// A key of somebody whose company plan runs.
async fn data_key(site: &Site, user: &User) -> String {
    let created = site
        .as_user(user, "POST", "/premium/api-keys", "")
        .await
        .ok();
    created["key"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn the_company_data_opens_to_running_keys_alone() {
    let Some(db) = database() else { return };
    let site = Site::new(db.clone()).await;
    let recruiter = preview(&db, None).await;
    let refused = site
        .as_user(&recruiter, "POST", "/premium/api-keys", "")
        .await;
    assert_eq!(
        refused.refused(StatusCode::PAYMENT_REQUIRED),
        PREMIUM_COMPANY_PLAN_REQUIRED
    );
    // The student membership is another product.
    site.subscribe(&recruiter, "term").await;
    let refused = site
        .as_user(&recruiter, "GET", "/premium/api-keys", "")
        .await;
    assert_eq!(refused.status, StatusCode::PAYMENT_REQUIRED);

    let plan = site.subscribe(&recruiter, "company").await;
    let created = site
        .as_user(&recruiter, "POST", "/premium/api-keys", "")
        .await
        .ok();
    let key = created["key"].as_str().unwrap().to_owned();
    assert!(key.starts_with("w2d_") && key.len() > 40, "{}", key.len());
    let (stored, last4): (String, String) =
        sqlx::query_as("SELECT key_sha256, last4 FROM public.premium_api_keys WHERE user_id = $1")
            .bind(recruiter.id)
            .fetch_one(&db)
            .await
            .unwrap();
    assert_eq!(stored, sha256_hex(&key));
    assert_eq!(last4, key[key.len() - 4..]);

    let student = person(&db, "example.com", "user", None).await;
    let theirs = format!("w2d_{}", Uuid::new_v4().simple());
    sqlx::query(
        "INSERT INTO public.premium_api_keys (user_id, key_sha256, last4) VALUES ($1, $2, 'xxxx')",
    )
    .bind(student.id)
    .bind(sha256_hex(&theirs))
    .execute(&db)
    .await
    .unwrap();
    for path in ["/data/v1/events", "/data/v1/positions"] {
        let signed_in = token(&recruiter);
        for wrong in [None, Some("w2d_nonsense"), Some(&signed_in), Some(&theirs)] {
            let reply = site.call(wrong, "GET", path, "").await;
            assert_eq!(reply.refused(StatusCode::UNAUTHORIZED), DATA_KEY_INVALID);
        }
        let page = site.call(Some(&key), "GET", path, "").await.ok();
        assert!(page["data"].is_array());
    }
    let keys = site.get(&recruiter, "/premium/api-keys").await;
    assert_eq!(keys[0]["requests_this_month"], 2);
    assert_eq!(keys[0]["last4"], last4);
    assert!(keys[0].get("key").is_none() && !keys.to_string().contains(&stored));

    // The plan ends: the key stops, and works again once it is paid for.
    site.change(&plan, |plan| {
        plan["status"] = json!("canceled");
        plan["ended_at"] = json!(Utc::now().timestamp());
    });
    let customer = json!({"customer": format!("cus_{}", recruiter.id)});
    site.webhook("customer.subscription.deleted", customer)
        .await;
    let reply = site.call(Some(&key), "GET", "/data/v1/events", "").await;
    assert_eq!(reply.refused(StatusCode::PAYMENT_REQUIRED), DATA_PLAN_ENDED);
    site.subscribe(&recruiter, "company").await;
    site.call(Some(&key), "GET", "/data/v1/events", "")
        .await
        .ok();

    // Only its owner turns a key off, and then it is gone.
    let id = created["id"].as_str().unwrap();
    let other = preview(&db, None).await;
    let path = format!("/premium/api-keys/{id}");
    let reply = site.as_user(&other, "DELETE", &path, "").await;
    assert_eq!(reply.status, StatusCode::NOT_FOUND);
    let reply = site.as_user(&recruiter, "DELETE", &path, "").await;
    assert_eq!(reply.status, StatusCode::NO_CONTENT);
    let reply = site.call(Some(&key), "GET", "/data/v1/events", "").await;
    assert_eq!(reply.refused(StatusCode::UNAUTHORIZED), DATA_KEY_INVALID);
    assert_eq!(site.get(&recruiter, "/premium/api-keys").await, json!([]));
}

#[tokio::test]
async fn a_key_has_its_minute_its_month_and_its_number() {
    let Some(db) = database() else { return };
    let site = Site::new(db.clone()).await;
    let recruiter = preview(&db, None).await;
    site.subscribe(&recruiter, "company").await;

    let key = data_key(&site, &recruiter).await;
    for request in 1..=60 {
        let reply = site.call(Some(&key), "GET", "/data/v1/events", "").await;
        assert_eq!(reply.status, StatusCode::OK, "request {request}");
    }
    let reply = site.call(Some(&key), "GET", "/data/v1/events", "").await;
    assert_eq!(
        reply.refused(StatusCode::TOO_MANY_REQUESTS),
        DATA_MINUTE_LIMIT
    );
    let wait: u64 = reply.headers[header::RETRY_AFTER]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!((1..=60).contains(&wait), "{wait}");

    let key = data_key(&site, &recruiter).await;
    let set = |requests: i64, days_ago: i32| {
        sqlx::query(
            "INSERT INTO public.premium_api_usage (key_id, day, requests) \
             SELECT id, (now() AT TIME ZONE 'UTC')::date - $3, $2 \
             FROM public.premium_api_keys WHERE key_sha256 = $1 \
             ON CONFLICT (key_id, day) DO UPDATE SET requests = EXCLUDED.requests",
        )
        .bind(sha256_hex(&key))
        .bind(requests as i32)
        .bind(days_ago)
        .execute(&db)
    };
    // Last month's requests are another month's.
    set(50_000, 31).await.unwrap();
    set(49_999, 0).await.unwrap();
    site.call(Some(&key), "GET", "/data/v1/events", "")
        .await
        .ok();
    let reply = site.call(Some(&key), "GET", "/data/v1/events", "").await;
    assert_eq!(
        reply.refused(StatusCode::TOO_MANY_REQUESTS),
        DATA_MONTH_LIMIT
    );
    let wait: u64 = reply.headers[header::RETRY_AFTER]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!((1..=31 * 86_400).contains(&wait), "{wait}");

    for _ in 2..PREMIUM.data_api.keys_per_month {
        data_key(&site, &recruiter).await;
    }
    // Turning one off gives no new one the same month.
    let keys = site.get(&recruiter, "/premium/api-keys").await;
    let path = format!("/premium/api-keys/{}", keys[0]["id"].as_str().unwrap());
    site.as_user(&recruiter, "DELETE", &path, "").await;
    let reply = site
        .as_user(&recruiter, "POST", "/premium/api-keys", "")
        .await;
    assert_eq!(
        reply.refused(StatusCode::CONFLICT),
        PREMIUM_API_KEYS_TOO_MANY
    );
}

#[tokio::test]
async fn a_record_is_facts_alone() {
    let Some(db) = database() else { return };
    let _labels = career_labels(&db).await;
    let site = Site::new(db.clone()).await;
    let (school_id, slug) = school(&db).await;
    let club_id = club(&db, school_id, "Fintech Club").await;
    let recruiter = preview(&db, None).await;
    site.subscribe(&recruiter, "company").await;
    let key = data_key(&site, &recruiter).await;
    let facts = Label {
        topics: &["finance"],
        companies: &["RBC"],
        open_to: "own_school",
        ..CAREER
    };
    let title = "RBC night, write to dana.lee@example.com";
    let event_id = event(&db, school_id, "Fintech Club", title, 90, &facts).await;
    let position_id = position(
        &db,
        (school_id, club_id),
        "Analyst (dana.lee@example.com)",
        Some(4),
        &facts,
    )
    .await;

    let names = |record: &Value| -> BTreeSet<String> {
        record.as_object().unwrap().keys().cloned().collect()
    };
    let set = |names: &[&str]| names.iter().map(|name| (*name).to_owned()).collect();
    let shared = [
        "id",
        "title",
        "school",
        "club",
        "place",
        "topics",
        "exam",
        "online",
        "open_to",
        "companies",
        "company_role",
        "url",
        "source_url",
        "updated_at",
    ];
    let events = site.call(Some(&key), "GET", "/data/v1/events", "").await;
    let page = events.ok();
    assert_eq!(page["next_cursor"], Value::Null);
    let record = &page["data"][0];
    let expected: BTreeSet<String> = set(&[&shared[..], &["dates", "timezone"]].concat());
    assert_eq!(names(record), expected);
    assert_eq!(record["id"], event_id);
    assert_eq!(record["title"], "RBC night, write to (email address)");
    assert_eq!(
        record["school"],
        json!({"slug": slug, "name": format!("School {slug}")})
    );
    assert_eq!(record["place"], "Room 1");
    assert_eq!(record["timezone"], "America/Toronto");
    assert_eq!(record["dates"].as_array().unwrap().len(), 1);
    assert_eq!(names(&record["dates"][0]), set(&["starts_at", "ends_at"]));
    assert_eq!(record["companies"], json!(["RBC"]));
    assert_eq!(
        record["url"],
        format!("https://{slug}.wat2do.io/events/{event_id}")
    );

    let positions = site.call(Some(&key), "GET", "/data/v1/positions", "").await;
    let record = &positions.ok()["data"][0];
    let expected: BTreeSet<String> = set(&[
        &shared[..],
        &[
            "position_type",
            "is_paid",
            "deadline_date",
            "deadline_at",
            "closes_on",
        ],
    ]
    .concat());
    assert_eq!(names(record), expected);
    assert_eq!(record["id"], position_id);
    assert_eq!(record["title"], "Analyst ((email address))");
    assert_eq!(
        record["url"],
        format!("https://{slug}.wat2do.io/clubs/{club_id}")
    );

    let sample = site
        .as_user(&recruiter, "GET", "/premium/data-sample", "")
        .await;
    assert_eq!(sample.ok(), page["data"][0]);
    for reply in [events, positions, sample] {
        for never in ["THE-CAPTION", "THE-PICTURE", "@example.com"] {
            assert!(!reply.text.contains(never), "{never}: {}", reply.text);
        }
    }
}

#[tokio::test]
async fn the_company_data_pages_by_cursor_and_narrows() {
    let Some(db) = database() else { return };
    let _labels = career_labels(&db).await;
    let site = Site::new(db.clone()).await;
    let (school_id, slug) = school(&db).await;
    let (other, _) = school(&db).await;
    let recruiter = preview(&db, None).await;
    site.subscribe(&recruiter, "company").await;
    let key = data_key(&site, &recruiter).await;
    let mut made = Vec::new();
    for number in 0..103 {
        let title = format!("Event {number}");
        made.push(event(&db, school_id, "Tech Club", &title, 60, &CAREER).await);
    }
    let read = async |query: &str| {
        let path = format!("/data/v1/events?{query}");
        site.call(Some(&key), "GET", &path, "").await.ok()
    };
    let ids = |page: &Value| -> Vec<i64> {
        page["data"]
            .as_array()
            .unwrap()
            .iter()
            .map(|record| record["id"].as_i64().unwrap())
            .collect()
    };
    let first = read("").await;
    assert_eq!(ids(&first), made[..100]);
    let cursor = first["next_cursor"].as_str().unwrap();
    let last = read(&format!("cursor={cursor}")).await;
    assert_eq!(ids(&last), made[100..]);
    assert_eq!(last["next_cursor"], Value::Null);

    let bank = Label {
        topics: &["finance"],
        companies: &["Royal Bank of Canada"],
        online: true,
        open_to: "everyone",
        ..CAREER
    };
    let late = event(&db, other, "Finance Club", "Bank night", 3 * 24 * 60, &bank).await;
    let tomorrow = (Utc::now() + Duration::days(1))
        .to_rfc3339()
        .replace('+', "%2B");
    for narrowed in [
        "topic=finance".to_owned(),
        "online=true".to_owned(),
        "open_to=everyone".to_owned(),
        "company=royal+bank".to_owned(),
        format!("starts_after={tomorrow}"),
    ] {
        assert_eq!(ids(&read(&narrowed).await), [late], "{narrowed}");
    }
    let before = read(&format!("starts_before={tomorrow}&school={slug}")).await;
    assert_eq!(ids(&before), made[..100]);
    assert_eq!(
        ids(&read(&format!("updated_after={tomorrow}")).await),
        [0i64; 0]
    );
    let refused = site
        .call(
            Some(&key),
            "GET",
            "/data/v1/events?starts_after=tomorrow",
            "",
        )
        .await;
    assert_eq!(refused.status, StatusCode::UNPROCESSABLE_ENTITY);
}

// --- Paying ------------------------------------------------------------------

#[tokio::test]
async fn paying_starts_at_stripe_and_comes_back_to_the_page_it_left() {
    let Some(db) = database() else { return };
    let site = Site::new(db.clone()).await;
    let student = preview(&db, None).await;
    let month = r#"{"plan":"month"}"#;
    // Nothing is asked of Stripe about somebody who never went there.
    let billing = site.get(&student, "/premium/billing").await;
    assert_eq!(
        billing,
        json!({"membership": null, "company": null, "card": null, "invoices": []})
    );
    assert!(site.calls().is_empty());

    for (origin, home) in [
        ("https://uwaterloo.wat2do.io", "https://uwaterloo.wat2do.io"),
        // Any other address is not ours to come back to.
        ("https://uwaterloo.evil.example", "https://wat2do.io"),
        ("https://no-such-school.wat2do.io", "https://wat2do.io"),
        ("http://uwaterloo.wat2do.io", "https://wat2do.io"),
        ("null", "https://wat2do.io"),
    ] {
        let reply = site
            .call_from(
                origin,
                Some(&token(&student)),
                "POST",
                "/premium/checkout",
                month,
            )
            .await
            .ok();
        let books = site.books.lock().unwrap();
        // The page opened before it no longer takes a payment.
        assert_eq!(books.sessions.len(), 1, "{origin}");
        let session = &books.sessions[0];
        assert_eq!(reply["url"], session["url"]);
        assert_eq!(
            session["success_url"],
            format!("{home}/wat2offer?joined=1"),
            "{origin}"
        );
        assert_eq!(
            session["cancel_url"],
            format!("{home}/wat2offer?unpaid=1"),
            "{origin}"
        );
    }
    // Somebody with a school comes back to the page they were on too, whose
    // browser storage remembers them, and to their school's only from nowhere of ours.
    let waterloo: i32 =
        sqlx::query_scalar("SELECT id FROM public.schools WHERE slug = 'uwaterloo'")
            .fetch_one(&db)
            .await
            .unwrap();
    let waterloo = preview(&db, Some(waterloo)).await;
    for (origin, home) in [
        ("https://wat2do.io", "https://wat2do.io"),
        (
            "https://wat2do.io.evil.example",
            "https://uwaterloo.wat2do.io",
        ),
    ] {
        let body = r#"{"plan":"company"}"#;
        site.call_from(
            origin,
            Some(&token(&waterloo)),
            "POST",
            "/premium/checkout",
            body,
        )
        .await
        .ok();
        let session = site.books.lock().unwrap().sessions.pop().unwrap();
        assert_eq!(session["success_url"], format!("{home}/data?joined=1"));
        assert_eq!(session["cancel_url"], format!("{home}/data?unpaid=1"));
    }
    // Two clicks at once leave one page too.
    let (one, other) = tokio::join!(
        site.as_user(&student, "POST", "/premium/checkout", month),
        site.as_user(&student, "POST", "/premium/checkout", r#"{"plan":"term"}"#),
    );
    let open = site.books.lock().unwrap().sessions.clone();
    assert_eq!(open.len(), 1);
    let urls = [one.ok()["url"].clone(), other.ok()["url"].clone()];
    assert!(urls.contains(&open[0]["url"]));
    let id = student.id.to_string();
    let made = |call: &&String| call.starts_with("POST /customers ") && call.contains(&id);
    assert_eq!(site.calls().iter().filter(made).count(), 1);

    let reply = site
        .call_from(
            "https://uwaterloo.wat2do.io",
            Some(&token(&student)),
            "POST",
            "/premium/billing/portal",
            "",
        )
        .await
        .ok();
    assert_eq!(
        reply["url"],
        "https://billing.stripe.com/https://uwaterloo.wat2do.io/profile?tab=billing"
    );

    // The portal's settings are made once, by two first clicks at once too, and
    // again only when they change.
    let portal = async || {
        site.as_user(&student, "POST", "/premium/billing/portal", "")
            .await
            .ok()
    };
    portal().await;
    let made = |site: &Site| {
        let making = "POST /billing_portal/configurations ";
        let calls = site.calls();
        calls.iter().filter(|call| call.starts_with(making)).count()
    };
    assert_eq!(made(&site), 1);
    site.books.lock().unwrap().portals.clear();
    tokio::join!(portal(), portal());
    assert_eq!(site.books.lock().unwrap().portals.len(), 1);
    site.books.lock().unwrap().portals[0]["metadata"]["settings"] = json!("older settings");
    let before = made(&site);
    portal().await;
    portal().await;
    assert_eq!(made(&site), before + 1);
    let calls = site.calls();
    let asked = calls
        .iter()
        .find(|call| call.starts_with("POST /billing_portal/configurations "))
        .unwrap();
    for setting in [
        "features%5Bpayment_method_update%5D%5Benabled%5D=true",
        "features%5Binvoice_history%5D%5Benabled%5D=true",
        "features%5Bsubscription_cancel%5D%5Bmode%5D=at_period_end",
        "features%5Bsubscription_update%5D%5Benabled%5D=false",
        "features%5Bcustomer_update%5D%5Benabled%5D=false",
        "privacy_policy_url%5D=https%3A%2F%2Fwat2do.io%2Fdata-policy",
    ] {
        assert!(asked.contains(setting), "{setting}: {asked}");
    }

    // The student plans are one thing in two lengths; the company plan is another.
    site.subscribe(&student, "month").await;
    for plan in [month, r#"{"plan":"term"}"#] {
        let reply = site
            .as_user(&student, "POST", "/premium/checkout", plan)
            .await;
        assert_eq!(reply.refused(StatusCode::CONFLICT), PREMIUM_PLAN_RUNNING);
    }
    let company = r#"{"plan":"company"}"#;
    site.as_user(&student, "POST", "/premium/checkout", company)
        .await
        .ok();
    for bad in [
        "",
        "{}",
        r#"{"plan":"year"}"#,
        r#"{"plan":"month","price":1}"#,
        r#"{"plan":"month","from":1}"#,
    ] {
        let reply = site
            .as_user(&student, "POST", "/premium/checkout", bad)
            .await;
        assert_eq!(reply.status, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
    }
}

#[tokio::test]
async fn nobody_pays_with_a_live_key_before_the_tier_opens() {
    let Some(db) = database() else { return };
    for key in ["sk_live_stand_in", "rk_live_stand_in", ""] {
        let site = Site::with_key(db.clone(), key).await;
        let student = preview(&db, None).await;
        assert_eq!(site.get(&student, "/premium").await["test_mode"], false);
        for (path, body) in [
            ("/premium/checkout", r#"{"plan":"month"}"#),
            ("/premium/billing/cancel", r#"{"plan":"month"}"#),
        ] {
            let reply = site.as_user(&student, "POST", path, body).await;
            assert_eq!(reply.json()["detail"], PREMIUM_PAYMENTS_OFF, "{path}");
            assert!(reply.status.is_client_error());
        }
        assert!(site.calls().is_empty(), "{key} reached Stripe");
    }
}

#[tokio::test]
async fn a_webhook_only_says_when_to_ask_stripe_again() {
    let Some(db) = database() else { return };
    let site = Site::new(db.clone()).await;
    let student = preview(&db, None).await;
    let id = site.subscribe(&student, "month").await;
    let customer = format!("cus_{}", student.id);
    let access = async || site.get(&student, "/premium").await["access"].clone();
    assert_eq!(access().await, "member");

    // Twice, and with a body that claims something else: the same one row.
    let lie = json!({"customer": customer, "status": "canceled", "id": id});
    for _ in 0..2 {
        let reply = site
            .webhook("customer.subscription.updated", lie.clone())
            .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(
            site.kept(&student).await,
            [(id.clone(), "active".into(), None)]
        );
    }

    // It ends. An older event that arrives after changes nothing.
    let ended = Utc::now().timestamp();
    site.change(&id, |plan| {
        plan["status"] = json!("canceled");
        plan["ended_at"] = json!(ended);
    });
    let body = json!({"customer": customer});
    site.webhook("customer.subscription.deleted", body.clone())
        .await;
    assert_eq!(access().await, "none");
    let old = json!({"customer": customer, "status": "active", "id": id});
    site.webhook("invoice.paid", old).await;
    let gone = (
        id.clone(),
        "canceled".to_owned(),
        DateTime::from_timestamp(ended, 0),
    );
    assert_eq!(site.kept(&student).await, std::slice::from_ref(&gone));
    assert_eq!(access().await, "none");

    // An answer Stripe gave before the one kept never replaces it.
    sqlx::query(
        "UPDATE public.premium_memberships SET read_at = now() + interval '1 hour' \
         WHERE user_id = $1",
    )
    .bind(student.id)
    .execute(&db)
    .await
    .unwrap();
    site.change(&id, |plan| {
        plan["status"] = json!("active");
        plan["ended_at"] = Value::Null;
    });
    let stripe = Stripe::new(site.state.settings).unwrap();
    memberships::sync(&db, &stripe, student.id, &customer)
        .await
        .unwrap();
    assert_eq!(site.kept(&student).await, [gone]);

    // Somebody else's customer and other news are nothing to us, and are not sent again.
    for (kind, object) in [
        (
            "customer.subscription.updated",
            json!({"customer": "cus_unknown"}),
        ),
        ("checkout.session.completed", json!({"customer": null})),
        ("payout.paid", json!({"customer": customer})),
    ] {
        let before = site.calls().len();
        assert_eq!(site.webhook(kind, object).await.status, StatusCode::OK);
        assert_eq!(site.calls().len(), before, "{kind}");
    }
    // While Stripe can't be asked, the event is to come again.
    site.books.lock().unwrap().down = true;
    let reply = site.webhook("invoice.paid", body.clone()).await;
    assert!(reply.status.is_server_error(), "{}", reply.status);
    site.books.lock().unwrap().down = false;

    let payload = json!({"type": "invoice.paid", "data": {"object": body}}).to_string();
    let now = Utc::now().timestamp();
    let before = site.calls().len();
    for signature in [
        String::new(),
        signed("whsec_other", now, &payload),
        signed(WEBHOOK_SECRET, now - 3600, &payload),
    ] {
        let reply = site.signed_webhook(&payload, &signature).await;
        assert!(reply.status.is_client_error(), "{}", reply.status);
    }
    assert_eq!(site.calls().len(), before);
}

#[tokio::test]
async fn a_late_payment_keeps_the_lists_open_for_three_days() {
    let Some(db) = database() else { return };
    let site = Site::new(db.clone()).await;
    let student = preview(&db, None).await;
    let id = site.subscribe(&student, "month").await;
    let customer = json!({"customer": format!("cus_{}", student.id)});
    // How long ago the last invoice was made, and how far off the period's end is: a late
    // one's can be weeks from now, as the period may be the one that is not paid for.
    for (status, billed, ends, access, pay_by) in [
        ("past_due", 2, 28, "member", Some(1)),
        ("past_due", 4, 26, "none", Some(-1)),
        ("past_due", 2, -2, "member", Some(1)),
        ("past_due", 4, -4, "none", Some(-1)),
        ("active", 30, -2, "member", None),
        ("active", 30, -4, "none", None),
        ("unpaid", 20, 10, "none", None),
        ("incomplete", 0, 30, "none", None),
        ("trialing", 0, 10, "member", None),
    ] {
        let now = Utc::now();
        site.change(&id, |plan| {
            plan["status"] = json!(status);
            plan["latest_invoice"] =
                json!({"id": "in_1", "created": (now - Duration::days(billed)).timestamp()});
            plan["items"]["data"][0]["current_period_end"] =
                json!((now + Duration::days(ends)).timestamp());
        });
        site.webhook("invoice.payment_failed", customer.clone())
            .await;
        let tier = site.get(&student, "/premium").await;
        assert_eq!(tier["access"], access, "{status}, {billed} days");
        let billing = site.get(&student, "/premium/billing").await;
        let expected = pay_by.map_or(Value::Null, |days| {
            let at = DateTime::from_timestamp((now + Duration::days(days)).timestamp(), 0);
            json!(at.unwrap().to_rfc3339_opts(SecondsFormat::Secs, true))
        });
        assert_eq!(billing["membership"]["pay_by"], expected, "{status}");
        // A late one still shows its way to be paid; a first payment that failed is no plan.
        let me = site.get(&student, "/users/me").await;
        assert_eq!(me["premium_member"], status != "incomplete", "{status}");
        assert_eq!(me["premium_billing"], status != "incomplete", "{status}");
    }
}

#[tokio::test]
async fn a_plan_stops_at_the_end_of_what_is_paid_and_can_go_on() {
    let Some(db) = database() else { return };
    let site = Site::new(db.clone()).await;
    let student = preview(&db, None).await;
    let month = r#"{"plan":"month"}"#;
    let reply = site
        .as_user(&student, "POST", "/premium/billing/cancel", month)
        .await;
    assert_eq!(reply.json()["detail"], PREMIUM_PLAN_NOT_RUNNING);
    let id = site.subscribe(&student, "month").await;
    site.books.lock().unwrap().invoices.extend([
        json!({"customer": format!("cus_{}", student.id), "created": 1_800_000_000, "total": 500,
            "currency": "cad", "status": "paid", "hosted_invoice_url": "https://invoice.stripe.com/1"}),
        json!({"customer": format!("cus_{}", student.id), "created": 1_800_000_000, "total": 500,
            "currency": "cad", "status": "draft", "hosted_invoice_url": null}),
        json!({"customer": "cus_somebody_else", "created": 1_800_000_000, "total": 9900,
            "currency": "cad", "status": "paid", "hosted_invoice_url": null}),
    ]);

    let billing = site.get(&student, "/premium/billing").await;
    let plan = &billing["membership"];
    assert_eq!(plan["plan"], "month");
    assert_eq!(plan["status"], "active");
    assert_eq!(plan["price_cents"], 500);
    assert_eq!(plan["ends_at"], Value::Null);
    let paid_until = plan["renews_at"].clone();
    assert!(paid_until.is_string());
    assert_eq!(billing["company"], Value::Null);
    assert_eq!(
        billing["card"],
        json!({"brand": "visa", "last4": "4242", "exp": "04/30"})
    );
    assert_eq!(
        billing["invoices"],
        json!([{"date": "2027-01-15T08:00:00Z", "plan": null, "amount_cents": 500,
            "refunded_cents": 0, "currency": "cad", "status": "paid",
            "url": "https://invoice.stripe.com/1"}])
    );

    // Stripe keeps a stop as a flag, or as a date when its own page set it.
    for by_date in [false, true] {
        let cancelled = if by_date {
            let ends = Utc::now() + Duration::days(9);
            site.change(&id, |plan| plan["cancel_at"] = json!(ends.timestamp()));
            site.get(&student, "/premium/billing").await
        } else {
            site.as_user(&student, "POST", "/premium/billing/cancel", month)
                .await
                .ok()
        };
        let plan = &cancelled["membership"];
        assert_eq!(plan["status"], "active");
        assert_eq!(plan["renews_at"], Value::Null);
        assert_eq!(plan["ends_at"] == paid_until, !by_date);
        // What is paid for stays open.
        assert_eq!(site.get(&student, "/premium").await["access"], "member");
        let resumed = site
            .as_user(&student, "POST", "/premium/billing/resume", month)
            .await
            .ok();
        assert_eq!(resumed["membership"]["renews_at"], paid_until);
        assert_eq!(resumed["membership"]["ends_at"], Value::Null);
    }
    let calls = site.calls();
    assert!(!calls.iter().any(|call| call.starts_with("DELETE")));
    let company = r#"{"plan":"company"}"#;
    let reply = site
        .as_user(&student, "POST", "/premium/billing/cancel", company)
        .await;
    assert_eq!(reply.json()["detail"], PREMIUM_PLAN_NOT_RUNNING);
}

#[tokio::test]
async fn each_payment_says_what_it_was_for_and_what_came_back() {
    let Some(db) = database() else { return };
    let site = Site::new(db.clone()).await;
    let student = preview(&db, None).await;
    let term = site.subscribe(&student, "term").await;
    let company = site.subscribe(&student, "company").await;
    let customer = format!("cus_{}", student.id);
    let invoice = |subscription: Option<&str>, status: &str, cents: i64, payments: &[&str]| {
        let payments: Vec<Value> = payments
            .iter()
            .map(|intent| json!({"payment": {"type": "payment_intent", "payment_intent": intent}}))
            .collect();
        json!({
            "customer": customer, "created": 1_800_000_000, "currency": "cad", "status": status,
            "total": cents, "amount_paid": if status == "paid" { cents } else { 0 },
            "parent": subscription.map(|id| json!({"subscription_details": {"subscription": id}})),
            "payments": {"data": payments}, "hosted_invoice_url": "https://invoice.stripe.com/1",
        })
    };
    let charge = |intent: Option<&str>, refunded: i64| json!({"customer": customer, "payment_intent": intent, "amount_refunded": refunded});
    {
        let mut books = site.books.lock().unwrap();
        books.invoices.extend([
            invoice(Some(&term), "paid", 1200, &["pi_kept"]),
            invoice(Some(&term), "paid", 1200, &["pi_failed", "pi_back"]),
            invoice(Some(&company), "paid", 9900, &["pi_part"]),
            invoice(Some(&company), "open", 9900, &["pi_declined"]),
            invoice(Some("sub_of_no_plan"), "void", 700, &[]),
            invoice(None, "paid", 0, &[]),
        ]);
        books.charges.extend([
            charge(Some("pi_kept"), 0),
            charge(Some("pi_back"), 1200),
            charge(Some("pi_part"), 900),
            charge(Some("pi_declined"), 0),
            // One that no invoice here was paid with.
            charge(None, 500),
        ]);
    }
    let billing = site.get(&student, "/premium/billing").await;
    let shown: Vec<_> = billing["invoices"]
        .as_array()
        .unwrap()
        .iter()
        .map(|invoice| {
            json!([
                invoice["plan"],
                invoice["status"],
                invoice["amount_cents"],
                invoice["refunded_cents"]
            ])
        })
        .collect();
    assert_eq!(
        json!(shown),
        json!([
            ["term", "paid", 1200, 0],
            ["term", "refunded", 1200, 1200],
            ["company", "paid", 9900, 900],
            ["company", "open", 9900, 0],
            [null, "void", 700, 0],
            [null, "paid", 0, 0],
        ])
    );
}

// --- The links it is advertised with -----------------------------------------

/// A link of ours. Its code.
async fn link(db: &PgPool) -> String {
    let code = format!("test-{}", &Uuid::new_v4().simple().to_string()[..12]);
    sqlx::query("INSERT INTO public.premium_links (code, label) VALUES ($1, 'A test')")
        .bind(&code)
        .execute(db)
        .await
        .unwrap();
    code
}

/// What is counted of these links: the code, whether it was today, how many.
async fn visits(db: &PgPool, codes: &[&str]) -> Vec<(String, bool, i32)> {
    sqlx::query_as(
        "SELECT code, day = (now() AT TIME ZONE 'utc')::date, visits \
         FROM public.premium_link_days WHERE code = ANY($1) ORDER BY code",
    )
    .bind(codes)
    .fetch_all(db)
    .await
    .unwrap()
}

#[tokio::test]
async fn a_visit_by_a_link_of_ours_is_counted_and_nothing_else() {
    let Some(db) = database() else { return };
    let site = Site::opened(db.clone(), "sk_test_stand_in").await;
    let code = link(&db).await;
    let visit = async |body: String| site.call(None, "POST", "/premium/visits", &body).await;
    for _ in 0..3 {
        let reply = visit(json!({"from": code}).to_string()).await;
        assert_eq!(reply.status, StatusCode::NO_CONTENT, "{}", reply.text);
    }
    let strange = [
        "no-such-link",
        "",
        "x",
        "UPPER",
        "a b",
        "\0",
        "caf\u{e9}",
        "'; DROP TABLE premium_links; --",
        &"a".repeat(33),
        &format!("{code} "),
        &code.to_uppercase(),
    ];
    for from in strange {
        let reply = visit(json!({"from": from}).to_string()).await;
        // Nobody learns from the answer which codes there are.
        assert_eq!(reply.status, StatusCode::NO_CONTENT, "{from:?}");
        assert_eq!(reply.text, "", "{from:?}");
    }
    assert_eq!(visits(&db, &[&code]).await, [(code.clone(), true, 3)]);
    // Postgres itself takes no zero byte, not even to look for one.
    let strange: Vec<&str> = strange
        .into_iter()
        .filter(|from| !from.contains('\0'))
        .collect();
    let counted = visits(&db, &strange).await;
    assert!(counted.is_empty(), "{counted:?}");
    for bad in [
        "",
        "{}",
        r#"{"from":null}"#,
        r#"{"from":7}"#,
        r#"{"from":"ab","user":"me"}"#,
    ] {
        let reply = visit(bad.to_owned()).await;
        assert_eq!(reply.status, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
    }

    // One address counts only so often; another one still does.
    let limit = PREMIUM.visit_rate_limit.maximum_requests;
    let from_one_address = async || {
        let request = Request::builder()
            .method("POST")
            .uri("/premium/visits")
            .header(header::CONTENT_TYPE, "application/json")
            .extension(Peer("one-address".into()))
            .body(Body::from(json!({"from": code}).to_string()))
            .unwrap();
        site.send(request).await.status
    };
    for _ in 0..limit {
        assert_eq!(from_one_address().await, StatusCode::NO_CONTENT);
    }
    assert_eq!(from_one_address().await, StatusCode::TOO_MANY_REQUESTS);
    let counted = visits(&db, &[&code]).await;
    assert_eq!(counted[0].2, 3 + i32::try_from(limit).unwrap());
    let reply = visit(json!({"from": code}).to_string()).await;
    assert_eq!(reply.status, StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn a_membership_keeps_the_link_its_owner_came_by() {
    let Some(db) = database() else { return };
    let site = Site::new(db.clone()).await;
    let student = preview(&db, None).await;
    let code = link(&db).await;
    let metadata = async |body: Value| {
        site.as_user(&student, "POST", "/premium/checkout", &body.to_string())
            .await
            .ok();
        let books = site.books.lock().unwrap();
        let session = books.sessions.last().unwrap().clone();
        // The subscription carries it, as that is what is read back from Stripe.
        assert_eq!(
            session["metadata"],
            session["subscription_data"]["metadata"]
        );
        session["metadata"].clone()
    };
    for from in [json!(null), json!("no-such-link"), json!("\0"), json!("")] {
        let sent = metadata(json!({"plan": "month", "from": from})).await;
        assert_eq!(sent, json!({"plan": "month", "link_code": null}), "{from}");
    }
    let sent = metadata(json!({"plan": "term", "from": code})).await;
    assert_eq!(sent, json!({"plan": "term", "link_code": code}));

    let kept = async |id: &str| -> Option<String> {
        sqlx::query_scalar(
            "SELECT link_code FROM public.premium_memberships WHERE stripe_subscription_id = $1",
        )
        .bind(id)
        .fetch_one(&db)
        .await
        .unwrap()
    };
    let id = site.subscribe(&student, "term").await;
    assert_eq!(kept(&id).await, None);
    let paid = json!({"customer": format!("cus_{}", student.id)});
    // A code whose row is gone is dropped rather than refused, so the payment still counts.
    for (told, expected) in [
        (json!("gone-by-now"), None),
        (json!(code), Some(code.clone())),
        (json!(code), Some(code.clone())),
    ] {
        site.change(&id, |plan| plan["metadata"]["link_code"] = told.clone());
        let reply = site
            .webhook("checkout.session.completed", paid.clone())
            .await;
        assert_eq!(reply.status, StatusCode::OK, "{}", reply.text);
        assert_eq!(kept(&id).await, expected, "{told}");
    }
    assert_eq!(site.get(&student, "/premium").await["access"], "member");
}

// --- Once it is open ---------------------------------------------------------

#[tokio::test]
async fn one_switch_opens_the_tier_to_everybody() {
    let Some(db) = database() else { return };
    let _labels = career_labels(&db).await;
    // Then real cards pay, so a live key works.
    let site = Site::opened(db.clone(), "sk_live_stand_in").await;
    let (home, _) = school(&db).await;
    for number in 1..=5 {
        let title = format!("Career night {number}");
        event(&db, home, "Robotics", &title, number * 60, &CAREER).await;
    }
    let student = person(&db, "example.com", "user", Some(home)).await;
    let account_only = ["/checkout", "/billing", "/api-keys"];
    for (method, path, body) in ROUTES {
        for token in [None, Some("nonsense")] {
            let reply = site.call(token, method, path, body).await;
            let for_accounts = account_only.iter().any(|part| path.contains(part));
            let expected = match (for_accounts, path) {
                (true, _) => StatusCode::UNAUTHORIZED,
                (false, "/premium/visits") => StatusCode::NO_CONTENT,
                (false, _) => StatusCode::OK,
            };
            assert_eq!(reply.status, expected, "{method} {path}: {}", reply.text);
        }
    }
    let tier = site.call(None, "GET", "/premium", "").await.ok();
    assert_eq!(tier["access"], "none");
    assert_eq!(tier["test_mode"], false);
    assert_eq!(
        tier["counts"]["events"],
        json!({"total": 5, "at_school": 0, "online": 0, "open": 0})
    );
    let page = site.call(None, "GET", "/premium/events", "").await.ok();
    assert_eq!(page["items"].as_array().unwrap().len(), 3);
    assert_eq!(page["total"], 5);
    assert_eq!(page["locked"], true);

    // Anybody with an account can join.
    let tier = site.get(&student, "/premium").await;
    assert_eq!(tier["counts"]["events"]["at_school"], 5);
    let month = r#"{"plan":"month"}"#;
    site.as_user(&student, "POST", "/premium/checkout", month)
        .await
        .ok();
    site.subscribe(&student, "month").await;
    site.subscribe(&student, "company").await;
    assert_eq!(site.get(&student, "/premium").await["access"], "member");
    assert_eq!(site.get(&student, "/premium/events").await["locked"], false);
    let key = data_key(&site, &student).await;
    let data = "/data/v1/events";
    site.call(Some(&key), "GET", data, "").await.ok();

    // And closed again, nobody can tell there ever was anything.
    let closed = Site::new(db.clone()).await;
    for token in [None, Some(token(&student))] {
        let reply = closed.call(token.as_deref(), "GET", "/premium", "").await;
        assert_eq!(reply.status, StatusCode::NOT_FOUND);
    }
    let reply = closed.call(Some(&key), "GET", data, "").await;
    assert_eq!(reply.refused(StatusCode::UNAUTHORIZED), DATA_KEY_INVALID);
    let me = closed.get(&student, "/users/me").await;
    assert_eq!(me["premium_member"], false);
    assert_eq!(me["premium_billing"], false);
}

#[tokio::test]
async fn an_account_says_what_it_has_of_the_tier() {
    let Some(db) = database() else { return };
    let site = Site::new(db.clone()).await;
    let flags = async |user: &User| {
        let me = site.get(user, "/users/me").await;
        [me["premium_member"].clone(), me["premium_billing"].clone()]
    };
    let student = preview(&db, None).await;
    assert_eq!(flags(&student).await, [false, false]);
    let id = site.subscribe(&student, "month").await;
    assert_eq!(flags(&student).await, [true, true]);
    // Cancelled but still paid for, then over.
    let month = r#"{"plan":"month"}"#;
    site.as_user(&student, "POST", "/premium/billing/cancel", month)
        .await
        .ok();
    assert_eq!(flags(&student).await, [true, true]);
    site.change(&id, |plan| {
        plan["status"] = json!("canceled");
        plan["ended_at"] = json!(Utc::now().timestamp());
    });
    let ended = json!({"customer": format!("cus_{}", student.id)});
    site.webhook("customer.subscription.deleted", ended).await;
    assert_eq!(flags(&student).await, [false, true]);
    // The company data is no student membership.
    let recruiter = preview(&db, None).await;
    site.subscribe(&recruiter, "company").await;
    assert_eq!(flags(&recruiter).await, [false, true]);
}

#[tokio::test]
async fn an_account_whose_plan_renews_cannot_be_deleted() {
    let Some(db) = database() else { return };
    let site = Site::new(db.clone()).await;
    let admin = person(&db, "example.com", "admin", None).await;
    let student = preview(&db, None).await;
    site.subscribe(&student, "month").await;
    site.subscribe(&student, "company").await;
    data_key(&site, &student).await;
    let path = format!("/users/{}", student.id);
    let refused = site.as_user(&admin, "DELETE", &path, "").await;
    assert_eq!(refused.json()["detail"], USER_HAS_MEMBERSHIP);
    for plan in [r#"{"plan":"month"}"#, r#"{"plan":"company"}"#] {
        let reply = site.as_user(&admin, "DELETE", &path, "").await;
        assert!(reply.status.is_client_error(), "{}", reply.status);
        site.as_user(&student, "POST", "/premium/billing/cancel", plan)
            .await
            .ok();
    }
    let reply = site.as_user(&admin, "DELETE", &path, "").await;
    assert!(reply.status.is_success(), "{}", reply.text);
    for table in [
        "premium_customers",
        "premium_memberships",
        "premium_api_keys",
    ] {
        let left: i64 = sqlx::query_scalar(&format!(
            "SELECT count(*) FROM public.{table} WHERE user_id = $1"
        ))
        .bind(student.id)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(left, 0, "{table}");
    }
}
