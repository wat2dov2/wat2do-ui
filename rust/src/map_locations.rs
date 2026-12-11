//! Coordinates for event map locations, found once and kept.
//!
//! Every place an event names waits in `map_locations` until a worker looks
//! it up: a map location that names one of its school's campus buildings
//! (`campus_buildings`, or the control box's `known_places`) is placed at that
//! building, any other is searched with OpenStreetMap's Nominatim. Every API
//! server runs one worker, and `claim_map_location` lets only one claim be
//! outstanding across all of them, so the whole app keeps to Nominatim's one
//! request a second. Nothing is placed far from its campus (outside the
//! `search_radius_degrees` box around it) unless the map location gives its
//! street address, and only an address one of its events' posts gave counts
//! (`sourced`). Stored coordinates reach every event at that place through
//! the database; schools whose feeds gain pins are refreshed together at most
//! once per `feed_refresh_seconds`.

use std::collections::BTreeSet;
use std::future::Future;
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use regex::Regex;
use serde_json::Value;
use sqlx::PgPool;
use tokio::sync::watch;
use unicode_normalization::UnicodeNormalization;

use crate::campus_buildings;
use crate::controlbox::{EVENT_DISCOVERY, MapGeocoding};

fn control() -> &'static MapGeocoding {
    &EVENT_DISCOVERY.map_geocoding
}

/// `[longitude, latitude]`.
pub type Coordinates = (f64, f64);

static STREET_NUMBER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\A\d+[a-z]?(?:-\d+)?\s+\S").expect("valid regex"));
/// A campus's mailing address is shared by every building on it, so it never
/// places a named building.
static CAMPUS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)universit|college|campus|polytechni").expect("valid regex"));
/// Provinces, states, postal codes and countries never narrow a search to one city.
static REGION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\A(?:[A-Z]{2,3}(?:\s+[A-Z0-9][A-Z0-9 -]*)?|Canada|USA|United States)\z")
        .expect("valid regex")
});
/// A country names no province or state.
static COUNTRY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\A(?:Canada|US|USA|U\.S\.A?\.?|United States(?: of America)?)\z")
        .expect("valid regex")
});
/// A Canadian postal code or a US ZIP code after a province or state's name.
static POSTAL_CODE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\A(?:[a-z]\d[a-z]\s?\d[a-z]\d|\d{5}(?:-\d{4})?)\z").expect("valid regex")
});
/// Provinces and states written out, as `words` reads them, with their codes.
const REGION_NAMES: [(&str, &str); 64] = [
    ("alberta", "AB"),
    ("british columbia", "BC"),
    ("manitoba", "MB"),
    ("new brunswick", "NB"),
    ("newfoundland and labrador", "NL"),
    ("nova scotia", "NS"),
    ("northwest territories", "NT"),
    ("nunavut", "NU"),
    ("ontario", "ON"),
    ("prince edward island", "PE"),
    ("quebec", "QC"),
    ("saskatchewan", "SK"),
    ("yukon", "YT"),
    ("alabama", "AL"),
    ("alaska", "AK"),
    ("arizona", "AZ"),
    ("arkansas", "AR"),
    ("california", "CA"),
    ("colorado", "CO"),
    ("connecticut", "CT"),
    ("delaware", "DE"),
    ("district of columbia", "DC"),
    ("florida", "FL"),
    ("georgia", "GA"),
    ("hawaii", "HI"),
    ("idaho", "ID"),
    ("illinois", "IL"),
    ("indiana", "IN"),
    ("iowa", "IA"),
    ("kansas", "KS"),
    ("kentucky", "KY"),
    ("louisiana", "LA"),
    ("maine", "ME"),
    ("maryland", "MD"),
    ("massachusetts", "MA"),
    ("michigan", "MI"),
    ("minnesota", "MN"),
    ("mississippi", "MS"),
    ("missouri", "MO"),
    ("montana", "MT"),
    ("nebraska", "NE"),
    ("nevada", "NV"),
    ("new hampshire", "NH"),
    ("new jersey", "NJ"),
    ("new mexico", "NM"),
    ("new york", "NY"),
    ("north carolina", "NC"),
    ("north dakota", "ND"),
    ("ohio", "OH"),
    ("oklahoma", "OK"),
    ("oregon", "OR"),
    ("pennsylvania", "PA"),
    ("rhode island", "RI"),
    ("south carolina", "SC"),
    ("south dakota", "SD"),
    ("tennessee", "TN"),
    ("texas", "TX"),
    ("utah", "UT"),
    ("vermont", "VT"),
    ("virginia", "VA"),
    ("washington", "WA"),
    ("west virginia", "WV"),
    ("wisconsin", "WI"),
    ("wyoming", "WY"),
];
static ORDINAL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\A(\d+)(?:st|nd|rd|th)\z").expect("valid regex"));
static PARENTHESES: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\([^)]*\)").expect("valid regex"));
static SPACED_PARENTHESES: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\s*\([^)]*\)").expect("valid regex"));

/// Results that share a building's name but are not the building itself.
const NOT_A_VENUE_AMENITIES: [&str; 14] = [
    "atm",
    "bench",
    "bicycle_parking",
    "charging_station",
    "drinking_water",
    "fountain",
    "parking",
    "parking_entrance",
    "post_box",
    "taxi",
    "telephone",
    "toilets",
    "vending_machine",
    "waste_basket",
];
const NOT_A_VENUE_CATEGORIES: [&str; 4] = ["highway", "public_transport", "railway", "entrance"];
const STREET_WORDS: [(&str, &str); 28] = [
    ("st", "street"),
    ("ave", "avenue"),
    ("av", "avenue"),
    ("rd", "road"),
    ("blvd", "boulevard"),
    ("boul", "boulevard"),
    ("dr", "drive"),
    ("ln", "lane"),
    ("cres", "crescent"),
    ("ct", "court"),
    ("pl", "place"),
    ("ter", "terrace"),
    ("hwy", "highway"),
    ("pkwy", "parkway"),
    ("cir", "circle"),
    ("sq", "square"),
    ("n", "north"),
    ("s", "south"),
    ("e", "east"),
    ("w", "west"),
    ("nord", "north"),
    ("sud", "south"),
    ("est", "east"),
    ("ouest", "west"),
    ("o", "west"),
    ("rue", "street"),
    ("chemin", "road"),
    ("ch", "road"),
];
const STOP_WORDS: [&str; 11] = [
    "the", "of", "at", "in", "and", "de", "du", "des", "la", "le", "les",
];
/// "Québec City" is "Québec" in OpenStreetMap addresses.
const PLACE_WORDS: [&str; 3] = ["city", "ville", "town"];
/// Address parts that name a place itself. A county such as "Region of
/// Waterloo" also covers its neighbouring cities, so it never confirms one.
const LOCALITY_KEYS: [&str; 10] = [
    "city",
    "town",
    "village",
    "municipality",
    "hamlet",
    "suburb",
    "city_district",
    "borough",
    "quarter",
    "neighbourhood",
];

/// `_words`: ASCII-folded, lower-cased words.
fn words(value: &str) -> BTreeSet<String> {
    let plain: String = value
        .nfkd()
        .filter(char::is_ascii)
        .collect::<String>()
        .to_lowercase();
    plain
        .split(|c: char| !c.is_ascii_lowercase() && !c.is_ascii_digit())
        .filter(|word| !word.is_empty())
        .map(str::to_owned)
        .collect()
}

fn without(mut set: BTreeSet<String>, removed: &[&str]) -> BTreeSet<String> {
    set.retain(|word| !removed.contains(&word.as_str()));
    set
}

/// `_place_key`: "Mathematics & Computer (MC)" names the same building as
/// "Mathematics and Computer Building".
fn place_key(name: &str) -> BTreeSet<String> {
    let mut key = without(words(&PARENTHESES.replace_all(name, "")), &STOP_WORDS);
    key.remove("building");
    key.into_iter()
        .map(|word| {
            if word == "center" {
                "centre".to_owned()
            } else {
                word
            }
        })
        .collect()
}

/// A street's words, with types and directions spelled out and ordinals as
/// numbers ("W 3rd St" is "West 3 Street", as is OpenStreetMap's "West 3rd Street").
fn street(value: &str) -> BTreeSet<String> {
    words(value).into_iter().map(street_word).collect()
}

/// Ordinals spelled out, as street names use them ("Second Avenue").
const SPELLED_ORDINALS: [&str; 10] = [
    "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth",
];

/// One word as `street` reads it.
fn street_word(word: String) -> String {
    if let Some(number) = ORDINAL.captures(&word) {
        return number[1].to_owned();
    }
    if let Some(at) = SPELLED_ORDINALS.iter().position(|ordinal| *ordinal == word) {
        return (at + 1).to_string();
    }
    STREET_WORDS
        .iter()
        .find(|(short, _)| *short == word)
        .map_or(word, |(_, long)| (*long).to_owned())
}

/// `value`'s words as `street` reads them, in their order, with apostrophes
/// joining ("Chancellor's" is "chancellors").
fn street_words_in_order(value: &str) -> Vec<String> {
    words_in_order(&value.replace('\'', ""))
        .split(' ')
        .filter(|word| !word.is_empty())
        .map(|word| street_word(word.to_owned()))
        .collect()
}

/// Python's `str.strip()`.
fn strip(value: &str) -> &str {
    crate::text::python_strip(value)
}

fn text<'a>(candidate: &'a Value, key: &str) -> Option<&'a str> {
    candidate.get(key).and_then(Value::as_str)
}

fn address_text<'a>(candidate: &'a Value, key: &str) -> &'a str {
    candidate
        .get("address")
        .and_then(|address| address.get(key))
        .and_then(Value::as_str)
        .unwrap_or_default()
}

