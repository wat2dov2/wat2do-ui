//! Telling the pages that have a chat open what happened in it.
//!
//! One connection to the database listens for every chat (`deliver`) and reads
//! each change once, however many pages wait for it. A page's own connection
//! (`listen`) holds none.

use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::response::sse::{self, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use futures_util::{StreamExt, stream};
use tokio::sync::Notify;
use tokio::time::Instant;

use super::model::{EventChatEvent, EventChatResponse};
use super::rooms::{Change, Seat};
use super::store::{self, Which};
use super::view::{self, Eyes};
use crate::api::AppState;
use crate::api::auth::User;
use crate::api::errors::ApiError;
use crate::controlbox::EVENT_CHATS;
use crate::ingestion::stop::Stop;
use crate::notify::listen_for_changes;

const CLEAN_UP_EVERY: Duration = Duration::from_secs(3600);

/// What has to be read of one chat.
#[derive(Default)]
struct Due {
    /// Everything changed from this revision on.
    from: Option<i64>,
    room: bool,
    /// Rows are gone, which no revision tells.
    gone: bool,
}

#[derive(Default)]
struct Waiting {
    chats: Mutex<HashMap<i64, Due>>,
    wake: Notify,
}

impl Waiting {
    fn add(&self, event_id: i64, what: &str) {
        let mut chats = self
            .chats
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let due = chats.entry(event_id).or_default();
        match (what, what.parse::<i64>()) {
            (_, Ok(revision)) => {
                due.from = Some(due.from.map_or(revision, |from| from.min(revision)));
            }
            ("room", _) => due.room = true,
            _ => due.gone = true,
        }
        drop(chats);
        self.wake.notify_one();
    }

    fn take(&self) -> HashMap<i64, Due> {
        std::mem::take(
            &mut *self
                .chats
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()),
        )
    }
}

/// Keeps the chats going on this server until `stopping`.
pub async fn run(state: AppState, stopping: Stop) {
    tokio::join!(
        deliver(&state, stopping.clone()),
        clean_up(&state, stopping)
    );
}

async fn clean_up(state: &AppState, stopping: Stop) {
    while !stopping.is_set() {
        match store::clean_up(&state.db).await {
            Ok((0, 0)) => {}
            Ok((chats, reports)) => {
                tracing::info!("Deleted {chats} event chats and {reports} settled reports");
            }
            Err(error) => tracing::warn!("Old event chats could not be deleted: {error:?}"),
        }
        stopping.sleep(CLEAN_UP_EVERY).await;
    }
}

async fn deliver(state: &AppState, stopping: Stop) {
    let waiting = Arc::new(Waiting::default());
    let rooms = state.chat_rooms.clone();
    let heard = {
        let waiting = waiting.clone();
        move |payload: Option<&str>| match payload.and_then(|payload| payload.split_once(' ')) {
            Some((event_id, what)) => {
                if let Ok(event_id) = event_id.parse()
                    && rooms.has_listeners(event_id)
                {
                    waiting.add(event_id, what);
                }
            }
            // A new connection to the database: what came before it was not heard.
            None => rooms.lose_all(),
        }
    };
    let options = state.db.connect_options();
    let telling = async {
        loop {
            waiting.wake.notified().await;
            for (event_id, due) in waiting.take() {
                tell(state, event_id, due).await;
            }
        }
    };
    tokio::select! {
        () = listen_for_changes(&options, store::CHANNEL, heard, stopping) => {}
        () = telling => {}
    }
}

