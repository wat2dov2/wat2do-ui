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
use crate::api::danger::sounds_like_danger;
use crate::api::json;
use crate::api::routes::clubs::{ClubResponse, clubs_by_ids};
use crate::controlbox::{CAMPUS_HELP, HelpCountry, HelpOffice};

const MAXIMUM_PLACES: usize = 2;
const MAXIMUM_QUESTIONS: usize = 2;
/// The longest question that fits on one line of a phone.
const MAXIMUM_QUESTION_LENGTH: usize = 60;
/// The longest name, date, time or place of a told event that is shown.
const MAXIMUM_DETAIL_LENGTH: usize = 200;

// A place on the site, or something one does there that we have steps for. The
// page knows where each is (`features/contact/lib/places.ts`). No doc comments
// here: they would become a part of the schema the AI gets.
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
    // Who to call: in danger right now, in a crisis, and after an assault. Each
    // card stands alone, with the numbers of the page's school.
    #[serde(rename = "help_911")]
    Help911,
    HelpNow,
    HelpAssault,
}

impl Place {
    fn is_help(self) -> bool {
        matches!(self, Self::Help911 | Self::HelpNow | Self::HelpAssault)
    }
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

/// What a card of help needs to know of the page's school: the numbers that are
/// the same everywhere are the page's own.
#[derive(Debug, Serialize, ToSchema)]
#[schema(as = SiteMessageHelp)]
pub struct Help {
    #[schema(inline)]
    country: HelpCountry,
    /// The school's own office for this card, where we know one.
    #[schema(required)]
    office: Option<Office>,
}

/// An office with a phone or an email address.
#[derive(Debug, Serialize, ToSchema)]
#[schema(as = SiteMessageHelpOffice)]
pub struct Office {
    name: &'static str,
    /// Its phone number as people write it, with its extension.
    #[schema(required)]
    number: Option<&'static str>,
    /// The same one as a phone dials it, such as "+15195550100,4616".
    #[schema(required)]
    dial: Option<String>,
    #[schema(required)]
    email: Option<&'static str>,
}

impl From<&'static HelpOffice> for Office {
    fn from(office: &'static HelpOffice) -> Self {
        let dial = office.phone.as_ref().map(|phone| {
            // The comma waits for the call to be taken.
            let extension = office.extension.as_ref();
            extension.map_or(phone.clone(), |extension| format!("{phone},{extension}"))
        });
        Self {
            name: &office.name,
            number: office.written.as_deref(),
            dial,
            email: office.email.as_deref(),
        }
    }
}

/// What `place` needs to know of `school`, if it is a card of help.
fn help(place: Place, school: &str) -> Option<Help> {
    let campus = CAMPUS_HELP.get(school);
    let office = match place {
        Place::Help911 => campus.map(|campus| &campus.campus_security),
        Place::HelpNow => campus.map(|campus| &campus.counselling),
        Place::HelpAssault => campus.map(|campus| &campus.sexual_violence),
        _ => return None,
    };
    Some(Help {
        country: campus.map_or(HelpCountry::Canada, |campus| campus.country),
        office: office.and_then(Option::as_ref).map(Office::from),
    })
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
    /// Beside a place that is a card of help.
    #[schema(required)]
    help: Option<Help>,
    /// The event the visitor told us about, in their words.
    #[schema(required)]
    noted: Option<EventDetails>,
    /// What the visitor could ask next.
    #[schema(max_items = 2)]
    questions: Vec<String>,
}

impl Cards {
    /// The card of `place` alone, on the pages of `school`.
    pub fn only(place: Place, school: &str) -> Self {
        Self {
            places: vec![place],
            help: help(place, school),
            ..Self::default()
        }
    }

    /// Who can help, when `message` sounds like danger.
    pub fn in_danger(message: &str, school: &str) -> Option<Self> {
        sounds_like_danger(message).then(|| Self::only(Place::HelpNow, school))
    }
}

