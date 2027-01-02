//! The event chats through their own routes, against a real Postgres loaded
//! with our schema and the same live delivery a server runs.
//!
//! They run only when `WAT2DO_TEST_DATABASE_URL` names that database (CI's
//! "Rust database tests" job); without it each test returns at once.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::body::{Body, BodyDataStream};
use axum::http::{Request, StatusCode, header};
use chrono::Utc;
use futures_util::StreamExt;
use futures_util::future::join_all;
use http_body_util::BodyExt;
use serde_json::{Value, json};
use sqlx::PgPool;
use tower::ServiceExt;
use uuid::Uuid;

use super::live;
use super::rooms::Change;
use crate::api::auth::User;
use crate::api::auth::test_tokens::{access_token, claims, sign};
use crate::api::client_ip::Peer;
use crate::api::test_database::{database, peer};
use crate::api::{AppState, app, openapi, router};
use crate::controlbox::EVENT_CHATS;
use crate::ingestion::stop::Stop;
use crate::settings::{Settings, test_settings};

/// One API server with its live delivery running.
struct Server {
    state: AppState,
    stop: Stop,
}

struct Reply {
    status: StatusCode,
    text: String,
}

impl Reply {
    fn json(&self) -> Value {
        serde_json::from_str(&self.text).unwrap_or_else(|_| panic!("not JSON: {}", self.text))
    }

    fn ok(&self) -> Value {
        assert!(self.status.is_success(), "{} {}", self.status, self.text);
        if self.text.is_empty() {
            Value::Null
        } else {
            self.json()
        }
    }

    /// The refusal's code.
    fn refused(&self) -> String {
        assert_eq!(self.status, StatusCode::BAD_REQUEST, "{}", self.text);
        self.json()["code"].as_str().unwrap().to_owned()
    }
}

impl Server {
    async fn start(db: &PgPool) -> Self {
        let settings: &'static Settings = Box::leak(Box::new(test_settings(&[])));
        let state = AppState::new(settings, db.clone(), None).unwrap();
        assert!(!state.event_chats_open, "it ships closed");
        let stop = Stop::default();
        // The first thing everybody hears is that the server began to listen.
        let mut seat = state.chat_rooms.join(0, Uuid::new_v4()).unwrap();
        tokio::spawn(live::run(state.clone(), stop.clone()));
        let begun = tokio::time::timeout(Duration::from_secs(20), seat.next()).await;
        assert!(matches!(begun, Ok(Change::Lost)));
        Self { state, stop }
    }

    /// As a release stops it: open chats end, no new one begins.
    fn stop(&self) {
        self.state.chat_rooms.close();
        self.stop.set();
    }

    async fn request(
        &self,
        token: Option<&str>,
        method: &str,
        path: &str,
        body: &Value,
    ) -> axum::response::Response {
        let mut request = Request::builder()
            .method(method)
            .uri(path)
            .header(header::HOST, "testserver")
            .header(header::CONTENT_TYPE, "application/json");
        if let Some(token) = token {
            request = request.header(header::AUTHORIZATION, format!("Bearer {token}"));
        }
        let body = if body.is_null() {
            Body::empty()
        } else {
            Body::from(body.to_string())
        };
        let mut request = request.body(body).unwrap();
        request.extensions_mut().insert(Peer(peer()));
        app(router(self.state.clone()))
            .oneshot(request)
            .await
            .unwrap()
    }

    async fn call(&self, token: Option<&str>, method: &str, path: &str, body: Value) -> Reply {
        let response = self.request(token, method, path, &body).await;
        let status = response.status();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        Reply {
            status,
            text: String::from_utf8(body.to_vec()).unwrap(),
        }
    }

    async fn as_user(&self, user: &User, method: &str, path: &str, body: Value) -> Reply {
        self.call(Some(&token(user)), method, path, body).await
    }

    async fn chat(&self, user: &User, event_id: i64) -> Value {
        let path = format!("/event-chats/{event_id}");
        self.as_user(user, "GET", &path, Value::Null).await.ok()
    }

    async fn say(&self, user: &User, event_id: i64, id: Uuid, body: &str) -> Reply {
        let path = format!("/event-chats/{event_id}/messages");
        self.as_user(user, "POST", &path, json!({"id": id, "body": body}))
            .await
    }

    /// Says something new, and the message as its sender sees it.
    async fn said(&self, user: &User, event_id: i64, body: &str) -> Value {
        self.say(user, event_id, Uuid::new_v4(), body).await.ok()["message"].clone()
    }

    /// Does something to one message.
    async fn to(
        &self,
        user: &User,
        event_id: i64,
        method: &str,
        message: &Value,
        what: &str,
        body: Value,
    ) -> Reply {
        let id = message["id"].as_str().unwrap();
        let path = format!("/event-chats/{event_id}/messages/{id}{what}");
        self.as_user(user, method, &path, body).await
    }

    async fn listen(&self, user: &User, event_id: i64, after: Option<i64>) -> Option<Page> {
        let after = after.map_or(String::new(), |after| format!("?after={after}"));
        let path = format!("/event-chats/{event_id}/stream{after}");
        let response = self
            .request(Some(&token(user)), "GET", &path, &Value::Null)
            .await;
        (response.status() == StatusCode::OK).then(|| {
            assert_eq!(response.headers()["content-type"], "text/event-stream");
            Page {
                frames: response.into_body().into_data_stream(),
                buffer: String::new(),
            }
        })
    }
}

/// An open page's connection.
struct Page {
    frames: BodyDataStream,
    buffer: String,
}

impl Page {
    /// What the page is told next; none when the connection ended.
    async fn next(&mut self) -> Option<Value> {
        loop {
            if let Some(end) = self.buffer.find("\n\n") {
                let event: String = self.buffer.drain(..end + 2).collect();
                let data = event.trim_end().strip_prefix("data: ").unwrap();
                return Some(serde_json::from_str(data).unwrap());
            }
            let frame = tokio::time::timeout(Duration::from_secs(20), self.frames.next())
                .await
                .expect("the page is told something");
            self.buffer
                .push_str(std::str::from_utf8(&frame?.unwrap()).unwrap());
        }
    }

    /// The next event, which has to be of this kind.
    async fn told(&mut self, kind: &str) -> Value {
        let event = self.next().await.expect("the connection is open");
        assert_eq!(event["type"], kind, "{event}");
        event
    }
}

