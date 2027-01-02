//! What the event chats send and take.

use chrono::{DateTime, Utc};
use serde::Serialize;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::api::json;

/// `event_chat_reports.reason`.
pub const REPORT_REASONS: &[&str] = &["harassment", "sexual", "spam", "danger", "other"];

/// Whom somebody speaks for in one event's chat.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum EventChatRole {
    Person,
    /// On the team of a club hosting the event.
    Host,
    /// Wat2Do's own.
    Team,
}

impl EventChatRole {
    /// `event_chat_messages.role`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Person => "person",
            Self::Host => "host",
            Self::Team => "team",
        }
    }

    pub fn from_stored(role: &str) -> Self {
        match role {
            "host" => Self::Host,
            "team" => Self::Team,
            _ => Self::Person,
        }
    }

    /// May remove messages, stop people from writing and set how the chat runs.
    pub fn moderates(self) -> bool {
        self != Self::Person
    }
}

/// Somebody as the others see them: the name they typed for it, and never
/// anything of their account but the photo they chose to show.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct EventChatPerson {
    /// Stands for the person in every chat; it is not their account's id.
    #[schema(value_type = String, format = Uuid)]
    pub id: Uuid,
    pub name: String,
    #[schema(required)]
    pub photo_url: Option<String>,
}

/// What the reader sees of a message.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum EventChatMessageState {
    Shown,
    /// Hidden from everyone until we have looked at its reports.
    Held,
    /// Deleted by its writer.
    Deleted,
    /// Removed by a host or by us.
    Removed,
    /// The reader blocked its writer.
    Blocked,
    /// The reader reported it.
    Reported,
}

/// The message another one answers.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct EventChatReply {
    #[schema(value_type = String, format = Uuid)]
    pub id: Uuid,
    /// Its place in the chat.
    pub position: i64,
    /// Its writer and the start of its words; none when the reader sees neither.
    #[schema(required)]
    pub name: Option<String>,
    #[schema(required)]
    pub body: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct EventChatReaction {
    pub emoji: String,
    pub count: usize,
    /// The reader is one of them.
    pub mine: bool,
}

/// One message as one reader sees it.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct EventChatMessage {
    #[schema(value_type = String, format = Uuid)]
    pub id: Uuid,
    /// Its place in the chat: later messages have higher ones.
    pub position: i64,
    /// The chat's revision when it last changed. Of two copies the higher one counts.
    pub revision: i64,
    pub state: EventChatMessageState,
    /// None when the reader blocked them.
    #[schema(required)]
    pub author: Option<EventChatPerson>,
    pub role: EventChatRole,
    pub mine: bool,
    /// None unless `state` is `shown`; Wat2Do's own team also reads a held one.
    #[schema(required)]
    pub body: Option<String>,
    #[schema(required)]
    pub reply: Option<EventChatReply>,
    pub reactions: Vec<EventChatReaction>,
    /// How many reports wait for us, which only Wat2Do's own team is told.
    pub reports: i64,
    #[serde(serialize_with = "json::datetime")]
    #[schema(value_type = String, format = DateTime)]
    pub created_at: DateTime<Utc>,
    #[serde(serialize_with = "json::option_datetime")]
    #[schema(required, value_type = Option<String>, format = DateTime)]
    pub edited_at: Option<DateTime<Utc>>,
}

/// Where and when the event was when its chat began, as far as that changed.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct EventChatMove {
    #[serde(serialize_with = "json::option_datetime")]
    #[schema(required, value_type = Option<String>, format = DateTime)]
    pub starts_at: Option<DateTime<Utc>>,
    #[schema(required)]
    pub location: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct EventChatRoom {
    /// The number of its latest change: what to ask the stream to go on from.
    pub revision: i64,
    /// Messages everybody can read.
    pub message_count: i64,
    /// Nobody can write any more.
    pub over: bool,
    /// When that is, or was.
    #[serde(serialize_with = "json::datetime")]
    #[schema(value_type = String, format = DateTime)]
    pub closes_at: DateTime<Utc>,
    pub cancelled: bool,
    #[schema(required)]
    pub moved: Option<EventChatMove>,
    /// The seconds between two messages of one person; 0 without slow mode.
    pub slow_seconds: i32,
    /// Only hosts can write.
    pub hosts_only: bool,
    /// A club hosting the event has a team on Wat2Do, who can answer.
    pub host_here: bool,
}