/// A candidate's `[lon, lat]` (Nominatim sends them as strings).
fn position(candidate: &Value) -> Result<Coordinates> {
    let read = |key: &str| -> Result<f64> {
        match candidate.get(key) {
            Some(Value::String(text)) => crate::api::validation::parse_python_float(text)
                .with_context(|| format!("candidate {key} {text:?} is not a number")),
            Some(Value::Number(number)) => number.as_f64().context("candidate coordinate"),
            _ => anyhow::bail!("candidate has no {key}"),
        }
    };
    Ok((read("lon")?, read("lat")?))
}

/// Whether `point` lies in the `search_radius_degrees` box around the campus.
fn near_campus(point: Coordinates, center: Coordinates) -> bool {
    let radius = control().search_radius_degrees;
    (point.0 - center.0).abs() <= radius && (point.1 - center.1).abs() <= radius
}

/// The distance between two points, in metres (an equirectangular
/// approximation, exact enough within a city).
pub fn metres_apart(a: Coordinates, b: Coordinates) -> f64 {
    const EARTH_RADIUS_METRES: f64 = 6_371_000.0;
    let latitude = ((a.1 + b.1) / 2.0).to_radians();
    let x = (a.0 - b.0).to_radians() * latitude.cos();
    let y = (a.1 - b.1).to_radians();
    EARTH_RADIUS_METRES * x.hypot(y)
}

fn in_city(candidate: &Value, city: Option<&str>) -> bool {
    let Some(city) = city else { return true };
    let places = words(
        &LOCALITY_KEYS
            .iter()
            .map(|key| address_text(candidate, key))
            .collect::<Vec<_>>()
            .join(" "),
    );
    without(words(city), &PLACE_WORDS).is_subset(&places)
}

fn in_region(candidate: &Value, region: Option<&str>) -> bool {
    region.is_none_or(|region| {
        address_text(candidate, "ISO3166-2-lvl4").ends_with(&format!("-{region}"))
    })
}

fn is_address(candidate: &Value, address: &str) -> bool {
    let (number, rest) = address.split_once(' ').unwrap_or((address, ""));
    address_text(candidate, "house_number").to_lowercase() == number.to_lowercase()
        && street(address_text(candidate, "road")) == street(rest)
}

fn is_venue(
    candidate: &Value,
    venue: &str,
    city: Option<&str>,
    center: Coordinates,
) -> Result<bool> {
    let category = text(candidate, "category");
    let kind = text(candidate, "type");
    if category.is_some_and(|category| NOT_A_VENUE_CATEGORIES.contains(&category))
        || (category == Some("amenity")
            && kind.is_some_and(|kind| NOT_A_VENUE_AMENITIES.contains(&kind)))
    {
        return Ok(false);
    }
    let expected = without(words(venue), &STOP_WORDS);
    if expected.is_empty()
        || !expected.is_subset(&words(text(candidate, "name").unwrap_or_default()))
    {
        return Ok(false);
    }
    // A venue belongs near this campus, never a namesake elsewhere, and in
    // the city its map location names.
    Ok(near_campus(position(candidate)?, center) && in_city(candidate, city))
}

/// How a query's results are accepted.
#[derive(Debug, Clone, PartialEq)]
enum Accept {
    Venue(String),
    /// A street address; `building_only` when the map location names a
    /// campus too, so the address must be its venue's own building.
    Address {
        address: String,
        building_only: bool,
    },
}

/// `_queries`: the searches to try, most specific first, each with its test.
#[derive(Debug)]
struct Queries {
    region: Option<String>,
    city: Option<String>,
    /// The street address the map location gives, if any.
    street: Option<String>,
    list: Vec<(String, Accept)>,
}

/// The province or state a map location's part names, as its code: "ON" and
/// "CA 94720" anywhere, and in the last place before any country, where a
/// province or state goes, "Ontario" and "Saskatchewan S7N 5A3" too (elsewhere
/// "New York" is the city). A country never names one.
fn region_code(part: &str, region_place: bool) -> Option<String> {
    if COUNTRY.is_match(part) {
        return None;
    }
    if REGION.is_match(part) {
        let first_two: String = part.chars().take(2).collect();
        return first_two
            .chars()
            .all(char::is_alphabetic)
            .then_some(first_two);
    }
    if !region_place {
        return None;
    }
    let plain = words_in_order(part);
    REGION_NAMES.iter().find_map(|(name, code)| {
        let rest = plain.strip_prefix(name)?;
        (rest.is_empty() || rest.starts_with(' ') && POSTAL_CODE.is_match(rest.trim()))
            .then(|| (*code).to_owned())
    })
}

