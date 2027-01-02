//! What one reader sees of a chat.

use std::collections::HashSet;

use uuid::Uuid;

use super::model::{
    EventChatMessage, EventChatMessageState, EventChatMove, EventChatPerson, EventChatReaction,
    EventChatReply, EventChatRole, EventChatRoom, EventChatViewer,
};
use super::rooms::Muted;
use super::store::{ChatRow, MessageRow, PersonRow};
use crate::api::auth::User;
use crate::api::events::going::public_photo;
use crate::controlbox::EVENT_CHATS;
use crate::instagram_publishing::details::location_pending;
use crate::storage::Storage;

pub fn person(storage: &Storage, row: &PersonRow) -> EventChatPerson {
    EventChatPerson {
        id: row.person_id,
        name: row.name.clone(),
        photo_url: public_photo(storage, row.avatar_url.as_deref()),
    }
}

/// Whom an account speaks for in a chat; the event's own clubs before us.
pub fn role(row: &ChatRow, user: &User) -> EventChatRole {
    if row.hosts {
        EventChatRole::Host
    } else if user.is_admin() {
        EventChatRole::Team
    } else {
        EventChatRole::Person
    }
}

pub fn room(row: &ChatRow) -> EventChatRoom {
    let closes_at = row.ends_at + chrono::Duration::days(EVENT_CHATS.read_only_after_days);
    EventChatRoom {
        revision: row.revision,
        message_count: row.message_count,
        over: closes_at <= chrono::Utc::now(),
        closes_at,
        cancelled: row.cancelled,
        moved: moved(row),
        slow_seconds: row.slow_seconds,
        hosts_only: row.hosts_only,
        host_here: row.host_here,
    }
}

/// When and where the event was while people already wrote about it, as far as
/// that is no longer so.
fn moved(row: &ChatRow) -> Option<EventChatMove> {
    let began = row.began_location.as_deref()?;
    let starts_at = row
        .began_starts_at
        .filter(|began| row.starts_at.is_some_and(|starts| starts != *began));
    let location =
        (!location_pending(began) && !same_place(began, &row.location)).then(|| began.to_owned());
    (starts_at.is_some() || location.is_some()).then_some(EventChatMove {
        starts_at,
        location,
    })
}

/// Two ways to write one place: "SLC 2134" and "SLC, room 2134" do not say that
/// an event moved.
fn same_place(one: &str, other: &str) -> bool {
    let words = |place: &str| -> HashSet<String> {
        place
            .to_lowercase()
            .split(|letter: char| !letter.is_alphanumeric())
            .filter(|word| !word.is_empty())
            .map(str::to_owned)
            .collect()
    };
    let (one, other) = (words(one), words(other));
    one.is_subset(&other) || other.is_subset(&one)
}

/// The first word of somebody's full name, if it can stand as a name here.
fn suggested_name(full_name: Option<&str>) -> Option<String> {
    let first = full_name?.split_whitespace().next()?;
    let length = first.chars().count();
    let fits = (EVENT_CHATS.minimum_name_length..=EVENT_CHATS.maximum_name_length)
        .contains(&length)
        && super::rules::check_name(first).is_ok();
    fits.then(|| first.to_owned())
}

/// A signed-in reader: who they are in this chat, and whom they do not want to see.
pub struct Eyes {
    user_id: Uuid,
    pub viewer: EventChatViewer,
    blocked: HashSet<Uuid>,
}

impl Eyes {
    pub fn new(
        storage: &Storage,
        user: &User,
        row: &ChatRow,
        muted: &[Muted],
        blocked: &[PersonRow],
    ) -> Self {
        let photo_url = public_photo(storage, row.avatar_url.as_deref());
        let person_of = row
            .person_id
            .zip(row.name.clone())
            .map(|(id, name)| EventChatPerson {
                id,
                name,
                photo_url: photo_url.clone().filter(|_| row.shows_photo),
            });
        let mut eyes = Self {
            user_id: user.id,
            viewer: EventChatViewer {
                person: person_of,
                suggested_name: suggested_name(row.full_name.as_deref()),
                photo_url,
                role: role(row, user),
                muted: false,
                read_position: row.read_position,
                blocked: blocked.iter().map(|row| person(storage, row)).collect(),
                muted_people: Vec::new(),
            },
            blocked: blocked.iter().map(|row| row.person_id).collect(),
        };
        eyes.see_muted(muted);
        eyes
    }

