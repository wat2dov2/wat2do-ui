//! Who has which event's chat open on this server, and what they are told.
//! Nothing here is remembered: a page that missed something asks the database.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

use axum::http::StatusCode;
use tokio::sync::broadcast::{Receiver, Sender, channel};
use uuid::Uuid;

use super::model::EventChatRoom;
use super::store::MessageRow;
use crate::api::errors::ApiError;
use crate::api::messages::RATE_LIMIT_EXCEEDED;
use crate::controlbox::EVENT_CHATS;

const TOO_MANY_LISTENERS: &str = "Live chats are full or starting again, try again shortly";
/// Seconds until somebody with too many chats open may try again.
const RETRY_AFTER: u64 = 10;

/// Something that happened in one event's chat.
#[derive(Debug, Clone)]
pub enum Change {
    /// New and changed messages, and how many everybody can read now.
    Messages {
        rows: Arc<Vec<MessageRow>>,
        message_count: i64,
    },
    Typing {
        person_id: Uuid,
        name: Arc<str>,
    },
    /// The chat runs differently, or somebody can or cannot write there any more.
    Room {
        room: Arc<EventChatRoom>,
        muted: Arc<Vec<Muted>>,
    },
    /// Something may have been missed: whoever listens reads the chat again.
    Lost,
}

/// Somebody the hosts stopped from writing in one chat.
#[derive(Debug, Clone, PartialEq, sqlx::FromRow)]
pub struct Muted {
    pub user_id: Uuid,
    pub person_id: Uuid,
}

#[derive(Default)]
pub struct Rooms(Mutex<Open>);

#[derive(Default)]
struct Open {
    /// The server is stopping.
    closed: bool,
    chats: HashMap<i64, Sender<Change>>,
    /// Open connections per account.
    people: HashMap<Uuid, usize>,
    listeners: usize,
}

impl Rooms {
    fn open(&self) -> MutexGuard<'_, Open> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// A place among those who hear of `event_id`'s changes, until it is dropped.
    pub fn join(self: &Arc<Self>, event_id: i64, user_id: Uuid) -> Result<Seat, ApiError> {
        let limits = &EVENT_CHATS.stream;
        let mut open = self.open();
        if open.closed || open.listeners >= limits.maximum_listeners {
            return Err(ApiError::http(
                StatusCode::SERVICE_UNAVAILABLE,
                TOO_MANY_LISTENERS,
            ));
        }
        let own = open.people.entry(user_id).or_default();
        if *own >= limits.maximum_listeners_per_person {
            return Err(ApiError::RateLimited {
                detail: RATE_LIMIT_EXCEEDED.to_owned(),
                retry_after: RETRY_AFTER,
            });
        }
        *own += 1;
        open.listeners += 1;
        let changes = open
            .chats
            .entry(event_id)
            .or_insert_with(|| channel(limits.waiting_changes).0)
            .subscribe();
        Ok(Seat {
            rooms: self.clone(),
            event_id,
            user_id,
            changes: Some(changes),
        })
    }

    pub fn has_listeners(&self, event_id: i64) -> bool {
        self.open().chats.contains_key(&event_id)
    }

    pub fn tell(&self, event_id: i64, change: Change) {
        if let Some(chat) = self.open().chats.get(&event_id) {
            // The last listener may just have left.
            let _ = chat.send(change);
        }
    }

    /// Everybody reads their chat again.
    pub fn lose_all(&self) {
        for chat in self.open().chats.values() {
            let _ = chat.send(Change::Lost);
        }
    }

    /// The server stops: open connections end now instead of holding it up, and
    /// the pages come back to the next one.
    pub fn close(&self) {
        self.open().closed = true;
        self.lose_all();
    }

    fn leave(&self, event_id: i64, user_id: Uuid) {
        let mut open = self.open();
        open.listeners -= 1;
        if let Some(own) = open.people.get_mut(&user_id) {
            *own -= 1;
            if *own == 0 {
                open.people.remove(&user_id);
            }
        }
        if open
            .chats
            .get(&event_id)
            .is_some_and(|chat| chat.receiver_count() == 0)
        {
            open.chats.remove(&event_id);
        }
    }
}

/// One open connection.
pub struct Seat {
    rooms: Arc<Rooms>,
    event_id: i64,
    user_id: Uuid,
    changes: Option<Receiver<Change>>,
}

impl Seat {
    /// The next change. A connection too far behind has lost some.
    pub async fn next(&mut self) -> Change {
        let changes = self.changes.as_mut().expect("there until it is dropped");
        changes.recv().await.unwrap_or(Change::Lost)
    }
}

impl Drop for Seat {
    fn drop(&mut self) {
        // First, so that an empty chat counts nobody.
        self.changes = None;
        self.rooms.leave(self.event_id, self.user_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn typing() -> Change {
        Change::Typing {
            person_id: Uuid::nil(),
            name: "Sam".into(),
        }
    }

    #[tokio::test]
    async fn a_chat_is_told_apart_from_others_and_forgotten_when_everyone_left() {
        let rooms = Arc::new(Rooms::default());
        let mut first = rooms.join(1, Uuid::new_v4()).unwrap();
        let mut second = rooms.join(2, Uuid::new_v4()).unwrap();
        rooms.tell(1, typing());
        rooms.tell(3, typing());
        rooms.tell(2, Change::Lost);
        assert!(matches!(first.next().await, Change::Typing { .. }));
        assert!(matches!(second.next().await, Change::Lost));
        drop(first);
        assert!(!rooms.has_listeners(1) && rooms.has_listeners(2));
        drop(second);
        let open = rooms.open();
        assert!(open.chats.is_empty() && open.people.is_empty() && open.listeners == 0);
    }

    #[tokio::test]
    async fn one_person_holds_a_few_connections_at_most() {
        let rooms = Arc::new(Rooms::default());
        let person = Uuid::new_v4();
        let most = EVENT_CHATS.stream.maximum_listeners_per_person;
        let mut seats: Vec<Seat> = (0..most)
            .map(|event| rooms.join(event as i64, person).unwrap())
            .collect();
        assert!(matches!(
            rooms.join(1, person),
            Err(ApiError::RateLimited { .. })
        ));
        assert!(rooms.join(1, Uuid::new_v4()).is_ok());
        seats.pop();
        assert!(rooms.join(1, person).is_ok());
    }

    #[tokio::test]
    async fn a_stopping_server_ends_every_connection_and_takes_no_new_one() {
        let rooms = Arc::new(Rooms::default());
        let mut seat = rooms.join(1, Uuid::new_v4()).unwrap();
        rooms.close();
        assert!(matches!(seat.next().await, Change::Lost));
        assert!(matches!(
            rooms.join(1, Uuid::new_v4()),
            Err(ApiError::Http {
                status: StatusCode::SERVICE_UNAVAILABLE,
                ..
            })
        ));
    }

    #[tokio::test]
    async fn a_connection_too_far_behind_reads_the_chat_again() {
        let rooms = Arc::new(Rooms::default());
        let mut seat = rooms.join(1, Uuid::new_v4()).unwrap();
        for _ in 0..=EVENT_CHATS.stream.waiting_changes {
            rooms.tell(1, typing());
        }
        assert!(matches!(seat.next().await, Change::Lost));
    }
}