/// `value`'s words as `words` reads them, in their order, one space apart.
fn words_in_order(value: &str) -> String {
    value
        .nfkd()
        .filter(char::is_ascii)
        .collect::<String>()
        .to_lowercase()
        .split(|c: char| !c.is_ascii_lowercase() && !c.is_ascii_digit())
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn queries(map_location: &str) -> Queries {
    let parts: Vec<&str> = map_location
        .split(',')
        .map(strip)
        .filter(|part| !part.is_empty())
        .collect();
    let street_at = parts.iter().position(|part| STREET_NUMBER.is_match(part));
    let on_campus = parts.iter().any(|part| CAMPUS.is_match(part));
    let rest = parts.get(1..).unwrap_or_default();
    let locality: Vec<&str> = rest
        .iter()
        .filter(|part| !STREET_NUMBER.is_match(part) && !CAMPUS.is_match(part))
        .copied()
        .collect();
    // Where a province or state written out goes: the last part before any country.
    let region_at = parts.iter().rposition(|part| !COUNTRY.is_match(part));
    let is_region = |at: usize, part: &str| {
        REGION.is_match(part) || region_code(part, Some(at) == region_at).is_some()
    };
    let city = parts
        .iter()
        .enumerate()
        .skip(1)
        .rev()
        .find(|(at, part)| {
            !STREET_NUMBER.is_match(part) && !CAMPUS.is_match(part) && !is_region(*at, part)
        })
        .map(|(_, part)| *part);
    // The province or state every result must be in.
    let region = parts
        .iter()
        .enumerate()
        .skip(1)
        .rev()
        .find_map(|(at, part)| region_code(part, Some(at) == region_at));
    // Nominatim searches inside a named campus or college, where most buildings are mapped.
    let campus = rest
        .iter()
        .find(|part| CAMPUS.is_match(part) && !STREET_NUMBER.is_match(part))
        .copied();
    // The named places before the street and city, most specific first.
    let city_at = city
        .filter(|city| rest.contains(city))
        .and_then(|city| parts.iter().position(|part| *part == city))
        .unwrap_or(parts.len());
    let end = street_at.unwrap_or(parts.len()).min(city_at);
    let names: Vec<&str> = parts
        .iter()
        .take(1)
        .chain(
            parts
                .get(1..end)
                .unwrap_or_default()
                .iter()
                .filter(|part| !CAMPUS.is_match(part)),
        )
        .copied()
        .collect();
    let venue_of = |name: &str| SPACED_PARENTHESES.replace_all(name, "").into_owned();
    let mut list: Vec<(String, Accept)> = Vec::new();
    if street_at != Some(0) {
        if let Some(first) = names.first() {
            list.push((map_location.to_owned(), Accept::Venue(venue_of(first))));
        }
        for name in &names {
            let venue = venue_of(name);
            if let Some(campus) = campus {
                list.push((format!("{venue}, {campus}"), Accept::Venue(venue.clone())));
            }
            let tail = &locality[locality.len().saturating_sub(2)..];
            let query = std::iter::once(venue.as_str())
                .chain(tail.iter().copied())
                .collect::<Vec<_>>()
                .join(", ");
            list.push((query, Accept::Venue(venue.clone())));
        }
    }
    if let Some(at) = street_at {
        list.push((
            parts[at..].join(", "),
            Accept::Address {
                address: parts[at].to_owned(),
                building_only: at > 0 && on_campus,
            },
        ));
    }
    // Like `{query: (query, accept)}`: first position, last test.
    let mut unique: Vec<(String, Accept)> = Vec::new();
    for (query, accept) in list {
        match unique.iter_mut().find(|(seen, _)| *seen == query) {
            Some(existing) => existing.1 = accept,
            None => unique.push((query, accept)),
        }
    }
    Queries {
        region,
        city: city.map(str::to_owned),
        street: street_at.map(|at| parts[at].to_owned()),
        list: unique,
    }
}

/// How many words past its number and street name a text may spread a street
/// address ("2325, rue de l'Université", "75 University Ave. West").
const ADDRESS_SPREAD_WORDS: usize = 3;
/// Words a text may leave out of a street's name, besides its type, its
/// direction and `STOP_WORDS`: "Saint" ("St-Hubert", read as a street type)
/// and directions written as two letters ("114 St NW").
const STREET_NAME_FILLER: [&str; 11] = [
    "saint",
    "sainte",
    "ste",
    "nw",
    "ne",
    "sw",
    "se",
    "northwest",
    "northeast",
    "southwest",
    "southeast",
];

/// Whether a text (its `street_words_in_order`) gives `address`
/// ("66 Chancellors Circle"): its number, then within a few words the words
/// that name its street, however its type, direction and "Saint" are written.
fn gives_address(text: &[String], address: &str) -> bool {
    let (number, street_name) = address
        .split_once(char::is_whitespace)
        .unwrap_or((address, ""));
    let number = street_words_in_order(number);
    let spelled = street_words_in_order(street_name);
    let named: Vec<&String> = spelled
        .iter()
        .filter(|word| {
            !STREET_WORDS.iter().any(|(_, long)| long == word)
                && !STREET_NAME_FILLER.contains(&word.as_str())
                && !STOP_WORDS.contains(&word.as_str())
        })
        .collect();
    let named = if named.is_empty() {
        spelled.iter().collect()
    } else {
        named
    };
    if number.is_empty() {
        return false;
    }
    let reach = named.len() + ADDRESS_SPREAD_WORDS;
    (0..text.len()).any(|at| {
        text[at..].starts_with(&number) && {
            let after = &text[at + number.len()..];
            let after = &after[..reach.min(after.len())];
            named.iter().all(|word| after.contains(word))
        }
    })
}

/// `map_location` without the street addresses that none of `sources` (what
/// its events were read from, `address_sources`) gives. The ingestion agent
/// writes addresses no post gave ("66 Chancellors Circle" for every UManitoba
/// building), and a street address is placed wherever it is, without the
/// near-campus check a venue gets; without it the venue is searched near the
/// campus. `None` when such an address was all it named.
fn sourced(map_location: &str, sources: &[String]) -> Option<String> {
    let texts: Vec<Vec<String>> = sources
        .iter()
        .map(|source| street_words_in_order(source))
        .collect();
    let unsourced = |part: &&str| {
        STREET_NUMBER.is_match(part) && !texts.iter().any(|text| gives_address(text, part))
    };
    let parts: Vec<&str> = map_location
        .split(',')
        .map(strip)
        .filter(|part| !part.is_empty())
        .collect();
    if !parts.iter().any(unsourced) {
        return Some(map_location.to_owned());
    }
    if parts.first().is_some_and(unsourced) {
        return None;
    }
    let kept: Vec<&str> = parts.into_iter().filter(|part| !unsourced(part)).collect();
    Some(kept.join(", "))
}

/// What a map location's street address must come from, for each event at
/// it: its listing's location and its post's text (an Instagram caption or a
/// directory page), as the ingestion agent read them; a listing a person
/// wrote is its own source.
const ADDRESS_SOURCE: &str = "CASE WHEN e.ingestion_source IN ('instagram_scraper', 'directory') \
    THEN concat_ws(' ', e.location, i.post->>'caption', i.post->>'text') \
    ELSE e.map_location END";

/// The `ADDRESS_SOURCE` of every event at `map_location` of school
/// `school_id`, and of `event` (one about to move there).
async fn address_sources(
    db: &PgPool,
    school_id: i32,
    map_location: &str,
    event: Option<i32>,
) -> Result<Vec<String>> {
    let sources: Vec<Option<String>> = sqlx::query_scalar(&format!(
        "SELECT {ADDRESS_SOURCE} FROM public.events e \
         LEFT JOIN public.ingestion_items i ON i.source_url = e.source_url \
         WHERE (e.school_id = $1 AND e.map_location = $2) OR e.id = $3"
    ))
    .bind(school_id)
    .bind(map_location)
    .bind(event)
    .fetch_all(db)
    .await?;
    Ok(sources.into_iter().flatten().collect())
}

/// The point of the first result that is the venue a query asks for. When the
/// map location gives a street address, a result with a street address of its
/// own must be at it: a chain's other branch shares its name.
fn first_venue(
    queries: &Queries,
    venue: &str,
    results: &[Value],
    center: Coordinates,
) -> Result<Option<Coordinates>> {
    for candidate in results {
        let at_its_address = queries.street.as_deref().is_none_or(|street| {
            address_text(candidate, "house_number").is_empty() || is_address(candidate, street)
        });
        if at_its_address
            && in_region(candidate, queries.region.as_deref())
            && is_venue(candidate, venue, queries.city.as_deref(), center)?
        {
            return position(candidate).map(Some);
        }
    }
    Ok(None)
}

/// The point of a street address among a query's results, the one nearest
/// the campus when several match (New York has a 721 Broadway in Manhattan and
/// in Brooklyn). An address that names a campus building must be that
/// building's own: a single mapped building, never the campus itself
/// (`amenity` `university` or `college`) nor a mailing address the campus's
/// buildings share (its results lie more than `shared_address_metres` apart),
/// so it never pins a building at another one.
fn address_point(
    queries: &Queries,
    address: &str,
    building_only: bool,
    results: &[Value],
    center: Coordinates,
) -> Result<Option<Coordinates>> {
    let mut matches: Vec<(&Value, Coordinates)> = Vec::new();
    for candidate in results {
        if in_region(candidate, queries.region.as_deref())
            && is_address(candidate, address)
            && in_city(candidate, queries.city.as_deref())
        {
            matches.push((candidate, position(candidate)?));
        }
    }
    let Some(&(first, point)) = matches
        .iter()
        .min_by(|a, b| metres_apart(a.1, center).total_cmp(&metres_apart(b.1, center)))
    else {
        return Ok(None);
    };
    if !building_only {
        return Ok(Some(point));
    }
    let campus_wide = |candidate: &Value| {
        text(candidate, "category") == Some("amenity")
            && matches!(text(candidate, "type"), Some("university" | "college"))
    };
    let shared = matches.iter().any(|&(candidate, other)| {
        campus_wide(candidate) || metres_apart(point, other) > control().shared_address_metres
    });
    let building = text(first, "category") == Some("building");
    Ok((building && !shared).then_some(point))
}

/// How a map location was placed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlacedBy {
    /// It names a campus building of its school, or a control box known place.
    Building,
    /// Nominatim found the venue it names near the campus.
    Venue,
    /// Nominatim found its street address.
    Address,
}

impl PlacedBy {
    pub fn name(self) -> &'static str {
        match self {
            Self::Building => "building",
            Self::Venue => "venue",
            Self::Address => "address",
        }
    }
}

/// A short building code ("DC", "E7", "SLC"), as the site's `placeMatcher` reads one.
fn is_building_code(text: &str) -> bool {
    text.chars().count() <= 5 && text == text.to_uppercase()
}

/// The places a school's map locations can name, each with its coordinates:
/// every name and alias of its campus buildings, then the control box's
/// `known_places` (places its building table does not name).
pub fn named_places(school: &str) -> Vec<(String, Coordinates)> {
    let mut places: Vec<(String, Coordinates)> = Vec::new();
    for building in campus_buildings::buildings(school) {
        for text in std::iter::once(&building.name).chain(&building.aliases) {
            places.push((text.clone(), building.coordinates()));
        }
    }
    let known = control().known_places.get(school).into_iter().flatten();
    places.extend(known.map(|(name, coordinates)| (name.clone(), *coordinates)));
    places
}

/// The place `map_location` names: the first of its comma-separated parts
/// that, with the parts after it when the name has commas of its own, is one
/// of `places` (compared as `place_key`s, so "Center" is "Centre" and "&" is
/// "and"); at the same part the longest name wins. A building code counts only
/// as the first part, so "Washington, DC" never names the Davis Centre.
fn named_place(map_location: &str, places: &[(String, Coordinates)]) -> Option<Coordinates> {
    let parts: Vec<&str> = map_location.split(',').map(strip).collect();
    for start in 0..parts.len() {
        let mut best: Option<(usize, usize, Coordinates)> = None;
        for (name, coordinates) in places {
            if start > 0 && is_building_code(name) {
                continue;
            }
            let taken = name.split(',').count();
            let Some(window) = parts.get(start..start + taken) else {
                continue;
            };
            let key = place_key(name);
            let longer =
                best.is_none_or(|(parts, length, _)| (taken, name.len()) > (parts, length));
            if longer && !key.is_empty() && place_key(&window.join(",")) == key {
                best = Some((taken, name.len(), *coordinates));
            }
        }
        if let Some((_, _, coordinates)) = best {
            return Some(coordinates);
        }
    }
    None
}

/// `locate`: a campus building or known place named in `map_location` (the
/// school's `named_places`), else the first acceptable Nominatim result, most
/// specific query first.
pub async fn locate<F, Fut>(
    map_location: &str,
    center: Coordinates,
    mut search: F,
    places: &[(String, Coordinates)],
) -> Result<Option<(Coordinates, PlacedBy)>>
where
    F: FnMut(String) -> Fut,
    Fut: Future<Output = Result<Vec<Value>>>,
{
    if let Some(coordinates) = named_place(map_location, places)
        && near_campus(coordinates, center)
    {
        return Ok(Some((coordinates, PlacedBy::Building)));
    }
    let queries = queries(map_location);
    for (query, accept) in &queries.list {
        let results = search(query.clone()).await?;
        let placed = match accept {
            Accept::Venue(venue) => first_venue(&queries, venue, &results, center)?
                .map(|point| (point, PlacedBy::Venue)),
            Accept::Address {
                address,
                building_only,
            } => address_point(&queries, address, *building_only, &results, center)?
                .map(|point| (point, PlacedBy::Address)),
        };
        if placed.is_some() {
            return Ok(placed);
        }
    }
    Ok(None)
}

/// Python's `str(float)` for the viewbox.
fn python_float(value: f64) -> String {
    let text = format!("{value}");
    if text.contains(['.', 'e', 'i', 'N']) {
        text
    } else {
        format!("{text}.0")
    }
}

/// `_search`: one Nominatim query near the campus, then the pause its usage
/// policy needs, whether the request worked or not.
async fn search(client: &wreq::Client, query: &str, center: Coordinates) -> Result<Vec<Value>> {
    let control = control();
    let started = Instant::now();
    let (longitude, latitude) = center;
    let radius = control.search_radius_degrees;
    let viewbox = format!(
        "{},{},{},{}",
        python_float(longitude - radius),
        python_float(latitude + radius),
        python_float(longitude + radius),
        python_float(latitude - radius)
    );
    let mut url = url::Url::parse(&control.search_url)?;
    url.query_pairs_mut()
        .append_pair("q", query)
        .append_pair("format", "jsonv2")
        .append_pair("addressdetails", "1")
        .append_pair("limit", &control.candidate_count.to_string())
        // A preference, not a limit: off-campus venues name their own city.
        .append_pair("viewbox", &viewbox);
    let result = async {
        let response = client.get(url.as_str()).send().await?.error_for_status()?;
        let results: Vec<Value> = serde_json::from_slice(&response.bytes().await?)?;
        anyhow::Ok(results)
    }
    .await;
    let interval = Duration::from_secs_f64(control.request_interval_seconds);
    tokio::time::sleep(interval.saturating_sub(started.elapsed())).await;
    result
}

