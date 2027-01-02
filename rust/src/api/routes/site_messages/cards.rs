//! What an answer shows besides its words, its events and its roles: the clubs
//! it names, the lists that go on where its cards stop, places on the site, the
//! event a visitor told us about and questions to ask next. The AI only names
//! clubs its searches found and places of our own list, and every address,
//! picture and label is the site's: what is unknown is left out, and never
//! fails an answer.

use anyhow::{Result, anyhow};
use chrono::{DateTime, NaiveDate, Utc};
use schemars::JsonSchema;
use serde::de::{Deserializer, IntoDeserializer, value};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use utoipa::ToSchema;

use super::answer::{Answer, EventDetails, Kind, MAXIMUM_LISTINGS, check_plain};
use super::search::{Found, Listing, Search};
use crate::api::json;
use crate::api::routes::clubs::{ClubResponse, clubs_by_ids};

const MAXIMUM_PLACES: usize = 2;
const MAXIMUM_QUESTIONS: usize = 2;
/// The longest question that fits on one line of a phone.
const MAXIMUM_QUESTION_LENGTH: usize = 60;
/// The longest name, date, time or place of a told event that is shown.
const MAXIMUM_DETAIL_LENGTH: usize = 200;

// A place on the site, or something one does there that we have steps for. The
// page knows where each is (`features/contact/lib/places.ts`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema, ToSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(inline)]
#[schema(as = SiteMessagePlace)]
pub enum Place {
    Events,
    Clubs,
    Roles,
    Map,
    Calendar,
    AddEvent,
    AddClub,
    AddRole,
    SignIn,
    Saved,
    EmailSettings,
    Language,
    Tickets,
    Schools,
    About,
    DataPolicy,
    NominateBusiness,
    Posters,
    Instagram,
    Linkedin,
    HowToAddEvent,
    HowToClaimClub,
    HowToGetReminders,
    HowToGiveTickets,
}

/// The places we have among those the AI named.
pub fn known_places<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<Place>, D::Error> {
    let named = Vec::<String>::deserialize(deserializer)?;
    let known = named.iter().filter_map(|name| {
        let name = name.to_lowercase();
        Place::deserialize(IntoDeserializer::<value::Error>::into_deserializer(name)).ok()
    });
    Ok(known.collect())
}

/// The next event of a club, as its card names it.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
#[schema(as = SiteMessageNextEvent)]
pub struct NextEvent {
    #[serde(skip)]
    pub id: i64,
    pub title: String,
    #[schema(value_type = String, format = DateTime)]
    #[serde(serialize_with = "json::datetime")]
    pub dtstart_utc: DateTime<Utc>,
}

/// A club the answer names, with what is next there.
#[derive(Debug, Serialize, ToSchema)]
#[schema(as = SiteMessageClub)]
pub struct ClubCard {
    club: ClubResponse,
    #[schema(required)]
    next_event: Option<NextEvent>,
}

/// What an answer shows besides its words, its events and its roles.
#[derive(Debug, Default, Serialize, ToSchema)]
#[schema(as = SiteMessageCards)]
pub struct Cards {
    /// The clubs the answer names, best first.
    #[schema(max_items = 5)]
    clubs: Vec<ClubCard>,
    /// Lists of the site to open, each as the search that found more than the
    /// cards show, or as the whole list.
    #[schema(max_items = 3)]
    lists: Vec<Search>,
    #[schema(max_items = 2)]
    places: Vec<Place>,
    /// The event the visitor told us about, in their words.
    #[schema(required)]
    noted: Option<EventDetails>,
    /// What the visitor could ask next.
    #[schema(max_items = 2)]
    questions: Vec<String>,
}

/// Leaves in `answer` only what may be shown: clubs its searches `found`, a few
/// places, and plain questions. `known` is what `check_plain` takes.
pub fn check(answer: &mut Answer, found: &[&Found], known: &str) {
    let room = MAXIMUM_LISTINGS
        .saturating_sub(answer.event_ids.len())
        .saturating_sub(answer.position_ids.len());
    answer
        .club_ids
        .retain(|id| found.iter().any(|found| found.club(*id).is_some()));
    keep_first(&mut answer.club_ids, room);
    keep_first(&mut answer.places, usize::MAX);
    // An event they told us about has a button to the form, and so do its steps.
    let is_noted = noted(answer, known).is_some();
    let has_steps = answer.places.contains(&Place::HowToAddEvent);
    answer.places.retain(|place| match place {
        Place::AddEvent => !is_noted && !has_steps,
        Place::HowToAddEvent => !is_noted,
        _ => true,
    });
    answer.questions.retain_mut(|question| {
        *question = question.trim().to_owned();
        let length = question.chars().count();
        (1..=MAXIMUM_QUESTION_LENGTH).contains(&length) && check_plain(question, known).is_ok()
    });
    keep_first(&mut answer.questions, MAXIMUM_QUESTIONS);
}