/// Leaves in `answer` only what may be shown: clubs its searches `found`, a few
/// places, and plain questions. `known` is what `check_plain` takes.
pub fn check(answer: &mut Answer, found: &[&Found], known: &str) {
    // Whoever needs help gets that card and nothing beside it to choose from.
    if let Some(help) = answer.places.iter().copied().find(|place| place.is_help()) {
        answer.places = vec![help];
        answer.questions.clear();
        answer.event.name.clear();
    }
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

/// The cards of a checked `answer` with its `clubs`, `today` at its `school`.
pub fn cards(
    answer: &Answer,
    clubs: Vec<ClubCard>,
    searched: &[(Search, Found)],
    known: &str,
    (school, today): (&str, NaiveDate),
) -> Cards {
    let pages = answer
        .places
        .iter()
        .filter(|place| listing(**place).is_none());
    Cards {
        clubs,
        lists: lists(answer, searched, today),
        places: pages.take(MAXIMUM_PLACES).copied().collect(),
        help: answer.places.iter().find_map(|place| help(*place, school)),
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
/// kinds ("everything this week"), and else whole. Whoever reports a problem or
/// needs help is not offered more to look through.
fn lists(answer: &Answer, found: &[(Search, Found)], today: NaiveDate) -> Vec<Search> {
    if answer.kind == Kind::Problem || answer.places.iter().any(|place| place.is_help()) {
        return Vec::new();
    }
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
    fn whoever_needs_help_gets_that_card_alone() {
        let searched = [(search(json!({"words": "chess"})), found(9, &[1, 2], &[3]))];
        let mut needs_help = answer(json!({
            "places": ["map", "help_assault", "Help_911", "events"],
            "questions": ["Free food today?"],
            "event_ids": [1],
        }));
        assert_eq!(needs_help.places[2], Place::Help911);
        check(&mut needs_help, &[&searched[0].1], "");
        assert_eq!(needs_help.places, [Place::HelpAssault]);
        let here = ("uwaterloo", today());
        let shown = cards(&needs_help, Vec::new(), &searched, "", here);
        assert_eq!(
            serde_json::to_value(shown).unwrap(),
            json!({
                "clubs": [], "lists": [], "places": ["help_assault"],
                "help": {"country": "CA", "office": {
                    "name": "Sexual Violence Prevention and Response Office",
                    "number": null, "dial": null, "email": "svpro@uwaterloo.ca",
                }},
                "noted": null, "questions": [],
            })
        );
        let mut told = answer(json!({"places": ["help_911"]}));
        check(&mut told, &[], "");
        assert_eq!(noted(&told, ""), None, "an event they told us about");
        assert_eq!(json!(told.places), json!(["help_911"]));
    }

    #[test]
    fn each_card_of_help_has_the_schools_own_office() {
        let help = |place, school| json!(Cards::only(place, school).help);
        assert_eq!(
            help(Place::HelpNow, "uwindsor")["office"],
            json!({
                "name": "Student Counselling Centre", "number": "(519) 253-3000 extension 4616",
                "dial": "+15192533000,4616", "email": null,
            })
        );
        let constables = &help(Place::Help911, "uwaterloo")["office"];
        assert_eq!(constables["dial"], "+15198884911");
        assert_eq!(help(Place::HelpNow, "temple")["country"], "US");
        // A school we know no number of, and one that is new.
        for school in ["brocku", "new-school"] {
            let unknown = help(Place::HelpNow, school);
            assert_eq!(
                unknown,
                json!({"country": "CA", "office": null}),
                "{school}"
            );
        }
        assert_eq!(help(Place::SignIn, "uwaterloo"), Value::Null);
    }

    #[test]
    fn a_reported_problem_is_offered_no_list() {
        let searched = [(search(json!({"words": "chess"})), found(2, &[1, 2], &[]))];
        let shown = |kind: &str| {
            let wrong_time = answer(json!({"kind": kind, "event_ids": [1]}));
            lists(&wrong_time, &searched, today()).len()
        };
        assert_eq!((shown("problem"), shown("question")), (0, 1));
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