#[derive(Debug, sqlx::FromRow)]
struct Claimed {
    school_id: i32,
    map_location: String,
}

/// `look_up_next`: claim, look up and store the next waiting place. Returns
/// its school and whether it was found, or `None` when none is waiting or
/// another worker is mid-lookup.
pub async fn look_up_next<F, Fut>(db: &PgPool, search: F) -> Result<Option<(String, bool)>>
where
    F: FnMut(String, Coordinates) -> Fut,
    Fut: Future<Output = Result<Vec<Value>>>,
{
    let control = control();
    let retry_before = chrono::Utc::now() - chrono::Duration::days(control.not_found_retry_days);
    let claimed: Option<Claimed> = sqlx::query_as(
        "SELECT school_id, map_location FROM public.claim_map_location($1, $2) LIMIT 1",
    )
    .bind(control.claim_lease_seconds)
    .bind(retry_before)
    .fetch_optional(db)
    .await?;
    let Some(place) = claimed else {
        return Ok(None);
    };
    look_up(db, &place, search).await.map(Some)
}

/// Look up and store one claimed place, without the street addresses its
/// events' posts never gave (`sourced`). Returns its school and whether it
/// was found.
async fn look_up<F, Fut>(db: &PgPool, place: &Claimed, mut search: F) -> Result<(String, bool)>
where
    F: FnMut(String, Coordinates) -> Fut,
    Fut: Future<Output = Result<Vec<Value>>>,
{
    let slug: Option<String> = sqlx::query_scalar("SELECT slug FROM public.schools WHERE id = $1")
        .bind(place.school_id)
        .fetch_optional(db)
        .await?;
    let slug = slug.unwrap_or_default();
    let coordinates = match EVENT_DISCOVERY.views.map_campus_centers.get(&slug) {
        Some(&center) => {
            let sources = address_sources(db, place.school_id, &place.map_location, None).await?;
            match sourced(&place.map_location, &sources) {
                Some(map_location) => locate(
                    &map_location,
                    center,
                    |query| search(query, center),
                    &named_places(&slug),
                )
                .await?
                .map(|(coordinates, _)| coordinates),
                None => None,
            }
        }
        None => None,
    };
    sqlx::query(
        "UPDATE public.map_locations SET coordinates = $3, looked_up_at = now(), claimed_until = NULL \
         WHERE school_id = $1 AND map_location = $2",
    )
    .bind(place.school_id)
    .bind(&place.map_location)
    .bind(coordinates.map(|(longitude, latitude)| vec![longitude, latitude]))
    .execute(db)
    .await?;
    Ok((slug, coordinates.is_some()))
}

/// `_FeedRefresh`: schools whose feeds gain pins, refreshed together at most
/// once per `feed_refresh_seconds`.
struct FeedRefresh {
    schools: BTreeSet<String>,
    flushed_at: Instant,
}

impl FeedRefresh {
    fn take_when_due(&mut self) -> Option<Vec<String>> {
        if self.flushed_at.elapsed().as_secs_f64() >= control().feed_refresh_seconds {
            self.take()
        } else {
            None
        }
    }

    fn take(&mut self) -> Option<Vec<String>> {
        self.flushed_at = Instant::now();
        (!self.schools.is_empty()).then(|| std::mem::take(&mut self.schools).into_iter().collect())
    }
}

/// The worker loop, with its lookup and feed refresh supplied.
async fn drive<L, LookUp, R, Refresh>(
    mut look_up: L,
    mut revalidate: R,
    mut stopping: watch::Receiver<bool>,
) where
    L: FnMut() -> LookUp,
    LookUp: Future<Output = Result<Option<(String, bool)>>>,
    R: FnMut(Vec<String>) -> Refresh,
    Refresh: Future<Output = ()>,
{
    let mut refresh = FeedRefresh {
        schools: BTreeSet::new(),
        flushed_at: Instant::now(),
    };
    while !*stopping.borrow() {
        let looked_up = match look_up().await {
            Ok(looked_up) => looked_up,
            Err(error) => {
                // The claim lapses after its lease, so the place is tried again later.
                tracing::error!("Map location lookup failed: {error:#}");
                None
            }
        };
        match looked_up {
            None => {
                if let Some(schools) = refresh.take() {
                    revalidate(schools).await;
                }
                let idle = Duration::from_secs_f64(control().idle_poll_seconds);
                let _ = tokio::time::timeout(idle, stopping.wait_for(|stop| *stop)).await;
            }
            Some((school, found)) => {
                if found {
                    refresh.schools.insert(school);
                }
                if let Some(schools) = refresh.take_when_due() {
                    revalidate(schools).await;
                }
            }
        }
    }
    if let Some(schools) = refresh.take() {
        revalidate(schools).await;
    }
}

/// The HTTP client for Nominatim: its user agent, each phase bounded.
pub fn client() -> Result<wreq::Client> {
    let control = control();
    Ok(wreq::Client::builder()
        .user_agent(&control.user_agent)
        .connect_timeout(Duration::from_secs_f64(control.request_timeout_seconds))
        .read_timeout(Duration::from_secs_f64(control.request_timeout_seconds))
        .build()?)
}

const TURN_LOCK: &str = "SELECT pg_advisory_lock(hashtext('public.claim_map_location'))";
const TURN_UNLOCK: &str = "SELECT pg_advisory_unlock(hashtext('public.claim_map_location'))";

/// One Nominatim query outside the workers, in turn with them: holding the lock
/// `claim_map_location` takes, once no worker's claim is outstanding, so no
/// worker claims (and searches) until it is done, and the app still sends one
/// request a second. Reads only, so it runs on a read-only connection.
async fn search_in_turn(
    db: &PgPool,
    client: &wreq::Client,
    query: &str,
    center: Coordinates,
) -> Result<Vec<Value>> {
    let mut connection = db.acquire().await?;
    loop {
        sqlx::query(TURN_LOCK).execute(&mut *connection).await?;
        let claimed: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM public.map_locations WHERE claimed_until > now())",
        )
        .fetch_one(&mut *connection)
        .await?;
        if !claimed {
            break;
        }
        sqlx::query(TURN_UNLOCK).execute(&mut *connection).await?;
        tokio::time::sleep(Duration::from_secs_f64(control().request_interval_seconds)).await;
    }
    let result = search(client, query, center).await;
    sqlx::query(TURN_UNLOCK).execute(&mut *connection).await?;
    result
}

/// Where `map_location` would be placed for `event` of `school`, writing
/// nothing: the coordinates a lookup already stored for it (`cached`), else a
/// lookup as the worker would make it once the event is there, each Nominatim
/// query in turn with the workers'. With how far from the campus it lands, the
/// map location searched when street addresses no post gave were dropped
/// (`sourced`), or why the lookup failed.
pub async fn preview(
    db: &PgPool,
    client: &wreq::Client,
    event: i32,
    school: &str,
    map_location: &str,
) -> Result<Value> {
    let Some(&center) = EVENT_DISCOVERY.views.map_campus_centers.get(school) else {
        return Ok(serde_json::json!({"map_location": map_location, "coordinates": null}));
    };
    let school_id: i32 = sqlx::query_scalar("SELECT id FROM public.schools WHERE slug = $1")
        .bind(school)
        .fetch_one(db)
        .await?;
    let stored: Option<Vec<f64>> = sqlx::query_scalar(
        "SELECT coordinates FROM public.map_locations \
         WHERE school_id = $1 AND map_location = $2 AND coordinates IS NOT NULL",
    )
    .bind(school_id)
    .bind(map_location)
    .fetch_optional(db)
    .await?;
    let sources = address_sources(db, school_id, map_location, Some(event)).await?;
    let searched = sourced(map_location, &sources);
    let mut preview = serde_json::json!({"map_location": map_location, "coordinates": null});
    if searched.as_deref() != Some(map_location) {
        preview["searched"] = serde_json::json!(searched);
    }
    let placed = match (stored.as_deref(), searched.as_deref()) {
        (Some(&[longitude, latitude]), _) => Some(((longitude, latitude), "cached")),
        (_, None) => None,
        (_, Some(searched)) => match locate(
            searched,
            center,
            |query| async move { search_in_turn(db, client, &query, center).await },
            &named_places(school),
        )
        .await
        {
            Ok(placed) => placed.map(|(point, by)| (point, by.name())),
            Err(error) => {
                preview["error"] = serde_json::json!(format!("{error:#}"));
                return Ok(preview);
            }
        },
    };
    if let Some((point, by)) = placed {
        preview["coordinates"] = serde_json::json!([point.0, point.1]);
        preview["placed_by"] = serde_json::json!(by);
        preview["km_from_campus"] =
            serde_json::json!((metres_apart(point, center) / 100.0).round() / 10.0);
    }
    Ok(preview)
}