/// What a page keeps of a chat, merged the way the site's own page does.
#[derive(Default)]
struct Kept {
    messages: BTreeMap<i64, Value>,
    after: Option<i64>,
}

impl Kept {
    fn take(&mut self, event: &Value) {
        if event["type"] == "joined" {
            if event["fresh"] == true {
                self.messages.clear();
            }
            self.after = self.after.max(event["room"]["revision"].as_i64());
        }
        for message in event["messages"].as_array().into_iter().flatten() {
            let position = message["position"].as_i64().unwrap();
            let revision = message["revision"].as_i64();
            self.after = self.after.max(revision);
            let known = self.messages.get(&position);
            if known.is_none_or(|known| known["revision"].as_i64() < revision) {
                self.messages.insert(position, message.clone());
            }
        }
    }

    fn bodies(&self) -> Vec<String> {
        bodies(&self.messages.values().cloned().collect())
    }
}

fn bodies(messages: &Value) -> Vec<String> {
    messages
        .as_array()
        .unwrap()
        .iter()
        .map(|message| message["body"].as_str().unwrap_or("-").to_owned())
        .collect()
}

fn token(user: &User) -> String {
    access_token(&user.id.to_string())
}

/// An account of `domain`, old enough to send links.
async fn account(db: &PgPool, domain: &str, role: &str) -> User {
    let id = Uuid::new_v4();
    let email = format!("{}@{domain}", id.simple());
    sqlx::query(
        "INSERT INTO public.users (id, email, auth_id, full_name, role, created_at) \
         VALUES ($1, $2, $3, 'Robin Example', $4, now() - interval '30 days')",
    )
    .bind(id)
    .bind(&email)
    .bind(id.to_string())
    .bind(role)
    .execute(db)
    .await
    .unwrap();
    User {
        id,
        email,
        role: role.into(),
        school_id: None,
        school: None,
    }
}

/// Somebody the chats are open to, with a name there, and the id others know.
async fn person(server: &Server, name: &str) -> (User, String) {
    let user = account(&server.state.db, "preview.test", "user").await;
    let id = named(server, &user, name).await;
    (user, id)
}

async fn named(server: &Server, user: &User, name: &str) -> String {
    let body = json!({"name": name, "shows_photo": false});
    let person = server
        .as_user(user, "PUT", "/event-chat-profile", body)
        .await
        .ok();
    assert_eq!(person["name"], name);
    person["id"].as_str().unwrap().to_owned()
}

/// A club's event at `place`, three hours long, `hours` from now: (event, club).
async fn event_at(db: &PgPool, place: &str, hours: i64) -> (i64, i32) {
    let school: i32 = sqlx::query_scalar("SELECT id FROM public.schools WHERE slug = 'uwaterloo'")
        .fetch_one(db)
        .await
        .unwrap();
    let club: i32 = sqlx::query_scalar(
        "INSERT INTO public.clubs (club_name, school_id, status) \
         VALUES ($1, $2, 'approved') RETURNING id",
    )
    .bind(format!("Chat Club {}", Uuid::new_v4().simple()))
    .bind(school)
    .fetch_one(db)
    .await
    .unwrap();
    let id: i32 = sqlx::query_scalar(
        "INSERT INTO public.events (title, location, club, school_id, club_id) \
         VALUES ('Board Games Night', $1, 'Chat Club', $2, $3) RETURNING id",
    )
    .bind(place)
    .bind(school)
    .bind(club)
    .fetch_one(db)
    .await
    .unwrap();
    date(db, id.into(), hours).await;
    (id.into(), club)
}

async fn event(db: &PgPool) -> i64 {
    event_at(db, "SLC 2134", 48).await.0
}

async fn date(db: &PgPool, event_id: i64, hours: i64) {
    let starts = Utc::now() + chrono::Duration::hours(hours);
    sqlx::query(
        "INSERT INTO public.event_dates (event_id, dtstart_utc, dtend_utc) VALUES ($1, $2, $3)",
    )
    .bind(event_id as i32)
    .bind(starts)
    .bind(starts + chrono::Duration::hours(3))
    .execute(db)
    .await
    .unwrap();
}

/// Puts somebody on a club's team.
async fn joins_team(db: &PgPool, club: i32, user: &User) {
    sqlx::query("INSERT INTO public.club_members (club_id, user_id) VALUES ($1, $2)")
        .bind(club)
        .bind(user.id)
        .execute(db)
        .await
        .unwrap();
}

async fn count(db: &PgPool, table: &str, event_id: i64) -> i64 {
    sqlx::query_scalar(&format!(
        "SELECT count(*) FROM public.{table} WHERE event_id = $1"
    ))
    .bind(event_id)
    .fetch_one(db)
    .await
    .unwrap()
}

#[tokio::test]
async fn every_route_is_a_404_to_everybody_the_chats_are_not_open_to() {
    let Some(db) = database() else { return };
    let server = Server::start(&db).await;
    let event_id = event(&db).await;
    let (owner, owner_id) = person(&server, "Sam").await;
    let message = server.said(&owner, event_id, "hello").await;

    let stranger = account(&db, "example.com", "user").await;
    let admin = account(&db, "example.com", "admin").await;
    let mut old = claims(&stranger.id.to_string());
    old["exp"] = json!(Utc::now().timestamp() - 60);
    old["iat"] = json!(Utc::now().timestamp() - 960);
    let tokens = [
        None,
        Some(token(&stranger)),
        Some(token(&admin)),
        Some(access_token(&Uuid::new_v4().to_string())),
    ];
    let paths = openapi().paths.paths;
    let mut asked = 0;
    for (path, item) in paths.iter().filter(|(path, _)| path.contains("event-chat")) {
        let path = path
            .replace("{event_id}", &event_id.to_string())
            .replace("{message_id}", message["id"].as_str().unwrap())
            .replace("{person_id}", &owner_id);
        let methods = [
            ("GET", &item.get),
            ("PUT", &item.put),
            ("POST", &item.post),
            ("PATCH", &item.patch),
            ("DELETE", &item.delete),
        ];
        for (method, _) in methods.iter().filter(|(_, operation)| operation.is_some()) {
            for token in &tokens {
                let reply = server
                    .call(token.as_deref(), method, &path, json!({"anything": 1}))
                    .await;
                assert_eq!(reply.status, StatusCode::NOT_FOUND, "{method} {path}");
                assert_eq!(reply.json(), json!({"detail": "Not Found"}), "{path}");
                asked += 1;
            }
            // A sign-in that ran out is asked for a new one only from who it is open to.
            let reply = server
                .call(Some(&sign(&old)), method, &path, Value::Null)
                .await;
            assert_ne!(reply.status, StatusCode::OK, "{method} {path}");
            assert!(!reply.text.contains("chat"), "{}", reply.text);
        }
    }
    assert_eq!(asked, 16 * tokens.len(), "every route is asked");
    // And nothing of it changed anything.
    assert_eq!(
        bodies(&server.chat(&owner, event_id).await["messages"]),
        ["hello"]
    );
}