    /// Who cannot write here changed.
    pub fn see_muted(&mut self, muted: &[Muted]) {
        self.viewer.muted = muted.iter().any(|muted| muted.user_id == self.user_id);
        if self.viewer.role.moderates() {
            self.viewer.muted_people = muted.iter().map(|muted| muted.person_id).collect();
        }
    }

    pub fn is_person(&self, person_id: Uuid) -> bool {
        self.viewer
            .person
            .as_ref()
            .is_some_and(|person| person.id == person_id)
    }

    pub fn has_blocked(&self, person_id: Uuid) -> bool {
        self.blocked.contains(&person_id)
    }

    /// Wat2Do's own team, who have to see what others reported.
    fn judges(&self) -> bool {
        self.viewer.role == EventChatRole::Team
    }

    pub fn message(&self, storage: &Storage, row: &MessageRow) -> EventChatMessage {
        let blocked = self.has_blocked(row.person_id);
        let state = match row.state.as_str() {
            "deleted" => EventChatMessageState::Deleted,
            "removed" => EventChatMessageState::Removed,
            _ if blocked => EventChatMessageState::Blocked,
            _ if !self.judges() && row.reporters.contains(&self.user_id) => {
                EventChatMessageState::Reported
            }
            "held" => EventChatMessageState::Held,
            _ => EventChatMessageState::Shown,
        };
        let readable = state == EventChatMessageState::Shown
            || (state == EventChatMessageState::Held && self.judges());
        EventChatMessage {
            id: row.id,
            position: row.position,
            revision: row.revision,
            state,
            author: (!blocked).then(|| EventChatPerson {
                id: row.person_id,
                name: row.name.clone(),
                photo_url: public_photo(storage, row.avatar_url.as_deref()),
            }),
            role: EventChatRole::from_stored(&row.role),
            mine: row.author_id == self.user_id,
            body: row.body.clone().filter(|_| readable),
            reply: self.reply(row).filter(|_| readable),
            reactions: if state == EventChatMessageState::Shown {
                self.reactions(row)
            } else {
                Vec::new()
            },
            reports: if self.judges() { row.open_reports } else { 0 },
            created_at: row.created_at,
            edited_at: row.edited_at,
        }
    }

    fn reply(&self, row: &MessageRow) -> Option<EventChatReply> {
        let person_id = row.reply_person_id?;
        let hidden = self.has_blocked(person_id);
        Some(EventChatReply {
            id: row.reply_id?,
            position: row.reply_position?,
            name: row.reply_name.clone().filter(|_| !hidden),
            body: row.reply_body.clone().filter(|_| !hidden),
        })
    }

    /// Each kind once, in the order of the control file.
    fn reactions(&self, row: &MessageRow) -> Vec<EventChatReaction> {
        EVENT_CHATS
            .reactions
            .iter()
            .filter_map(|emoji| {
                let whose: Vec<&Uuid> = row
                    .reactions
                    .iter()
                    .zip(&row.reaction_users)
                    .filter(|(given, _)| *given == emoji)
                    .map(|(_, user)| user)
                    .collect();
                (!whose.is_empty()).then(|| EventChatReaction {
                    emoji: emoji.clone(),
                    count: whose.len(),
                    mine: whose.contains(&&self.user_id),
                })
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_place_written_another_way_has_not_moved() {
        for (one, other) in [
            ("SLC 2134", "SLC, Room 2134"),
            ("MC Comfy", "mc comfy"),
            ("Hagey Hall", "Hagey Hall (HH) 1101"),
        ] {
            assert!(same_place(one, other), "{one} / {other}");
        }
        for (one, other) in [("SLC 2134", "SLC 2135"), ("DC Library", "MC Comfy")] {
            assert!(!same_place(one, other), "{one} / {other}");
        }
    }

    #[test]
    fn only_a_first_name_is_suggested_and_never_an_address() {
        assert_eq!(suggested_name(Some(" Sam Lee ")), Some("Sam".into()));
        for name in [
            None,
            Some(""),
            Some("  "),
            Some("S Lee"),
            Some("sam@x.com"),
            Some("Admin"),
        ] {
            assert_eq!(suggested_name(name), None, "{name:?}");
        }
    }
}