/// `run`: look up waiting places until `stopping` turns true, refreshing the
/// feeds of schools with new pins, and flush once more on the way out.
pub async fn run(db: PgPool, stopping: watch::Receiver<bool>) {
    let client = match client() {
        Ok(client) => client,
        Err(error) => {
            tracing::error!("Map location lookups cannot start: {error}");
            return;
        }
    };
    drive(
        || {
            look_up_next(&db, |query, center| {
                let client = client.clone();
                async move { search(&client, &query, center).await }
            })
        },
        |schools| async move { crate::revalidation::revalidate_schools(&schools, &["events"]).await },
        stopping,
    )
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::cell::RefCell;

    const WATERLOO: Coordinates = (-80.5449, 43.4723);
    const WESTERN: Coordinates = (-81.2737, 43.0096);
    const NYU: Coordinates = (-73.9965, 40.7295);

    fn place(
        name: Option<&str>,
        lon: f64,
        lat: f64,
        category: &str,
        kind: &str,
        region: &str,
        address: &[(&str, &str)],
    ) -> Value {
        let mut fields = serde_json::Map::new();
        for (key, value) in address {
            fields.insert((*key).to_owned(), json!(value));
        }
        fields.insert("ISO3166-2-lvl4".into(), json!(region));
        json!({
            "name": name,
            "lon": lon.to_string(),
            "lat": lat.to_string(),
            "category": category,
            "type": kind,
            "address": fields,
        })
    }

    fn building(name: &str, lon: f64, lat: f64, city: &str) -> Value {
        place(
            Some(name),
            lon,
            lat,
            "building",
            "university",
            "CA-ON",
            &[("city", city)],
        )
    }

    fn house(lon: f64, lat: f64, region: &str, address: &[(&str, &str)]) -> Value {
        place(None, lon, lat, "place", "house", region, address)
    }

    /// A Nominatim stand-in answering from `results`, recording the queries asked.
    fn run_locate(
        location: &str,
        center: Coordinates,
        results: Vec<(&str, Vec<Value>)>,
        places: &[(String, Coordinates)],
    ) -> (Option<Coordinates>, Vec<String>) {
        let asked = RefCell::new(Vec::new());
        let found = futures_util::FutureExt::now_or_never(locate(
            location,
            center,
            |query: String| {
                asked.borrow_mut().push(query.clone());
                let answer = results
                    .iter()
                    .find(|(asked, _)| *asked == query)
                    .map(|(_, found)| found.clone())
                    .unwrap_or_default();
                async move { Ok(answer) }
            },
            places,
        ))
        .unwrap()
        .unwrap();
        (found.map(|(point, _)| point), asked.into_inner())
    }

    #[test]
    fn skips_same_named_stops_and_keeps_the_building() {
        let location = "Davis Centre, University of Waterloo, Waterloo, ON";
        let (found, asked) = run_locate(
            location,
            WATERLOO,
            vec![(
                location,
                vec![
                    place(
                        Some("Davis Centre"),
                        -80.5426,
                        43.4730,
                        "amenity",
                        "taxi",
                        "CA-ON",
                        &[("city", "Waterloo")],
                    ),
                    place(
                        Some("Davis Centre"),
                        -80.5418,
                        43.4728,
                        "highway",
                        "bus_stop",
                        "CA-ON",
                        &[("city", "Waterloo")],
                    ),
                    building(
                        "William G. Davis Computer Research Centre",
                        -80.5422,
                        43.4727,
                        "Waterloo",
                    ),
                ],
            )],
            &[],
        );
        assert_eq!(found, Some((-80.5422, 43.4727)));
        assert_eq!(asked, [location]);
    }

    #[test]
    fn tries_the_building_and_city_when_the_full_location_finds_nothing() {
        let location = "Mathematics & Computer (MC), University of Waterloo, 200 University Ave W, Waterloo, ON";
        let (found, asked) = run_locate(
            location,
            WATERLOO,
            vec![(
                "Mathematics & Computer, Waterloo, ON",
                vec![building(
                    "Mathematics & Computer Building",
                    -80.5439,
                    43.4720,
                    "Waterloo",
                )],
            )],
            &[],
        );
        assert_eq!(found, Some((-80.5439, 43.4720)));
        assert_eq!(
            asked,
            [
                location,
                "Mathematics & Computer, University of Waterloo",
                "Mathematics & Computer, Waterloo, ON"
            ]
        );
    }

    #[test]
    fn falls_back_from_a_room_to_the_building_that_holds_it() {
        let location = "Mates Office, Student Life Centre, University of Waterloo, 200 University Ave W, Waterloo, ON";
        let (found, asked) = run_locate(
            location,
            WATERLOO,
            vec![(
                "Student Life Centre, University of Waterloo",
                vec![building(
                    "Student Life Centre",
                    -80.5451,
                    43.4718,
                    "Waterloo",
                )],
            )],
            &[],
        );
        assert_eq!(found, Some((-80.5451, 43.4718)));
        assert_eq!(
            asked.last().unwrap(),
            "Student Life Centre, University of Waterloo"
        );
    }

    #[test]
    fn uses_a_college_only_as_the_area_to_search() {
        let location = "Howard W. Rundle Building, Fanshawe College, 137 Dundas St, London, ON";
        let main_campus = building("Fanshawe College", -81.2, 43.01, "London");
        let (found, asked) = run_locate(
            location,
            (-81.2737, 43.0096),
            vec![
                ("Fanshawe College, London, ON", vec![main_campus.clone()]),
                ("Fanshawe College", vec![main_campus]),
            ],
            &[],
        );
        assert_eq!(found, None);
        assert!(asked.contains(&"Howard W. Rundle Building, Fanshawe College".to_owned()));
        assert!(
            !asked
                .iter()
                .any(|query| query.starts_with("Fanshawe College"))
        );
    }

    #[test]
    fn never_pins_a_campus_building_at_the_campus_mailing_address() {
        // The address is asked, but a lone house is not the hall's own building.
        let location =
            "Arts Lecture Hall, University of Waterloo, 200 University Ave W, Waterloo, ON";
        let campus_address = house(
            -80.5450,
            43.4690,
            "CA-ON",
            &[
                ("house_number", "200"),
                ("road", "University Avenue West"),
                ("city", "Waterloo"),
            ],
        );
        let (found, asked) = run_locate(
            location,
            WATERLOO,
            vec![("200 University Ave W, Waterloo, ON", vec![campus_address])],
            &[],
        );
        assert_eq!(found, None);
        assert_eq!(asked.last().unwrap(), "200 University Ave W, Waterloo, ON");
    }

    #[test]
    fn places_an_off_campus_venue_at_its_street_address() {
        let location = "Columbia Icefield, 220 Columbia Street West, Waterloo, ON";
        let address = house(
            -80.5521,
            43.4776,
            "CA-ON",
            &[
                ("house_number", "220"),
                ("road", "Columbia Street West"),
                ("city", "Waterloo"),
            ],
        );
        let wrong = house(
            -80.5500,
            43.4770,
            "CA-ON",
            &[
                ("house_number", "22"),
                ("road", "Columbia Street West"),
                ("city", "Waterloo"),
            ],
        );
        let (found, asked) = run_locate(
            location,
            WATERLOO,
            vec![(
                "220 Columbia Street West, Waterloo, ON",
                vec![wrong, address],
            )],
            &[],
        );
        assert_eq!(found, Some((-80.5521, 43.4776)));
        assert_eq!(
            asked.last().unwrap(),
            "220 Columbia Street West, Waterloo, ON"
        );
    }

    #[test]
    fn matches_abbreviated_street_types_and_directions() {
        let location = "123 Slater St, Ottawa, ON";
        let address = place(
            None,
            -75.6980,
            45.4210,
            "building",
            "office",
            "CA-ON",
            &[
                ("house_number", "123"),
                ("road", "Slater Street"),
                ("city", "Ottawa"),
            ],
        );
        let (found, _) = run_locate(location, WATERLOO, vec![(location, vec![address])], &[]);
        assert_eq!(found, Some((-75.6980, 45.4210)));
    }

    #[test]
    fn rejects_a_same_named_venue_in_another_city() {
        let location = "On the Rox, University of Waterloo, Waterloo, ON";
        let elsewhere = place(
            Some("On The Rox"),
            -93.28,
            44.97,
            "amenity",
            "bar",
            "CA-ON",
            &[("city", "Minneapolis")],
        );
        let (found, _) = run_locate(
            location,
            WATERLOO,
            vec![
                (location, vec![elsewhere.clone()]),
                ("On the Rox, Waterloo, ON", vec![elsewhere]),
            ],
            &[],
        );
        assert_eq!(found, None);
    }

    #[test]
    fn keeps_a_bare_building_name_on_campus() {
        let namesake = building("Hagey Hall", -79.38, 43.65, "Toronto");
        let hall = building(
            "J.G. Hagey Hall of the Humanities",
            -80.5420,
            43.4686,
            "Waterloo",
        );
        let (found, _) = run_locate(
            "Hagey Hall",
            WATERLOO,
            vec![("Hagey Hall", vec![namesake, hall])],
            &[],
        );
        assert_eq!(found, Some((-80.5420, 43.4686)));
    }

    #[test]
    fn matches_a_city_named_with_its_place_word() {
        let location = "Pavillon Alphonse-Desjardins, Université Laval, Québec City";
        let pavillon = place(
            Some("Pavillon Alphonse-Desjardins"),
            -71.2747,
            46.7817,
            "building",
            "university",
            "CA-QC",
            &[("city", "Québec")],
        );
        let (found, _) = run_locate(
            location,
            (-71.2747, 46.7817),
            vec![(location, vec![pavillon])],
            &[],
        );
        assert_eq!(found, Some((-71.2747, 46.7817)));
    }

    #[test]
    fn rejects_a_namesake_in_a_neighbouring_city_of_the_same_region() {
        let location = "The Lounge, University of Waterloo, Waterloo, ON";
        let salon = place(
            Some("The Grooming Lounge"),
            -80.31,
            43.36,
            "shop",
            "hairdresser",
            "CA-ON",
            &[("city", "Cambridge"), ("county", "Region of Waterloo")],
        );
        let (found, _) = run_locate(
            location,
            WATERLOO,
            vec![
                (location, vec![salon.clone()]),
                ("The Lounge, Waterloo, ON", vec![salon]),
            ],
            &[],
        );
        assert_eq!(found, None);
    }

    #[test]
    fn rejects_a_same_named_city_in_another_country() {
        let location = "Sheridan, Western University, London, ON";
        let england = place(
            Some("Sheridan Place"),
            -0.33,
            51.57,
            "building",
            "yes",
            "GB-ENG",
            &[("city", "London")],
        );
        let (found, _) = run_locate(
            location,
            (-81.2737, 43.0096),
            vec![
                (location, vec![england.clone()]),
                ("Sheridan, London, ON", vec![england]),
            ],
            &[],
        );
        assert_eq!(found, None);
    }

    #[test]
    fn rejects_the_same_street_address_in_another_city() {
        let location = "Alumni Ventures, 183 Madison Avenue, New York, NY";
        let elsewhere = house(
            -73.65,
            40.60,
            "US-NY",
            &[
                ("house_number", "183"),
                ("road", "Madison Avenue"),
                ("village", "Island Park"),
            ],
        );
        let manhattan = house(
            -73.98,
            40.75,
            "US-NY",
            &[
                ("house_number", "183"),
                ("road", "Madison Avenue"),
                ("city", "New York"),
                ("borough", "Manhattan"),
            ],
        );
        let (found, _) = run_locate(
            location,
            (-73.9965, 40.7295),
            vec![(
                "183 Madison Avenue, New York, NY",
                vec![elsewhere, manhattan],
            )],
            &[],
        );
        assert_eq!(found, Some((-73.98, 40.75)));
    }

    #[test]
    fn uses_a_known_building_before_searching() {
        let known = [
            ("Davis Centre".to_owned(), (-80.54204, 43.4725)),
            (
                "University Community Centre".to_owned(),
                (-81.27617, 43.00866),
            ),
        ];
        let (found, asked) = run_locate(
            "Davis Center (DC), University of Waterloo, 200 University Ave W, Waterloo, ON",
            WATERLOO,
            vec![],
            &known,
        );
        assert_eq!(found, Some((-80.54204, 43.4725)));
        assert!(asked.is_empty());
        // A bar inside a known building is placed at that building.
        let (found, _) = run_locate(
            "Mustang Lounge, University Community Centre, Western University, London, ON",
            WESTERN,
            vec![],
            &known,
        );
        assert_eq!(found, Some((-81.27617, 43.00866)));
        // Never one far from the campus.
        let (found, _) = run_locate("University Community Centre", WATERLOO, vec![], &known);
        assert_eq!(found, None);
    }

    #[test]
    fn known_places_name_only_what_building_tables_do_not() {
        for (school, known) in &control().known_places {
            let center = EVENT_DISCOVERY.views.map_campus_centers[school];
            for (name, coordinates) in known {
                let key = place_key(name);
                assert!(
                    campus_buildings::buildings(school).iter().all(|building| {
                        std::iter::once(&building.name)
                            .chain(&building.aliases)
                            .all(|text| place_key(text) != key)
                    }),
                    "{school}'s building table already names {name}"
                );
                assert!(near_campus(*coordinates, center), "{school} {name}");
            }
        }
    }

    fn building_at(school: &str, id: &str) -> Option<Coordinates> {
        campus_buildings::buildings(school)
            .iter()
            .find(|building| building.id == id)
            .map(campus_buildings::Building::coordinates)
    }

    #[test]
    fn places_a_campus_building_its_school_lists_without_searching() {
        let center = |school: &str| EVENT_DISCOVERY.views.map_campus_centers[school];
        for (school, location, id) in [
            // The labeler's map location for a building it picked.
            (
                "uwaterloo",
                "J.G. Hagey Hall of the Humanities, Humanities Theatre, University of Waterloo",
                "HH",
            ),
            (
                "uwaterloo",
                "Modern Languages, Theatre of the Arts, University of Waterloo",
                "ML",
            ),
            (
                "ubc",
                "Irving K. Barber Learning Centre, University of British Columbia",
                "IBLC",
            ),
            // A name or alias the ingestion agent wrote, room and all.
            (
                "uwaterloo",
                "Davis Center, University of Waterloo, 200 University Ave W, Waterloo, ON",
                "DC",
            ),
            (
                "uwaterloo",
                "Room 2034, Mathematics and Computer, University of Waterloo",
                "MC",
            ),
            (
                "uwaterloo",
                "PAS Building, University of Waterloo, 200 University Ave W, Waterloo, ON",
                "PAS",
            ),
            ("uwaterloo", "SLC, University of Waterloo", "SLC"),
            // Rooms and halls clubs name, each inside its building.
            (
                "brocku",
                "Brock Makerspace, Brock University, St. Catharines, ON",
                "RFP",
            ),
            (
                "carleton",
                "Ravens' Nest, Carleton University, 1125 Colonel By Dr, Ottawa, ON",
                "AH",
            ),
            (
                "uwindsor",
                "Toldo Lancer Centre, University of Windsor, 2555 College Ave, Windsor, ON",
                "SD",
            ),
            (
                "uwindsor",
                "Lancer Commons, University of Windsor, Windsor, ON",
                "SD",
            ),
            (
                "queensu",
                "Smith School of Business, Queen's University, 143 Union St, Kingston, ON",
                "goodes-hall",
            ),
            (
                "ottawa",
                "UCU Terminus, University of Ottawa, 85 University Private, Ottawa, ON",
                "UCU",
            ),
        ] {
            let (found, asked) =
                run_locate(location, center(school), vec![], &named_places(school));
            assert_eq!(found, building_at(school, id), "{location}");
            assert!(found.is_some() && asked.is_empty(), "{location}");
        }
        // Places no building table names: Glendon's York Hall, and Waterloo's
        // Student Life Centre, where Laurier clubs meet.
        for (school, location, name) in [
            (
                "yorku",
                "York Hall, Glendon Campus, York University, Toronto, Ontario",
                "York Hall",
            ),
            (
                "wlu",
                "Student Life Centre, Wilfrid Laurier University, 75 University Ave W, Waterloo, ON",
                "Student Life Centre",
            ),
        ] {
            let (found, asked) =
                run_locate(location, center(school), vec![], &named_places(school));
            assert_eq!(
                found,
                Some(control().known_places[school][name]),
                "{location}"
            );
            assert!(asked.is_empty(), "{location}");
        }
        // A code names a building only as the first part, and rooms or other
        // words are not its name: these are searched instead.
        for location in [
            "Smithsonian, Washington, DC",
            "ML 354",
            "Columbia Icefield Fields, Waterloo, ON",
        ] {
            let (found, asked) = run_locate(
                location,
                center("uwaterloo"),
                vec![],
                &named_places("uwaterloo"),
            );
            assert_eq!(found, None, "{location}");
            assert!(!asked.is_empty(), "{location}");
        }
    }

    #[test]
    fn a_campus_building_is_placed_at_its_own_street_address() {
        let location = "Kimmel Center for University Life, New York University, 60 Washington Square S, New York, NY";
        let kimmel = place(
            Some("Helen and Martin Kimmel Center for University Life"),
            -73.99787,
            40.72979,
            "building",
            "university",
            "US-NY",
            &[
                ("house_number", "60"),
                ("road", "Washington Square South"),
                ("city", "New York"),
            ],
        );
        let cafe = place(
            Some("The Market Place at Kimmel"),
            -73.99811,
            40.72964,
            "amenity",
            "fast_food",
            "US-NY",
            &[
                ("house_number", "60"),
                ("road", "Washington Square South"),
                ("city", "New York"),
            ],
        );
        let (found, asked) = run_locate(
            location,
            NYU,
            vec![("60 Washington Square S, New York, NY", vec![kimmel, cafe])],
            &[],
        );
        assert_eq!(found, Some((-73.99787, 40.72979)));
        assert_eq!(
            asked.last().unwrap(),
            "60 Washington Square S, New York, NY"
        );
    }

    #[test]
    fn never_pins_a_campus_building_at_a_mailing_address_its_campus_shares() {
        let brock = |name: &str, lon: f64, lat: f64| {
            place(
                Some(name),
                lon,
                lat,
                "building",
                "university",
                "CA-ON",
                &[
                    ("house_number", "1812"),
                    ("road", "Sir Isaac Brock Way"),
                    ("city", "St. Catharines"),
                ],
            )
        };
        let location =
            "Brock Makerspace, Brock University, 1812 Sir Isaac Brock Way, St. Catharines, ON";
        let (found, _) = run_locate(
            location,
            (-79.2477, 43.1176),
            vec![(
                "1812 Sir Isaac Brock Way, St. Catharines, ON",
                vec![
                    brock("Goodman School of Business", -79.2481, 43.1191),
                    brock("Walker Sports Complex", -79.2519, 43.1193),
                ],
            )],
            &[],
        );
        assert_eq!(found, None);
        // Nor at the campus itself.
        let location = "Aquatics Centre, University of Calgary, 2500 University Dr NW, Calgary, AB";
        let campus = place(
            Some("University of Calgary"),
            -114.1388,
            51.0751,
            "amenity",
            "university",
            "CA-AB",
            &[
                ("house_number", "2500"),
                ("road", "University Drive NW"),
                ("city", "Calgary"),
            ],
        );
        let (found, _) = run_locate(
            location,
            (-114.1335, 51.0781),
            vec![("2500 University Dr NW, Calgary, AB", vec![campus])],
            &[],
        );
        assert_eq!(found, None);
    }

    #[test]
    fn never_places_a_venue_far_from_its_campus_without_an_address() {
        let location = "Nuvo Event Hall, Brampton, ON";
        let hall = place(
            Some("Nuvo Event Hall"),
            -79.7624,
            43.7315,
            "amenity",
            "events_venue",
            "CA-ON",
            &[("city", "Brampton")],
        );
        let (found, _) = run_locate(location, WESTERN, vec![(location, vec![hall.clone()])], &[]);
        assert_eq!(found, None);
        // Its street address places it wherever it is.
        let location = "Nuvo Event Hall, 1 Nuvo Way, Brampton, ON";
        let addressed = place(
            Some("Nuvo Event Hall"),
            -79.7624,
            43.7315,
            "amenity",
            "events_venue",
            "CA-ON",
            &[
                ("house_number", "1"),
                ("road", "Nuvo Way"),
                ("city", "Brampton"),
            ],
        );
        let (found, _) = run_locate(
            location,
            WESTERN,
            vec![("1 Nuvo Way, Brampton, ON", vec![addressed])],
            &[],
        );
        assert_eq!(found, Some((-79.7624, 43.7315)));
    }

    #[test]
    fn never_takes_a_namesake_branch_at_another_address() {
        let location = "Darcy McGee's, 44 Sparks St, Ottawa, ON";
        let branch = |road: &str, number: &str, lon: f64, lat: f64| {
            place(
                Some("Darcy McGee's"),
                lon,
                lat,
                "amenity",
                "pub",
                "CA-ON",
                &[("house_number", number), ("road", road), ("city", "Ottawa")],
            )
        };
        let (found, _) = run_locate(
            location,
            (-75.6835, 45.4231),
            vec![
                (
                    location,
                    vec![branch("Hazeldean Road", "1100", -75.8989, 45.2962)],
                ),
                (
                    "44 Sparks St, Ottawa, ON",
                    vec![branch("Sparks Street", "44", -75.6966, 45.4228)],
                ),
            ],
            &[],
        );
        assert_eq!(found, Some((-75.6966, 45.4228)));
    }

    #[test]
    fn takes_the_matching_address_nearest_the_campus() {
        let house = |suburb: &str, lon: f64, lat: f64| {
            place(
                None,
                lon,
                lat,
                "place",
                "house",
                "US-NY",
                &[
                    ("house_number", "721"),
                    ("road", "Broadway"),
                    ("suburb", suburb),
                    ("city", "New York"),
                ],
            )
        };
        let (found, _) = run_locate(
            "Shubert Theater, 721 Broadway, New York, NY",
            NYU,
            vec![(
                "721 Broadway, New York, NY",
                vec![
                    house("Brooklyn", -73.9425, 40.7013),
                    house("Manhattan", -73.9936, 40.7295),
                ],
            )],
            &[],
        );
        assert_eq!(found, Some((-73.9936, 40.7295)));
    }

    #[test]
    fn reads_a_province_or_state_however_it_is_written_and_never_a_country() {
        let read = |map_location: &str| {
            let queries = queries(map_location);
            (queries.city, queries.region)
        };
        let toronto = (Some("Toronto".to_owned()), Some("ON".to_owned()));
        assert_eq!(read("720 Spadina Ave, Toronto, ON"), toronto);
        assert_eq!(read("720 Spadina Ave, Toronto, Ontario"), toronto);
        assert_eq!(read("720 Spadina Ave, Toronto, ON, Canada"), toronto);
        assert_eq!(read("720 Spadina Ave, Toronto, Ontario, Canada"), toronto);
        assert_eq!(
            read("Louis', 93 Campus Drive, Saskatoon, Saskatchewan S7N 5A3"),
            (Some("Saskatoon".to_owned()), Some("SK".to_owned()))
        );
        assert_eq!(
            read("Kimmel Center, 60 Washington Square S, New York, New York"),
            (Some("New York".to_owned()), Some("NY".to_owned()))
        );
        assert_eq!(
            read("Kimmel Center, 60 Washington Square S, New York, NY 10012"),
            (Some("New York".to_owned()), Some("NY".to_owned()))
        );
        assert_eq!(
            read("Gates Hall, Cornell University, Ithaca, NY, USA"),
            (Some("Ithaca".to_owned()), Some("NY".to_owned()))
        );
        assert_eq!(
            read("Pavillon Desjardins, Université Laval, Québec, Québec"),
            (Some("Québec".to_owned()), Some("QC".to_owned()))
        );
        // A name that only starts like a state is a place.
        assert_eq!(
            read("Bobst Library, New York University, New Yorker Hotel"),
            (Some("New Yorker Hotel".to_owned()), None)
        );
    }

    #[test]
    fn reads_ordinal_streets_as_numbers() {
        assert_eq!(street("12988 84th Avenue"), street("12988 84 Avenue"));
        assert_eq!(street("80 W 3rd St"), street("80 West 3rd Street"));
    }

    #[test]
    fn drops_a_street_address_no_post_gave() {
        let location =
            "Engineering Building, University of Manitoba, 66 Chancellors Circle, Winnipeg, MB";
        let dropped = Some("Engineering Building, University of Manitoba, Winnipeg, MB");
        for sources in [
            vec![],
            vec!["Study night in the Engineering Building, room 101! Free pizza.".to_owned()],
            // The number elsewhere in the text is not the address.
            vec!["Only 66 seats left, so come early to Chancellors Hall!".to_owned()],
            vec!["66 Main St".to_owned(), "Chancellors Circle".to_owned()],
        ] {
            assert_eq!(
                sourced(location, &sources).as_deref(),
                dropped,
                "{sources:?}"
            );
        }
        // The agent's number for the Kraft Center was not the post's.
        assert_eq!(
            sourced(
                "Kraft Center, Columbia University, 615 W 113th St, New York, NY",
                &["Kraft Center, 606 W 115th St, room 4C".to_owned()],
            )
            .as_deref(),
            Some("Kraft Center, Columbia University, New York, NY")
        );
        // Nothing is left to place when the address was all it named.
        assert_eq!(sourced("66 Chancellors Circle, Winnipeg, MB", &[]), None);
        // A map location with no street address stays as it is.
        let named = "Davis Centre, University of Waterloo, Waterloo, ON";
        assert_eq!(sourced(named, &[]).as_deref(), Some(named));
    }

    #[test]
    fn keeps_a_street_address_its_post_gives_however_it_is_written() {
        for (location, source) in [
            (
                "Toldo Lancer Centre, University of Windsor, 2555 College Ave, Windsor, ON",
                "Toldo Lancer Centre, 2555 College Ave",
            ),
            (
                "Kimmel Center, 60 Washington Square S, New York, NY",
                "📍 Kimmel (60 Washington Sq. South), room 905",
            ),
            (
                "Cafe Lune, 80 West 3rd Street, New York, NY",
                "at 80 W. 3rd St.",
            ),
            (
                "Pavillon Desjardins, 2325 Rue de l'Université, Québec, QC",
                "au 2325, rue de l’Université",
            ),
            (
                "The Duke, 12-14 Main St, Hamilton, ON",
                "12-14 Main Street East",
            ),
            (
                "Pub, 66 Chancellors Circle, Winnipeg, MB",
                "at 66 Chancellor's Circle",
            ),
            ("Union, 1 Avenue Rd, Toronto, ON", "1 Avenue Road"),
            (
                "Party, 4450 Rue Saint-Hubert, Montréal, QC",
                "4450 Rue St-Hubert, Montreal",
            ),
            (
                "Salle 3036, 7077 Avenue du Parc, Montréal, QC",
                "Salle 3036, 7077 Av Parc",
            ),
            (
                "Tree Sale, 8203 114 St NW, Edmonton, AB",
                "Corbett Hall Parking Lot, 8203-114 St.",
            ),
            (
                "Studio, 111 Second Avenue, New York, NY",
                "Normandy studio, 111 2nd ave",
            ),
        ] {
            let sources = ["Games night!".to_owned(), source.to_owned()];
            assert_eq!(
                sourced(location, &sources).as_deref(),
                Some(location),
                "{source}"
            );
        }
    }

    #[test]
    fn a_dropped_address_leaves_the_venue_to_the_near_campus_check() {
        let location = "Nuvo Event Hall, 1 Nuvo Way, Brampton, ON";
        let addressed = place(
            Some("Nuvo Event Hall"),
            -79.7624,
            43.7315,
            "amenity",
            "events_venue",
            "CA-ON",
            &[
                ("house_number", "1"),
                ("road", "Nuvo Way"),
                ("city", "Brampton"),
            ],
        );
        let results = || {
            vec![
                (location, vec![addressed.clone()]),
                ("Nuvo Event Hall, Brampton, ON", vec![addressed.clone()]),
                ("1 Nuvo Way, Brampton, ON", vec![addressed.clone()]),
            ]
        };
        let given = ["Formal at Nuvo Event Hall, 1 Nuvo Way!".to_owned()];
        let kept = sourced(location, &given).unwrap();
        let (found, _) = run_locate(&kept, WESTERN, results(), &[]);
        assert_eq!(found, Some((-79.7624, 43.7315)));
        // Without the address, the hall is too far from Western to be placed.
        let searched = sourced(location, &["Formal at Nuvo Event Hall!".to_owned()]).unwrap();
        assert_eq!(searched, "Nuvo Event Hall, Brampton, ON");
        let (found, asked) = run_locate(&searched, WESTERN, results(), &[]);
        assert_eq!(found, None);
        assert!(
            asked.iter().all(|query| !query.contains("Nuvo Way")),
            "{asked:?}"
        );
    }

    #[test]
    fn says_how_a_place_was_found() {
        let found = futures_util::FutureExt::now_or_never(locate(
            "Davis Centre",
            WATERLOO,
            |_| async { Ok(vec![]) },
            &named_places("uwaterloo"),
        ))
        .unwrap()
        .unwrap();
        assert_eq!(found.map(|(_, by)| by), Some(PlacedBy::Building));
        assert!((metres_apart((-80.5422, 43.4727), (-80.5422, 43.4736)) - 100.0).abs() < 1.0);
    }

    #[test]
    fn duplicate_queries_keep_their_first_position_and_last_test() {
        let built = queries("Hall, Waterloo");
        let texts: Vec<&str> = built.list.iter().map(|(query, _)| query.as_str()).collect();
        assert_eq!(texts, ["Hall, Waterloo"]);
        assert!(queries("").list.is_empty());
        assert!(queries(" , ").list.is_empty());
    }

    #[test]
    fn a_location_with_no_names_is_not_searched() {
        // test_a_location_with_no_names_is_not_searched (main's de989a431).
        for location in ["", " , ", ",,"] {
            let (found, asked) = run_locate(location, WATERLOO, vec![], &[]);
            assert_eq!(found, None, "{location:?}");
            assert!(asked.is_empty(), "{location:?}");
        }
    }

    #[tokio::test]
    async fn run_refreshes_feeds_of_schools_that_gained_pins_and_survives_failures() {
        // test_run_refreshes_feeds_of_schools_that_gained_pins_and_survives_failures
        let (stop, stopping) = watch::channel(false);
        let mut results = vec![
            Ok(Some(("uwaterloo".to_owned(), true))),
            Ok(Some(("uwaterloo".to_owned(), false))),
            Ok(Some(("ubc".to_owned(), true))),
            Err(anyhow::anyhow!("database unavailable")),
        ]
        .into_iter();
        let refreshed = std::sync::Mutex::new(Vec::new());
        drive(
            || {
                let next = results.next().expect("no lookups after stopping");
                if next.is_err() {
                    stop.send(true).unwrap();
                }
                async move { next }
            },
            |schools| {
                refreshed.lock().unwrap().push(schools);
                async {}
            },
            stopping,
        )
        .await;
        assert_eq!(
            refreshed.into_inner().unwrap(),
            vec![vec!["ubc".to_owned(), "uwaterloo".to_owned()]]
        );
    }

    #[test]
    fn viewbox_numbers_print_like_python() {
        // Python: -80.5449 - 0.3, 43.4723 + 0.3, 44.0
        assert_eq!(python_float(-80.5449 - 0.3), "-80.8449");
        assert_eq!(python_float(43.4723 + 0.3), "43.772299999999994");
        assert_eq!(python_float(44.0), "44.0");
    }

    #[test]
    fn words_fold_accents_and_split_on_punctuation() {
        assert_eq!(
            words("Québec-City (MC) Hall"),
            ["city", "hall", "mc", "quebec"]
                .into_iter()
                .map(str::to_owned)
                .collect()
        );
        assert_eq!(
            place_key("Mathematics & Computer (MC)"),
            place_key("Mathematics and Computer Building")
        );
    }
}