#[tokio::test]
async fn once_open_a_visitor_sees_how_many_messages_there_are_and_none_of_them() {
    let Some(db) = database() else { return };
    let mut server = Server::start(&db).await;
    let event_id = event(&db).await;
    let (sam, _) = person(&server, "Sam").await;
    server
        .said(&sam, event_id, "only for people with an account")
        .await;
    server.state.event_chats_open = true;

    let path = format!("/event-chats/{event_id}");
    let reply = server.call(None, "GET", &path, Value::Null).await;
    assert!(!reply.text.contains("only for people"));
    let chat = reply.ok();
    assert_eq!(chat["room"]["message_count"], 1);
    assert_eq!(
        (&chat["viewer"], &chat["messages"]),
        (&Value::Null, &json!([]))
    );
    for (method, path) in [
        ("GET", format!("{path}/stream")),
        ("GET", format!("{path}/messages?before=9")),
        ("POST", format!("{path}/messages")),
    ] {
        let reply = server.call(None, method, &path, Value::Null).await;
        assert_eq!(reply.status, StatusCode::UNAUTHORIZED, "{method} {path}");
    }
    let stranger = account(&db, "example.com", "user").await;
    assert_eq!(
        server.chat(&stranger, event_id).await["messages"][0]["mine"],
        false
    );
}

#[tokio::test]
async fn two_people_talk_and_see_the_same_chat() {
    let Some(db) = database() else { return };
    let server = Server::start(&db).await;
    let event_id = event(&db).await;
    let (sam, sam_id) = person(&server, "Sam").await;
    let (ana, ana_id) = person(&server, "Ana").await;

    let empty = server.chat(&sam, event_id).await;
    assert_eq!(empty["room"]["revision"], 0);
    assert_eq!(empty["viewer"]["suggested_name"], "Robin");
    assert_eq!(
        count(&db, "event_chats", event_id).await,
        0,
        "looking begins no chat"
    );

    let mut anas = server.listen(&ana, event_id, None).await.unwrap();
    assert_eq!(anas.told("joined").await["messages"], json!([]));
    let mut sams = server.listen(&sam, event_id, None).await.unwrap();
    sams.told("joined").await;

    let typing = format!("/event-chats/{event_id}/typing");
    server
        .as_user(&sam, "POST", &typing, Value::Null)
        .await
        .ok();
    assert_eq!(anas.told("typing").await["name"], "Sam");

    let asked = server.said(&sam, event_id, "Is there food?").await;
    assert_eq!(
        (&asked["mine"], &asked["author"]["id"]),
        (&json!(true), &json!(sam_id))
    );
    let heard = anas.told("messages").await;
    assert_eq!(heard["message_count"], 1);
    let heard = &heard["messages"][0];
    assert_eq!(
        (&heard["mine"], &heard["body"]),
        (&json!(false), &json!("Is there food?"))
    );
    assert_eq!(
        heard["author"],
        json!({"id": sam_id, "name": "Sam", "photo_url": null})
    );
    // Sam typed, but is not told so: the next thing Sam hears is the message.
    sams.told("messages").await;

    let path = format!("/event-chats/{event_id}/messages");
    let answer = json!({"id": Uuid::new_v4(), "body": "Pizza!", "reply_to": asked["id"]});
    server.as_user(&ana, "POST", &path, answer).await.ok();
    let heard = sams.told("messages").await["messages"][0].clone();
    assert_eq!(heard["reply"]["body"], "Is there food?");
    assert_eq!(heard["reply"]["name"], "Sam");

    let thumb = json!({"emoji": "👍"});
    server
        .to(&sam, event_id, "PUT", &heard, "/reaction", thumb)
        .await
        .ok();
    let liked = anas.told("messages").await;
    let liked = loop_to(&mut anas, liked, |message| {
        message["reactions"] != json!([])
    })
    .await;
    assert_eq!(
        liked["reactions"],
        json!([{"emoji": "👍", "count": 1, "mine": false}])
    );
    let none = server
        .to(
            &sam,
            event_id,
            "PUT",
            &heard,
            "/reaction",
            json!({"emoji": null}),
        )
        .await
        .ok();
    assert_eq!(none["reactions"], json!([]));

    // Changing and deleting what is quoted changes the quote too.
    server
        .to(
            &sam,
            event_id,
            "PATCH",
            &asked,
            "",
            json!({"body": "Is there free food?"}),
        )
        .await
        .ok();
    let chat = server.chat(&ana, event_id).await;
    assert_eq!(chat["messages"][1]["reply"]["body"], "Is there free food?");
    assert_ne!(chat["messages"][0]["edited_at"], Value::Null);
    server
        .to(&sam, event_id, "DELETE", &asked, "", Value::Null)
        .await
        .ok();
    let chat = server.chat(&ana, event_id).await;
    assert_eq!(chat["messages"][0]["state"], "deleted");
    assert_eq!(chat["messages"][1]["reply"]["body"], Value::Null);
    assert!(
        !chat.to_string().contains("free food"),
        "its words are gone"
    );
    let kept: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM public.event_chat_messages WHERE event_id = $1 AND body LIKE '%food%'",
    )
    .bind(event_id)
    .fetch_one(&db)
    .await
    .unwrap();
    assert_eq!(kept, 0);

    // Nobody else's message can be changed or deleted.
    let hers = &chat["messages"][1];
    for (method, body) in [("PATCH", json!({"body": "x"})), ("DELETE", Value::Null)] {
        let reply = server.to(&sam, event_id, method, hers, "", body).await;
        assert!(reply.status.is_client_error(), "{method}: {}", reply.status);
    }
    assert_eq!(hers["author"]["id"], json!(ana_id));

    let read = format!("/event-chats/{event_id}/read");
    for (position, known) in [
        (2, 2),
        (1, 2),
        (9999, server_revision(&server, &ana, event_id).await),
    ] {
        server
            .as_user(&ana, "PUT", &read, json!({"position": position}))
            .await
            .ok();
        let chat = server.chat(&ana, event_id).await;
        assert_eq!(chat["viewer"]["read_position"], known);
    }
    // Nothing that is sent names an account.
    for user in [&sam, &ana] {
        let text = server.chat(user, event_id).await.to_string();
        for secret in [
            sam.id.to_string(),
            ana.id.to_string(),
            "preview.test".into(),
            "Example".into(),
        ] {
            assert!(!text.contains(&secret), "{secret}");
        }
    }
}