/// The first `most` different ones.
fn keep_first<T: PartialEq>(items: &mut Vec<T>, most: usize) {
    let mut kept: Vec<T> = Vec::new();
    for item in items.drain(..) {
        if kept.len() < most && !kept.contains(&item) {
            kept.push(item);
        }
    }
    *items = kept;
}

/// The clubs a checked `answer` names, of those `found`.
pub async fn club_cards(db: &PgPool, answer: &Answer, found: &[&Found]) -> Result<Vec<ClubCard>> {
    let mut clubs = clubs_by_ids(db, &answer.club_ids)
        .await
        .map_err(|error| anyhow!("its clubs could not be read: {error:?}"))?;
    let club_card = |id: &i64| {
        Some(ClubCard {
            club: clubs.remove(id)?,
            next_event: found
                .iter()
                .find_map(|found| found.club(*id))
                .and_then(|club| club.next_event.clone())
                // One with a card of its own is not named twice.
                .filter(|next| !answer.event_ids.contains(&next.id)),
        })
    };
    Ok(answer.club_ids.iter().filter_map(club_card).collect())
}

/// The cards of a checked `answer` with its `clubs`, `today` at its school.
pub fn cards(
    answer: &Answer,
    clubs: Vec<ClubCard>,
    searched: &[(Search, Found)],
    known: &str,
    today: NaiveDate,
) -> Cards {
    let pages = answer
        .places
        .iter()
        .filter(|place| listing(**place).is_none());
    Cards {
        clubs,
        lists: lists(answer, searched, today),
        places: pages.take(MAXIMUM_PLACES).copied().collect(),
        noted: noted(answer, known),
        questions: answer.questions.clone(),
    }
}

/// The list a place is, if it is one.
fn listing(place: Place) -> Option<Listing> {
    match place {
        Place::Events => Some(Listing::Events),
        Place::Clubs => Some(Listing::Clubs),
        Place::Roles => Some(Listing::Roles),
        _ => None,
    }
}

/// The lists to open, each narrowed like the search most of its cards come
/// from: those with more than the cards show, and those the answer names. One
/// it names without showing anything of it is narrowed like a search for days or
/// kinds ("everything this week"), and else whole.
fn lists(answer: &Answer, found: &[(Search, Found)], today: NaiveDate) -> Vec<Search> {
    [
        (Listing::Events, &answer.event_ids),
        (Listing::Clubs, &answer.club_ids),
        (Listing::Roles, &answer.position_ids),
    ]
    .into_iter()
    .filter_map(|(kind, shown)| {
        let is_named = answer
            .places
            .iter()
            .any(|place| listing(*place) == Some(kind));
        let source = found
            .iter()
            .filter(|(search, found)| {
                search.listing() == kind && found.count > 0 && search.has_page(today)
            })
            .map(|(search, found)| {
                let held = shown.iter().filter(|id| found.holds(kind, **id)).count();
                (held, search, found.count)
            })
            .filter(|(held, search, _)| *held > 0 || (is_named && search.words().is_empty()))
            .max_by_key(|(held, _, _)| *held);
        match source {
            Some((_, search, count)) if is_named || count > shown.len() => Some(search.clone()),
            _ => is_named.then(|| Search::everything(kind)),
        }
    })
    .collect()
}