#[cfg(test)]
mod database_tests {
    //! The map location worker against a real Postgres loaded with our schema
    //! (see `crate::api::test_database`). Every test names places nobody else
    //! uses, so the tests run in parallel without seeing each other's rows.

    use std::sync::Mutex;

    use serde_json::{Value, json};
    use sqlx::PgPool;
    use uuid::Uuid;

    use super::{Claimed, address_sources, look_up, sourced};
    use crate::api::test_database::database;

    async fn waterloo(db: &PgPool) -> i32 {
        sqlx::query_scalar("SELECT id FROM public.schools WHERE slug = 'uwaterloo'")
            .fetch_one(db)
            .await
            .unwrap()
    }

    /// A map location at a room nobody else names, with this street address.
    fn games_room(address: &str) -> String {
        let token = &Uuid::new_v4().simple().to_string()[..12];
        format!("Games Room {token}, University of Waterloo, {address}, Waterloo, ON")
    }

    /// An event at `map_location` listed by `source` (`instagram_scraper`,
    /// `directory` or `manual`) at `location`, from a post reading `post`.
    async fn listed(
        db: &PgPool,
        source: &str,
        location: &str,
        map_location: &str,
        post: Option<Value>,
    ) -> i32 {
        let school = waterloo(db).await;
        let source_url = format!(
            "https://www.instagram.com/p/{}/",
            &Uuid::new_v4().simple().to_string()[..11]
        );
        if let Some(post) = post {
            sqlx::query(
                "INSERT INTO public.ingestion_items (source_url, school_id, source, status, post) \
                 VALUES ($1, $2, 'instagram', 'done', $3)",
            )
            .bind(&source_url)
            .bind(school)
            .bind(post)
            .execute(db)
            .await
            .unwrap();
        }
        sqlx::query_scalar(
            "INSERT INTO public.events (title, location, club, school_id, source_url, \
                 ingestion_source, map_location) \
             VALUES ('Games Night', $1, 'Games Club', $2, $3, $4, $5) RETURNING id",
        )
        .bind(location)
        .bind(school)
        .bind(&source_url)
        .bind(source)
        .bind(map_location)
        .fetch_one(db)
        .await
        .unwrap()
    }