async fn server_revision(server: &Server, user: &User, event_id: i64) -> i64 {
    server.chat(user, event_id).await["room"]["revision"]
        .as_i64()
        .unwrap()
}

/// The first message that is so, in `event` or what the page is told after it.
async fn loop_to(page: &mut Page, mut event: Value, is: impl Fn(&Value) -> bool) -> Value {
    loop {
        if let Some(message) = event["messages"]
            .as_array()
            .and_then(|messages| messages.iter().find(|message| is(message)))
        {
            return message.clone();
        }
        event = page.next().await.expect("the connection is open");
    }
}

#[tokio::test]
async fn a_message_sent_again_and_at_once_is_one_message() {
    let Some(db) = database() else { return };
    let server = Server::start(&db).await;
    let event_id = event(&db).await;
    let (sam, _) = person(&server, "Sam").await;
    let (ana, _) = person(&server, "Ana").await;
    let id = Uuid::new_v4();
    let tries = join_all((0..8).map(|_| server.say(&sam, event_id, id, "once"))).await;
    for reply in &tries {
        assert_eq!(reply.ok()["message"]["id"], id.to_string());
    }
    let chat = server.chat(&sam, event_id).await;
    assert_eq!(bodies(&chat["messages"]), ["once"]);
    assert_eq!(chat["room"]["revision"], 1, "the tries took no numbers");
    // Another person cannot take over an id, nor can it be moved to another chat.
    assert_eq!(
        server.say(&ana, event_id, id, "mine").await.status,
        StatusCode::CONFLICT
    );
    let other = event(&db).await;
    assert_eq!(
        server.say(&sam, other, id, "once").await.status,
        StatusCode::CONFLICT
    );
    // A second try is answered even when the first used up what may be sent.
    for number in 0..EVENT_CHATS.send_rate_limit.maximum_requests {
        server
            .say(&sam, event_id, Uuid::new_v4(), &format!("more {number}"))
            .await;
    }
    let reply = server.say(&sam, event_id, Uuid::new_v4(), "too much").await;
    assert_eq!(reply.status, StatusCode::TOO_MANY_REQUESTS);
    server.say(&sam, event_id, id, "once").await.ok();
}

/// A reader whose connection is cut again and again, while two people write, some
/// messages are sent twice, and the server is replaced in the middle.
#[tokio::test]
async fn nothing_is_lost_or_doubled_when_connections_drop_and_the_server_restarts() {
    let Some(db) = database() else { return };
    let old = Arc::new(Server::start(&db).await);
    let new = Arc::new(Server::start(&db).await);
    let event_id = event(&db).await;
    let (reader, _) = person(&old, "Ana").await;
    let mut writers = Vec::new();
    for name in ["Sam", "Kim", "Lou", "Max", "Joy", "Ben", "Eve", "Tom"] {
        writers.push(person(&old, name).await.0);
    }
    const EACH: usize = 7;

    let writing = {
        let (old, new) = (old.clone(), new.clone());
        tokio::spawn(async move {
            join_all(writers.iter().enumerate().map(|(who, writer)| {
                let (old, new) = (&old, &new);
                async move {
                    for number in 0..EACH {
                        let (id, body) = (Uuid::new_v4(), format!("{who}-{number}"));
                        let server = if number < EACH / 2 { old } else { new };
                        // The answer to every third one never arrives, so it is sent again.
                        if number % 3 == 0 {
                            let _ = tokio::time::timeout(
                                Duration::from_millis(fastrand::u64(0..6)),
                                server.say(writer, event_id, id, &body),
                            )
                            .await;
                        }
                        server.say(writer, event_id, id, &body).await.ok();
                        tokio::time::sleep(Duration::from_millis(fastrand::u64(1..25))).await;
                    }
                }
            }))
            .await;
            old.stop();
        })
    };

    let total = 8 * EACH;
    let mut kept = Kept::default();
    let (mut connections, mut fresh) = (0, 0);
    while kept.messages.len() < total {
        // A stopped server refuses; the release's new one takes over.
        let page = match old.listen(&reader, event_id, kept.after).await {
            Some(page) => Some(page),
            None => new.listen(&reader, event_id, kept.after).await,
        };
        let mut page = page.expect("one of the servers is up");
        connections += 1;
        for _ in 0..fastrand::usize(1..5) {
            let Ok(event) = tokio::time::timeout(Duration::from_millis(300), page.next()).await
            else {
                break;
            };
            let Some(event) = event else { break };
            fresh += usize::from(event["type"] == "joined" && event["fresh"] == true);
            kept.take(&event);
        }
    }
    writing.await.unwrap();
    assert!(connections > 5, "{connections} connections");
    assert_eq!(fresh, 1, "only the first connection reads the whole page");

    let written: Vec<String> = sqlx::query_scalar(
        "SELECT body FROM public.event_chat_messages WHERE event_id = $1 ORDER BY position",
    )
    .bind(event_id)
    .fetch_all(&db)
    .await
    .unwrap();
    assert_eq!(written.len(), total, "lost or doubled in the database");
    assert_eq!(
        kept.bodies(),
        written,
        "the page has all of it, in the server's order"
    );
    println!("{total} messages over {connections} connections: none lost, none doubled");
}