/// The reader, who is signed in.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct EventChatViewer {
    /// None until they have picked a name.
    #[schema(required)]
    pub person: Option<EventChatPerson>,
    /// Their account's first name, to start from.
    #[schema(required)]
    pub suggested_name: Option<String>,
    /// The photo they could show.
    #[schema(required)]
    pub photo_url: Option<String>,
    pub role: EventChatRole,
    /// The hosts stopped them from writing here.
    pub muted: bool,
    /// The place of the last message they have seen.
    pub read_position: i64,
    /// Whom they blocked, in every chat.
    pub blocked: Vec<EventChatPerson>,
    /// Who cannot write here, which only those who can change it are told.
    #[schema(value_type = Vec<String>)]
    pub muted_people: Vec<Uuid>,
}

/// An event's chat as its reader sees it.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct EventChatResponse {
    pub room: EventChatRoom,
    /// None when nobody is signed in, who gets no message either.
    #[schema(required)]
    pub viewer: Option<EventChatViewer>,
    /// In their places, first to last.
    pub messages: Vec<EventChatMessage>,
    /// There are messages before these.
    pub earlier: bool,
    /// `messages` are the newest page, to replace what the page holds, and not only what it missed.
    pub fresh: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct EventChatMessagesResponse {
    pub messages: Vec<EventChatMessage>,
    pub earlier: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct EventChatSentResponse {
    pub message: EventChatMessage,
    /// Its words sound like somebody in danger: its writer should see where help is.
    pub offer_help: bool,
}

/// What a page that has the chat open is told, as server-sent events.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum EventChatEvent {
    /// Always the first one.
    Joined(Box<EventChatResponse>),
    /// New and changed messages.
    Messages {
        messages: Vec<EventChatMessage>,
        /// How many messages everybody can read now.
        message_count: i64,
    },
    /// Somebody else began to type, or goes on.
    Typing {
        #[schema(value_type = String, format = Uuid)]
        person_id: Uuid,
        name: String,
    },
    /// The chat runs differently, or what the reader may do there changed.
    Room {
        room: EventChatRoom,
        viewer: Box<EventChatViewer>,
    },
    /// Nothing happened, and the connection is alive.
    Ping,
}

#[allow(dead_code)]
#[derive(ToSchema)]
pub struct EventChatMessageCreate {
    /// Made by the sender. Sending it again changes nothing and returns the message.
    pub id: Uuid,
    #[schema(min_length = 1, max_length = 1000)]
    pub body: String,
    /// The message it answers.
    pub reply_to: Option<Uuid>,
}

#[allow(dead_code)]
#[derive(ToSchema)]
pub struct EventChatMessageUpdate {
    #[schema(min_length = 1, max_length = 1000)]
    pub body: String,
}

#[allow(dead_code)]
#[derive(ToSchema)]
pub struct EventChatReactionUpdate {
    /// One of `reactions` in `controlbox/event_chats.json`, or null to take it back.
    #[schema(required)]
    pub emoji: Option<String>,
}

#[allow(dead_code)]
#[derive(ToSchema)]
#[schema(rename_all = "snake_case")]
pub enum EventChatReportReason {
    Harassment,
    Sexual,
    Spam,
    Danger,
    Other,
}

#[allow(dead_code)]
#[derive(ToSchema)]
pub struct EventChatReportCreate {
    #[schema(inline)]
    pub reason: EventChatReportReason,
}

#[allow(dead_code)]
#[derive(ToSchema)]
pub struct EventChatReadUpdate {
    /// The place of the last message seen.
    #[schema(minimum = 0)]
    pub position: i64,
}

#[allow(dead_code)]
#[derive(ToSchema)]
pub struct EventChatRoomUpdate {
    /// One of `slow_mode_seconds` in `controlbox/event_chats.json`.
    pub slow_seconds: i32,
    pub hosts_only: bool,
}

#[allow(dead_code)]
#[derive(ToSchema)]
pub struct EventChatMuteUpdate {
    pub muted: bool,
}

#[allow(dead_code)]
#[derive(ToSchema)]
pub struct EventChatPersonUpdate {
    #[schema(min_length = 2, max_length = 24)]
    pub name: String,
    /// Show the account's own photo beside the name, if it has one.
    pub shows_photo: bool,
}