    async fn searched(db: &PgPool, map_location: &str, event: Option<i32>) -> Option<String> {
        let sources = address_sources(db, waterloo(db).await, map_location, event)
            .await
            .unwrap();
        sourced(map_location, &sources)
    }

    #[tokio::test]
    async fn a_street_address_counts_only_when_a_post_or_a_person_gave_it() {
        let Some(db) = database() else { return };
        let caption = |text: &str| Some(json!({"caption": text}));
        let page = |text: &str| Some(json!({"text": text, "details": {}}));
        let without = |map_location: &str| map_location.replace(", 66 Chancellors Circle", "");

        // The agent's own address, which neither the caption nor the location gives.
        let invented = games_room("66 Chancellors Circle");
        listed(
            &db,
            "instagram_scraper",
            "Games Room",
            &invented,
            caption("Games night, 7pm in the games room!"),
        )
        .await;
        listed(&db, "instagram_scraper", "Games Room", &invented, None).await;
        assert_eq!(
            searched(&db, &invented, None).await,
            Some(without(&invented))
        );

        // Any event at the place whose location, caption or directory page gives it.
        for (source, location, post) in [
            (
                "instagram_scraper",
                "Games Room, 66 Chancellors Circle",
                caption("Games night!"),
            ),
            (
                "instagram_scraper",
                "Games Room",
                caption("Games night at 66 Chancellor's Circle"),
            ),
            (
                "directory",
                "Games Room",
                page("Where: Games Room (66 Chancellors Cir.)"),
            ),
            // A listing a person wrote gives its own map location.
            ("manual", "Games Room", None),
        ] {
            let given = games_room("66 Chancellors Circle");
            listed(
                &db,
                "instagram_scraper",
                "Games Room",
                &given,
                caption("Games night!"),
            )
            .await;
            listed(&db, source, location, &given, post).await;
            assert_eq!(
                searched(&db, &given, None).await,
                Some(given.clone()),
                "{source} {location}"
            );
        }

        // A dry run counts the event about to move to the place.
        let moving = games_room("66 Chancellors Circle");
        let event = listed(
            &db,
            "instagram_scraper",
            "Games Room, 66 Chancellors Circle",
            &games_room("1 Elsewhere St"),
            None,
        )
        .await;
        assert_eq!(searched(&db, &moving, None).await, Some(without(&moving)));
        assert_eq!(
            searched(&db, &moving, Some(event)).await,
            Some(moving.clone())
        );
    }