/// The event a visitor told us about, once it has a name and a day.
fn noted(answer: &Answer, known: &str) -> Option<EventDetails> {
    let EventDetails {
        name,
        date,
        time,
        place,
    } = &answer.event;
    let is_told = answer.kind == Kind::Event
        && answer.event_ids.is_empty()
        && !name.trim().is_empty()
        && !date.trim().is_empty();
    let is_plain = [name, date, time, place].iter().all(|detail| {
        detail.chars().count() <= MAXIMUM_DETAIL_LENGTH && check_plain(detail, known).is_ok()
    });
    (is_told && is_plain).then(|| answer.event.clone())
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::super::answer::tests::{answer_json, searches_json};
    use super::super::search::FoundClub;
    use super::*;

    fn answer(fields: Value) -> Answer {
        let mut answer = answer_json("Here you go.");
        for (name, value) in fields.as_object().unwrap() {
            answer[name] = value.clone();
        }
        serde_json::from_value(answer).unwrap()
    }

    fn search(narrowed: Value) -> Search {
        serde_json::from_value(searches_json(&[narrowed])["searches"][0].clone()).unwrap()
    }

    fn found(count: usize, events: &[i64], clubs: &[i64]) -> Found {
        Found {
            count,
            events: events.to_vec(),
            clubs: clubs
                .iter()
                .map(|id| FoundClub {
                    id: *id,
                    next_event: None,
                })
                .collect(),
            ..Found::default()
        }
    }

    fn today() -> NaiveDate {
        "2027-01-01".parse().unwrap()
    }

    #[test]
    fn a_place_we_do_not_have_is_left_out_and_the_answer_stands() {
        let places = json!({"places": ["Map", "admin", "", "how_to_claim_club"]});
        assert_eq!(answer(places).places, [Place::Map, Place::HowToClaimClub]);
    }

    #[test]
    fn only_found_clubs_and_plain_questions_are_kept() {
        let searched = [(
            search(json!({"in": "clubs"})),
            found(9, &[], &[1, 2, 3, 4, 5]),
        )];
        let mut answer = answer(json!({
            "event_ids": [7, 8],
            "position_ids": [6],
            "club_ids": [9, 2, 2, 1, 3],
            "places": ["map", "add_event", "map", "how_to_add_event"],
            "questions": [
                "See evil.com?", "<b>Free food?</b>", " ", "a".repeat(61), " Free food today? ",
                "Free food today?", "Where's the map?", "Any chess clubs?",
            ],
        }));
        check(&mut answer, &[&searched[0].1], "");
        assert_eq!(answer.club_ids, [2, 1], "five listings in all");
        assert_eq!(answer.places, [Place::Map, Place::HowToAddEvent]);
        assert_eq!(answer.questions, ["Free food today?", "Where's the map?"]);
    }

    #[test]
    fn a_list_goes_on_where_the_cards_stop() {
        let chess = search(json!({"words": "chess"}));
        let food = search(json!({"free_food": true}));
        let searched = [
            (chess.clone(), found(2, &[1, 2], &[])),
            (food.clone(), found(12, &[1, 3, 4, 5], &[])),
        ];
        let lists_of = |fields: Value| lists(&answer(fields), &searched, today());
        let foods = lists_of(json!({"event_ids": [3, 4]}));
        assert_eq!(foods, std::slice::from_ref(&food));
        let chosen = lists_of(json!({"event_ids": [2]}));
        assert_eq!(chosen, std::slice::from_ref(&chess), "its card's search");
        assert!(
            lists_of(json!({"event_ids": [3, 4], "position_ids": [5]})).len() == 1,
            "no role was searched"
        );
        assert!(lists_of(json!({})).is_empty(), "nothing is shown");
        // A list the answer names is there without cards too, narrowed only by
        // what is no word: words that led to nothing shown say nothing of it.
        let named = lists_of(json!({"places": ["events", "clubs", "map"]}));
        assert_eq!(named, [food, Search::everything(Listing::Clubs)]);
        let unhelpful = [(chess, found(2, &[1, 2], &[]))];
        let whole = lists(&answer(json!({"places": ["events"]})), &unhelpful, today());
        assert_eq!(whole, [Search::everything(Listing::Events)]);
        let all_shown = [(search(json!({"words": "chess"})), found(2, &[1, 2], &[]))];
        let both = answer(json!({"event_ids": [1, 2]}));
        assert!(lists(&both, &all_shown, today()).is_empty());
    }

    #[test]
    fn what_is_over_is_on_no_list() {
        for over in [
            json!({"past": true}),
            json!({"from": "2026-12-01", "to": "2026-12-31"}),
        ] {
            let searched = [(search(over), found(12, &[1], &[]))];
            assert!(lists(&answer(json!({"event_ids": [1]})), &searched, today()).is_empty());
            assert_eq!(
                lists(&answer(json!({"places": ["events"]})), &searched, today()),
                [Search::everything(Listing::Events)]
            );
        }
    }

    #[test]
    fn roles_by_their_deadline_are_on_no_list() {
        let mut closing = found(57, &[], &[]);
        closing.positions = vec![1, 2];
        let soon = search(json!({"in": "roles", "from": "2027-01-01", "to": "2027-01-03"}));
        let searched = [(soon, closing)];
        assert!(lists(&answer(json!({"position_ids": [1]})), &searched, today()).is_empty());
        assert_eq!(
            lists(
                &answer(json!({"position_ids": [1], "places": ["roles"]})),
                &searched,
                today()
            ),
            [Search::everything(Listing::Roles)]
        );
    }

    #[test]
    fn a_told_event_is_noted_once_it_has_a_name_and_a_day() {
        let told = |fields: Value| {
            let mut event =
                json!({"name": "Chess night", "date": "Friday", "time": "7", "place": ""});
            for (name, value) in fields.as_object().unwrap() {
                event[name] = value.clone();
            }
            json!({"event": event})
        };
        let noted_of = |fields: Value| noted(&answer(fields), "");
        assert_eq!(noted_of(told(json!({}))).unwrap().name, "Chess night");
        let mut with_form = told(json!({}));
        with_form["places"] = json!(["add_event", "how_to_add_event", "map"]);
        let mut with_form = answer(with_form);
        check(&mut with_form, &[], "");
        assert_eq!(with_form.places, [Place::Map], "its card leads to the form");
        for missing in [
            told(json!({"name": " "})),
            told(json!({"date": ""})),
            told(json!({"place": "evil.com"})),
            told(json!({"place": "a".repeat(201)})),
            json!({"event_ids": [4]}),
            json!({"kind": "question"}),
        ] {
            assert_eq!(noted_of(missing.clone()), None, "{missing}");
        }
    }
}