/// Reads what is due of one chat and passes it on.
async fn tell(state: &AppState, event_id: i64, due: Due) {
    let changes = async {
        let mut changes = Vec::new();
        if due.gone {
            return Ok(vec![Change::Lost]);
        }
        let Some(row) = store::chat(&state.db, event_id, None).await? else {
            return Ok(vec![Change::Lost]);
        };
        if let Some(from) = due.from {
            let (rows, more) = store::messages(&state.db, event_id, Which::Since(from - 1)).await?;
            if more {
                return Ok(vec![Change::Lost]);
            }
            // A report takes a number and changes nothing that others see.
            if !rows.is_empty() {
                changes.push(Change::Messages {
                    rows: Arc::new(rows),
                    message_count: row.message_count,
                });
            }
        }
        if due.room {
            changes.push(Change::Room {
                room: Arc::new(view::room(&row)),
                muted: Arc::new(store::muted(&state.db, event_id).await?),
            });
        }
        Ok::<_, ApiError>(changes)
    }
    .await
    .unwrap_or_else(|error| {
        tracing::warn!("What happened in event chat {event_id} could not be read: {error:?}");
        vec![Change::Lost]
    });
    for change in changes {
        state.chat_rooms.tell(event_id, change);
    }
}

/// One page's connection to a chat.
struct Listening {
    state: AppState,
    seat: Seat,
    eyes: Eyes,
    ends_at: Instant,
}

impl Listening {
    /// The next thing to tell this reader, or none when the connection should end.
    async fn next(&mut self) -> Option<EventChatEvent> {
        loop {
            let change = tokio::time::timeout_at(self.ends_at, self.seat.next())
                .await
                .ok()?;
            match change {
                Change::Messages {
                    rows,
                    message_count,
                } => {
                    return Some(EventChatEvent::Messages {
                        messages: rows
                            .iter()
                            .map(|row| self.eyes.message(&self.state.storage, row))
                            .collect(),
                        message_count,
                    });
                }
                Change::Typing { person_id, name } => {
                    if !self.eyes.is_person(person_id) && !self.eyes.has_blocked(person_id) {
                        return Some(EventChatEvent::Typing {
                            person_id,
                            name: name.to_string(),
                        });
                    }
                }
                Change::Room { room, muted } => {
                    self.eyes.see_muted(&muted);
                    return Some(EventChatEvent::Room {
                        room: (*room).clone(),
                        viewer: Box::new(self.eyes.viewer.clone()),
                    });
                }
                Change::Lost => return None,
            }
        }
    }
}

/// Opens `user`'s connection to a chat: first where it stands, from `after` on
/// if that is not long ago, then everything as it happens.
pub async fn listen(
    state: AppState,
    event_id: i64,
    user: User,
    after: Option<i64>,
) -> Result<Response, ApiError> {
    // Before the chat is read, so that nothing falls between the two.
    let seat = state.chat_rooms.join(event_id, user.id)?;
    let (chat, eyes) = super::read_as(&state, event_id, &user, after).await?;
    let listening = Listening {
        state,
        seat,
        eyes,
        ends_at: Instant::now() + Duration::from_secs(EVENT_CHATS.stream.maximum_minutes * 60),
    };
    let happening = stream::unfold(listening, |mut listening| async move {
        listening.next().await.map(|event| (event, listening))
    });
    let events = stream::once(std::future::ready(joined(chat)))
        .chain(happening)
        .map(|event| Ok::<_, Infallible>(told(&event)));
    Ok(Sse::new(events)
        .keep_alive(
            KeepAlive::new()
                .interval(Duration::from_secs(EVENT_CHATS.stream.ping_seconds))
                .event(told(&EventChatEvent::Ping)),
        )
        .into_response())
}

fn joined(chat: EventChatResponse) -> EventChatEvent {
    EventChatEvent::Joined(Box::new(chat))
}

fn told(event: &EventChatEvent) -> sse::Event {
    sse::Event::default()
        .json_data(event)
        .expect("a chat event is plain JSON")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changes_that_wait_together_are_read_once() {
        let waiting = Waiting::default();
        waiting.add(1, "7");
        waiting.add(1, "5");
        waiting.add(1, "room");
        waiting.add(2, "reset");
        let due = waiting.take();
        assert!(due[&1].from == Some(5) && due[&1].room && !due[&1].gone);
        assert!(due[&2].from.is_none() && due[&2].gone);
        assert!(waiting.take().is_empty());
    }

    #[test]
    fn an_event_carries_its_type() {
        assert_eq!(
            serde_json::to_value(EventChatEvent::Ping).unwrap(),
            serde_json::json!({"type": "ping"})
        );
    }
}