#[tokio::test]
async fn two_hundred_people_hear_every_message_soon_and_hold_no_database_connection() {
    let Some(db) = database() else { return };
    let server = Arc::new(Server::start(&db).await);
    let event_id = event(&db).await;
    const LISTENERS: usize = 200;
    const MESSAGES: usize = 20;
    let mut writers = Vec::new();
    for number in 0..MESSAGES {
        writers.push(person(&server, &format!("Writer {number}")).await.0);
    }
    let began = Instant::now();
    let mut pages = Vec::new();
    for _ in 0..LISTENERS {
        let user = account(&db, "preview.test", "user").await;
        let mut page = server.listen(&user, event_id, None).await.unwrap();
        page.told("joined").await;
        pages.push(page);
    }
    // All connections are back in the pool while two hundred chats are open.
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(db.num_idle(), db.size() as usize);

    let listening: Vec<_> = pages
        .into_iter()
        .map(|mut page| {
            tokio::spawn(async move {
                let (mut kept, mut heard) = (Kept::default(), Vec::new());
                while kept.messages.len() < MESSAGES {
                    let before = kept.messages.len();
                    kept.take(&page.next().await.expect("the connection is open"));
                    heard.resize(kept.messages.len(), began.elapsed());
                    assert!(kept.messages.len() >= before);
                }
                (kept.bodies(), heard)
            })
        })
        .collect();
    let (mut sent, mut answered) = (Vec::new(), Vec::new());
    for (number, writer) in writers.iter().enumerate() {
        sent.push(began.elapsed());
        server
            .said(writer, event_id, &format!("message {number}"))
            .await;
        answered.push(began.elapsed() - sent[number]);
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let expected: Vec<String> = (0..MESSAGES)
        .map(|number| format!("message {number}"))
        .collect();
    let mut waits = Vec::new();
    for page in listening {
        let (bodies, heard) = page.await.unwrap();
        assert_eq!(bodies, expected);
        waits.extend(heard.iter().zip(&sent).map(|(heard, sent)| *heard - *sent));
    }
    waits.sort();
    answered.sort();
    let (median, late) = (waits[waits.len() / 2], waits[waits.len() * 95 / 100]);
    println!(
        "{LISTENERS} listeners, {} deliveries: median {median:?}, p95 {late:?}, last {:?}; \
         the sender's answer: median {:?}",
        waits.len(),
        waits[waits.len() - 1],
        answered[answered.len() / 2],
    );
    assert!(late < Duration::from_secs(1), "p95 {late:?}");
}

#[tokio::test]
async fn somebody_gone_for_long_gets_the_newest_page_and_pages_back() {
    let Some(db) = database() else { return };
    let server = Server::start(&db).await;
    let event_id = event(&db).await;
    let (sam, _) = person(&server, "Sam").await;
    server.said(&sam, event_id, "first").await;
    let many = EVENT_CHATS.maximum_missed_messages + 5;
    sqlx::query(
        "INSERT INTO public.event_chat_messages (id, event_id, person_id, role, position, revision, body) \
         SELECT gen_random_uuid(), $1, (SELECT id FROM public.event_chat_people WHERE user_id = $2), \
             'person', n + 1, n + 1, 'old ' || n FROM generate_series(1, $3) n",
    )
    .bind(event_id as i32)
    .bind(sam.id)
    .bind(many as i32)
    .execute(&db)
    .await
    .unwrap();
    sqlx::query("UPDATE public.event_chats SET revision = $2 WHERE event_id = $1")
        .bind(event_id)
        .bind(many + 1)
        .execute(&db)
        .await
        .unwrap();

    let page = EVENT_CHATS.page_size as usize;
    for (after, fresh, number) in [
        (Some(1), true, page),
        (Some(many + 1), false, 0),
        (Some(many - 2), false, 3),
        // A number this chat never had: the page kept something of another life.
        (Some(many + 100), true, page),
        (None, true, page),
    ] {
        let mut stream = server.listen(&sam, event_id, after).await.unwrap();
        let joined = stream.told("joined").await;
        assert_eq!(joined["fresh"], fresh, "{after:?}");
        assert_eq!(bodies(&joined["messages"]).len(), number, "{after:?}");
        assert_eq!(joined["earlier"], fresh, "{after:?}");
    }
    let mut before = many + 2;
    let mut all = Vec::new();
    loop {
        let path = format!("/event-chats/{event_id}/messages?before={before}");
        let chunk = server.as_user(&sam, "GET", &path, Value::Null).await.ok();
        all.splice(0..0, bodies(&chunk["messages"]));
        before = chunk["messages"][0]["position"].as_i64().unwrap();
        if chunk["earlier"] == false {
            break;
        }
    }
    assert_eq!(all.len() as i64, many + 1);
    assert_eq!((all[0].as_str(), all[1].as_str()), ("first", "old 1"));
}

#[tokio::test]
async fn what_may_not_be_said_is_refused_with_a_reason() {
    let Some(db) = database() else { return };
    let server = Server::start(&db).await;
    let event_id = event(&db).await;
    let nameless = account(&db, "preview.test", "user").await;
    assert_eq!(
        server
            .say(&nameless, event_id, Uuid::new_v4(), "hi")
            .await
            .refused(),
        "name_needed"
    );
    for (name, code) in [
        ("Wat2Do", "name_not_allowed"),
        ("a@b.co", "name_not_allowed"),
    ] {
        let body = json!({"name": name, "shows_photo": true});
        let reply = server
            .as_user(&nameless, "PUT", "/event-chat-profile", body)
            .await;
        assert_eq!(reply.refused(), code);
    }

    let (sam, _) = person(&server, "Sam").await;
    for body in [
        "",
        "   ",
        &"x".repeat(EVENT_CHATS.maximum_body_length + 1),
        "a\0b",
    ] {
        let reply = server.say(&sam, event_id, Uuid::new_v4(), body).await;
        assert_eq!(reply.status, StatusCode::UNPROCESSABLE_ENTITY, "{body:?}");
    }
    let longest = "é".repeat(EVENT_CHATS.maximum_body_length);
    assert_eq!(server.said(&sam, event_id, &longest).await["body"], longest);
    for odd in ["🎉", "مرحبا بالجميع", "你好\n\nsecond line"] {
        assert_eq!(server.said(&sam, event_id, odd).await["body"], odd);
    }

    // Links only from accounts that have been here a week.
    assert_eq!(
        server.said(&sam, event_id, "see wat2do.io").await["state"],
        "shown"
    );
    let (new, _) = person(&server, "New").await;
    sqlx::query("UPDATE public.users SET created_at = now() WHERE id = $1")
        .bind(new.id)
        .execute(&db)
        .await
        .unwrap();
    assert_eq!(
        server
            .say(&new, event_id, Uuid::new_v4(), "join discord.gg/abc")
            .await
            .refused(),
        "links_too_early"
    );
    let plain = server.said(&new, event_id, "join us").await;
    let sneaky = json!({"body": "join discord.gg/abc"});
    assert_eq!(
        server
            .to(&new, event_id, "PATCH", &plain, "", sneaky)
            .await
            .refused(),
        "links_too_early"
    );
    // The same words again and again.
    for _ in 1..EVENT_CHATS.same_text_limit {
        server.said(&new, event_id, "Selling 2 tickets").await;
    }
    assert_eq!(
        server
            .say(&new, event_id, Uuid::new_v4(), "selling 2 TICKETS")
            .await
            .refused(),
        "same_text_again"
    );
    server.said(&new, event_id, "something else").await;
}

#[tokio::test]
async fn somebody_in_danger_is_offered_help_and_we_are_told() {
    let Some(db) = database() else { return };
    let server = Server::start(&db).await;
    let event_id = event(&db).await;
    let (sam, _) = person(&server, "Sam").await;
    let id = Uuid::new_v4();
    for _ in 0..2 {
        let sent = server
            .say(&sam, event_id, id, "I want to kill myself")
            .await
            .ok();
        assert_eq!(sent["offer_help"], true);
        assert_eq!(
            sent["message"]["reports"], 0,
            "the writer is not told of the report"
        );
    }
    let joke = server
        .say(&sam, event_id, Uuid::new_v4(), "I'm gonna die laughing")
        .await;
    assert_eq!(joke.ok()["offer_help"], false);
    let reports: Vec<(String, String, Option<Uuid>)> = sqlx::query_as(
        "SELECT reason, body, reporter_id FROM public.event_chat_reports WHERE event_id = $1",
    )
    .bind(event_id)
    .fetch_all(&db)
    .await
    .unwrap();
    assert_eq!(
        reports,
        [("danger".into(), "I want to kill myself".into(), None)]
    );
}

#[tokio::test]
async fn hosts_run_their_own_chat_and_no_other() {
    let Some(db) = database() else { return };
    let server = Server::start(&db).await;
    let (event_id, club) = event_at(&db, "SLC", 48).await;
    let (cohosted, _) = event_at(&db, "SLC", 48).await;
    let other = event(&db).await;
    let (host, host_id) = person(&server, "Hana").await;
    joins_team(&db, club, &host).await;
    sqlx::query("UPDATE public.events SET cohost_club_ids = ARRAY[$2] WHERE id = $1")
        .bind(cohosted as i32)
        .bind(club)
        .execute(&db)
        .await
        .unwrap();
    let (sam, sam_id) = person(&server, "Sam").await;
    for event_id in [event_id, cohosted] {
        let chat = server.chat(&host, event_id).await;
        assert_eq!(
            (&chat["viewer"]["role"], &chat["room"]["host_here"]),
            (&json!("host"), &json!(true))
        );
    }
    assert_eq!(server.chat(&host, other).await["viewer"]["role"], "person");

    let message = server.said(&sam, event_id, "buy my stuff").await;
    let mut sams = server.listen(&sam, event_id, None).await.unwrap();
    sams.told("joined").await;
    let removed = server
        .to(&host, event_id, "DELETE", &message, "", Value::Null)
        .await
        .ok();
    assert_eq!(
        (&removed["state"], &removed["body"]),
        (&json!("removed"), &Value::Null)
    );
    assert_eq!(
        sams.told("messages").await["messages"][0]["state"],
        "removed"
    );

    let rules = format!("/event-chats/{event_id}");
    let quiet = json!({"slow_seconds": 0, "hosts_only": true});
    assert_eq!(
        server
            .as_user(&sam, "PATCH", &rules, quiet.clone())
            .await
            .status,
        StatusCode::FORBIDDEN
    );
    server.as_user(&host, "PATCH", &rules, quiet).await.ok();
    assert_eq!(sams.told("room").await["room"]["hosts_only"], true);
    assert_eq!(
        server
            .say(&sam, event_id, Uuid::new_v4(), "hi")
            .await
            .refused(),
        "hosts_only"
    );
    let news = server.said(&host, event_id, "Doors open at 7").await;
    assert_eq!(news["role"], "host");
    // Everybody can still react to what a host says.
    server
        .to(
            &sam,
            event_id,
            "PUT",
            &news,
            "/reaction",
            json!({"emoji": "🎉"}),
        )
        .await
        .ok();

    let slow = json!({"slow_seconds": 30, "hosts_only": false});
    server.as_user(&host, "PATCH", &rules, slow).await.ok();
    let odd = json!({"slow_seconds": 7, "hosts_only": false});
    assert_eq!(
        server.as_user(&host, "PATCH", &rules, odd).await.status,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    let id = Uuid::new_v4();
    // Sam's last message, removed or not, is under thirty seconds old.
    assert_eq!(
        server.say(&sam, event_id, id, "one").await.status,
        StatusCode::TOO_MANY_REQUESTS
    );
    server.said(&host, event_id, "hosts do not wait").await;
    server.said(&host, event_id, "at all").await;
    sqlx::query("UPDATE public.event_chat_messages SET created_at = created_at - interval '31 seconds' WHERE event_id = $1")
        .bind(event_id)
        .execute(&db)
        .await
        .unwrap();
    server.say(&sam, event_id, id, "one").await.ok();
    server.say(&sam, event_id, id, "one").await.ok();

    let mute = |person: &str| format!("/event-chats/{event_id}/people/{person}/mute");
    for (who, whom, status) in [
        (&sam, &host_id, StatusCode::FORBIDDEN),
        (&host, &host_id, StatusCode::FORBIDDEN),
        (&host, &sam_id, StatusCode::NO_CONTENT),
    ] {
        let reply = server
            .as_user(who, "PUT", &mute(whom), json!({"muted": true}))
            .await;
        assert_eq!(reply.status, status);
    }
    assert_eq!(
        server
            .say(&sam, event_id, Uuid::new_v4(), "hey")
            .await
            .refused(),
        "muted"
    );
    assert_eq!(server.chat(&sam, event_id).await["viewer"]["muted"], true);
    assert_eq!(
        server.chat(&sam, event_id).await["viewer"]["muted_people"],
        json!([])
    );
    assert_eq!(
        server.chat(&host, event_id).await["viewer"]["muted_people"],
        json!([sam_id])
    );
    server.said(&sam, other, "elsewhere Sam can write").await;
    // What is one's own can go whatever happens.
    let sams_own = server.chat(&sam, event_id).await["messages"]
        .as_array()
        .unwrap()
        .iter()
        .find(|message| message["id"] == id.to_string())
        .unwrap()
        .clone();
    server
        .to(&sam, event_id, "DELETE", &sams_own, "", Value::Null)
        .await
        .ok();
    server
        .as_user(&host, "PUT", &mute(&sam_id), json!({"muted": false}))
        .await
        .ok();
    assert_eq!(server.chat(&sam, event_id).await["viewer"]["muted"], false);
}

#[tokio::test]
async fn reports_hide_a_message_from_who_reports_it_and_then_from_all() {
    let Some(db) = database() else { return };
    let server = Server::start(&db).await;
    let (event_id, club) = event_at(&db, "SLC", 48).await;
    let (sam, _) = person(&server, "Sam").await;
    let (ana, _) = person(&server, "Ana").await;
    let ours = account(&db, "preview.test", "admin").await;
    let (host, _) = person(&server, "Hana").await;
    joins_team(&db, club, &host).await;
    let message = server.said(&sam, event_id, "something awful").await;
    let spam = || json!({"reason": "harassment"});

    assert_eq!(
        server
            .to(&sam, event_id, "POST", &message, "/report", spam())
            .await
            .status,
        StatusCode::NOT_FOUND
    );
    for _ in 0..2 {
        let seen = server
            .to(&ana, event_id, "POST", &message, "/report", spam())
            .await
            .ok();
        assert_eq!(
            (&seen["state"], &seen["body"], &seen["reports"]),
            (&json!("reported"), &Value::Null, &json!(0))
        );
    }
    assert_eq!(
        server.chat(&sam, event_id).await["messages"][0]["state"],
        "shown"
    );
    assert_eq!(
        server.chat(&ours, event_id).await["messages"][0]["reports"],
        1
    );

    for _ in 1..EVENT_CHATS.reports_that_hide {
        let (one, _) = person(&server, "One").await;
        server
            .to(&one, event_id, "POST", &message, "/report", spam())
            .await
            .ok();
    }
    for user in [&sam, &host] {
        let held = server.chat(user, event_id).await["messages"][0].clone();
        assert_eq!(
            (&held["state"], &held["body"]),
            (&json!("held"), &Value::Null)
        );
    }
    let held = server.chat(&ours, event_id).await["messages"][0].clone();
    assert_eq!(
        (&held["state"], &held["body"]),
        (&json!("held"), &json!("something awful"))
    );

    assert_eq!(
        server
            .to(&host, event_id, "POST", &message, "/keep", Value::Null)
            .await
            .status,
        StatusCode::FORBIDDEN
    );
    server
        .to(&ours, event_id, "POST", &message, "/keep", Value::Null)
        .await
        .ok();
    assert_eq!(
        server.chat(&sam, event_id).await["messages"][0]["state"],
        "shown"
    );
    assert_eq!(
        server.chat(&ana, event_id).await["messages"][0]["state"],
        "reported"
    );
    // One more report does not hide what we have looked at.
    let (late, _) = person(&server, "Late").await;
    server
        .to(&late, event_id, "POST", &message, "/report", spam())
        .await
        .ok();
    assert_eq!(
        server.chat(&sam, event_id).await["messages"][0]["state"],
        "shown"
    );

    // Deleting it does not take its words from us, and a host's removal settles nothing.
    server
        .to(&host, event_id, "DELETE", &message, "", Value::Null)
        .await
        .ok();
    let open: Vec<String> = sqlx::query_scalar(
        "SELECT body FROM public.event_chat_reports WHERE event_id = $1 AND resolved_at IS NULL",
    )
    .bind(event_id)
    .fetch_all(&db)
    .await
    .unwrap();
    assert_eq!(open, ["something awful"]);
    server
        .to(&ours, event_id, "DELETE", &message, "", Value::Null)
        .await
        .ok();
    assert_eq!(
        server.chat(&ours, event_id).await["messages"][0]["reports"],
        0
    );
}

#[tokio::test]
async fn somebody_blocked_is_not_seen_in_any_chat() {
    let Some(db) = database() else { return };
    let server = Server::start(&db).await;
    let (one, two) = (event(&db).await, event(&db).await);
    let (sam, sam_id) = person(&server, "Sam").await;
    let (ana, ana_id) = person(&server, "Ana").await;
    for event_id in [one, two] {
        server.said(&sam, event_id, "hello from Sam").await;
    }
    let blocks = format!("/event-chat-blocks/{sam_id}");
    server.as_user(&ana, "PUT", &blocks, Value::Null).await.ok();
    let own = format!("/event-chat-blocks/{ana_id}");
    assert_eq!(
        server.as_user(&ana, "PUT", &own, Value::Null).await.status,
        StatusCode::NOT_FOUND
    );

    let mut anas = server.listen(&ana, one, None).await.unwrap();
    let joined = anas.told("joined").await;
    assert_eq!(joined["messages"][0]["state"], "blocked");
    assert_eq!(joined["messages"][0]["author"], Value::Null);
    assert_eq!(joined["viewer"]["blocked"][0]["name"], "Sam");
    let typing = format!("/event-chats/{one}/typing");
    server
        .as_user(&sam, "POST", &typing, Value::Null)
        .await
        .ok();
    server.said(&sam, one, "still here").await;
    // Not that Sam types, only that a message is there, without its words or writer.
    let heard = anas.told("messages").await["messages"][0].clone();
    assert!(!heard.to_string().contains("Sam") && !heard.to_string().contains("still"));
    assert!(
        !server.chat(&ana, two).await["messages"]
            .to_string()
            .contains("Sam")
    );
    assert!(
        !server
            .chat(&sam, one)
            .await
            .to_string()
            .contains("blocked\":[{"),
        "Sam is not told"
    );

    server
        .as_user(&ana, "DELETE", &blocks, Value::Null)
        .await
        .ok();
    assert_eq!(
        bodies(&server.chat(&ana, one).await["messages"]),
        ["hello from Sam", "still here"]
    );
}

#[tokio::test]
async fn a_chat_says_what_happened_to_its_event_and_closes_after_it() {
    let Some(db) = database() else { return };
    let server = Server::start(&db).await;
    let (sam, _) = person(&server, "Sam").await;
    let (moving, _) = event_at(&db, "SLC 2134", 48).await;
    server.said(&sam, moving, "see you there").await;
    assert_eq!(
        server.chat(&sam, moving).await["room"]["moved"],
        Value::Null
    );
    sqlx::query("UPDATE public.events SET location = 'MC Comfy', cancelled = true WHERE id = $1")
        .bind(moving as i32)
        .execute(&db)
        .await
        .unwrap();
    sqlx::query("UPDATE public.event_dates SET dtstart_utc = dtstart_utc + interval '1 hour' WHERE event_id = $1")
        .bind(moving as i32)
        .execute(&db)
        .await
        .unwrap();
    let room = server.chat(&sam, moving).await["room"].clone();
    assert_eq!(
        (&room["cancelled"], &room["moved"]["location"]),
        (&json!(true), &json!("SLC 2134"))
    );
    assert_ne!(room["moved"]["starts_at"], Value::Null);
    server.said(&sam, moving, "oh no").await;

    let after = EVENT_CHATS.read_only_after_days * 24;
    // Three hours long: one is over an hour too long ago, the other not yet.
    let (over, _) = event_at(&db, "SLC", -after - 4).await;
    let (ending, _) = event_at(&db, "SLC", -after - 2).await;
    assert_eq!(server.chat(&sam, over).await["room"]["over"], true);
    assert_eq!(
        server
            .say(&sam, over, Uuid::new_v4(), "late")
            .await
            .refused(),
        "over"
    );
    server.said(&sam, ending, "who found my scarf?").await;
    // Another date keeps it open.
    date(&db, over, 24).await;
    server.said(&sam, over, "see you next week").await;
    for path in ["/event-chats/2147480000", "/event-chats/99999999999999"] {
        let reply = server.as_user(&sam, "GET", path, Value::Null).await;
        assert_eq!(reply.status, StatusCode::NOT_FOUND);
    }
}

#[tokio::test]
async fn an_account_and_an_event_take_their_messages_with_them() {
    let Some(db) = database() else { return };
    let server = Server::start(&db).await;
    let event_id = event(&db).await;
    let (sam, _) = person(&server, "Sam").await;
    let (ana, _) = person(&server, "Ana").await;
    let question = server.said(&sam, event_id, "a question").await;
    let path = format!("/event-chats/{event_id}/messages");
    let answer = json!({"id": Uuid::new_v4(), "body": "an answer", "reply_to": question["id"]});
    server.as_user(&ana, "POST", &path, answer).await.ok();
    server
        .to(
            &ana,
            event_id,
            "PUT",
            &question,
            "/reaction",
            json!({"emoji": "👍"}),
        )
        .await
        .ok();
    server
        .to(
            &ana,
            event_id,
            "POST",
            &question,
            "/report",
            json!({"reason": "spam"}),
        )
        .await
        .ok();

    let mut anas = server.listen(&ana, event_id, None).await.unwrap();
    anas.told("joined").await;
    sqlx::query("DELETE FROM public.users WHERE id = $1")
        .bind(sam.id)
        .execute(&db)
        .await
        .unwrap();
    assert!(
        anas.next().await.is_none(),
        "the open page reads the chat again"
    );
    let chat = server.chat(&ana, event_id).await;
    assert_eq!(bodies(&chat["messages"]), ["an answer"]);
    assert_eq!(chat["messages"][0]["reply"], Value::Null);
    assert_eq!(
        count(&db, "event_chat_reports", event_id).await,
        1,
        "the report stays"
    );

    sqlx::query("DELETE FROM public.events WHERE id = $1")
        .bind(event_id as i32)
        .execute(&db)
        .await
        .unwrap();
    for table in [
        "event_chats",
        "event_chat_messages",
        "event_chat_members",
        "event_chat_reports",
    ] {
        assert_eq!(count(&db, table, event_id).await, 0, "{table}");
    }
}

#[tokio::test]
async fn old_chats_and_settled_reports_are_deleted() {
    let Some(db) = database() else { return };
    let server = Server::start(&db).await;
    let (sam, _) = person(&server, "Sam").await;
    let (ana, _) = person(&server, "Ana").await;
    let (old, young) = (event(&db).await, event(&db).await);
    for event_id in [old, young] {
        let message = server.said(&sam, event_id, "hello").await;
        server
            .to(
                &ana,
                event_id,
                "POST",
                &message,
                "/report",
                json!({"reason": "spam"}),
            )
            .await
            .ok();
    }
    let days = EVENT_CHATS.read_only_after_days + EVENT_CHATS.delete_after_days;
    for (event_id, days) in [(old, days + 1), (young, days - 1)] {
        sqlx::query(
            "UPDATE public.event_dates SET dtstart_utc = now() - make_interval(days => $2), \
                 dtend_utc = NULL WHERE event_id = $1",
        )
        .bind(event_id as i32)
        .bind(days as i32)
        .execute(&db)
        .await
        .unwrap();
    }
    sqlx::query("UPDATE public.event_chat_reports SET resolved_at = now() - interval '91 days' WHERE event_id = $1")
        .bind(young)
        .execute(&db)
        .await
        .unwrap();
    super::store::clean_up(&db).await.unwrap();
    assert_eq!(count(&db, "event_chat_messages", old).await, 0);
    assert_eq!(count(&db, "event_chat_messages", young).await, 1);
    assert_eq!(
        count(&db, "event_chat_reports", old).await,
        1,
        "one that waits for us stays"
    );
    assert_eq!(count(&db, "event_chat_reports", young).await, 0);
}