    #[tokio::test]
    async fn the_worker_never_searches_a_street_address_no_post_gave() {
        let Some(db) = database() else { return };
        let school = waterloo(&db).await;
        // Nominatim would place the address 1,400 km away: a street address skips the near-campus check.
        let answer = |query: &str| -> Vec<Value> {
            if !query.starts_with("66 Chancellors Circle") {
                return vec![];
            }
            vec![json!({
                "lon": "-97.1360", "lat": "49.8090", "category": "building", "type": "university",
                "address": {"house_number": "66", "road": "Chancellors Circle", "city": "Waterloo",
                            "ISO3166-2-lvl4": "CA-ON"},
            })]
        };
        let stored = |map_location: String| {
            let db = db.clone();
            async move {
                sqlx::query_as::<_, (Option<Vec<f64>>, bool)>(
                    "SELECT coordinates, looked_up_at IS NOT NULL FROM public.map_locations \
                     WHERE school_id = $1 AND map_location = $2",
                )
                .bind(school)
                .bind(map_location)
                .fetch_one(&db)
                .await
                .unwrap()
            }
        };

        for (caption, found) in [
            ("Games night in the games room!", None),
            (
                "Games night at 66 Chancellors Circle!",
                Some(vec![-97.136, 49.809]),
            ),
        ] {
            let map_location = games_room("66 Chancellors Circle");
            listed(
                &db,
                "instagram_scraper",
                "Games Room",
                &map_location,
                Some(json!({"caption": caption})),
            )
            .await;
            let asked = Mutex::new(Vec::new());
            let place = Claimed {
                school_id: school,
                map_location: map_location.clone(),
            };
            let looked_up = look_up(&db, &place, |query, _| {
                asked.lock().unwrap().push(query.clone());
                let results = answer(&query);
                async move { Ok(results) }
            })
            .await
            .unwrap();
            assert_eq!(
                looked_up,
                ("uwaterloo".to_owned(), found.is_some()),
                "{caption}"
            );
            assert_eq!(
                stored(map_location).await,
                (found.clone(), true),
                "{caption}"
            );
            let asked = asked.into_inner().unwrap();
            assert!(!asked.is_empty(), "{caption}");
            assert_eq!(
                asked.iter().any(|query| query.contains("Chancellors")),
                found.is_some(),
                "{caption}: {asked:?}"
            );
        }
    }
}
