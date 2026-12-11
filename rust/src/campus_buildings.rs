//! Each school's campus buildings, from the site's shared building tables
//! (`frontend/src/shared/campus/buildings/<school>.json`, exported with the
//! school's 3D campus world): one list for the campus map, the location filter,
//! the event labeler and the map location worker.
//!
//! The labeler shows Sonnet the buildings of each school in its batch and writes
//! the one it picks (`building:<id>`) as the event's map location, the
//! building's official name and its school ([`map_location`]); the map location
//! worker places a map location that names a building at that building's
//! coordinates (`map_locations::locate`).

use std::collections::HashMap;
use std::sync::LazyLock;

use serde::Deserialize;

use crate::map_locations::Coordinates;

/// How Sonnet answers that an event is in a listed building: `building:<id>`.
pub const PICK_PREFIX: &str = "building:";

/// One university building events can be at.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Building {
    /// A stable key: the official building code where the school has codes.
    pub id: String,
    /// The official name, as the school's building list gives it.
    pub name: String,
    pub code: Option<String>,
    /// Every text that names it in event locations: the code first, then names and nicknames.
    pub aliases: Vec<String>,
    /// The centroid of its OpenStreetMap footprint.
    pub lat: f64,
    pub lng: f64,
}

impl Building {
    pub fn coordinates(&self) -> Coordinates {
        (self.lng, self.lat)
    }
}

/// One table per school, in `buildingTables.server.ts`' order; a school added
/// there is added here too (a test checks the folder against this list).
macro_rules! tables {
    ($($school:literal),* $(,)?) => {
        [$((
            $school,
            include_str!(concat!("../../frontend/src/shared/campus/buildings/", $school, ".json")),
        )),*]
    };
}

const TABLES: [(&str, &str); 34] = tables!(
    "berkeley",
    "brocku",
    "carleton",
    "columbia",
    "concordia",
    "dalhousie",
    "guelph",
    "mcgill",
    "mcmaster",
    "mit",
    "mun",
    "nyu",
    "ocadu",
    "ontariotech",
    "ottawa",
    "queensu",
    "tmu",
    "ualberta",
    "ubc",
    "ucalgary",
    "ulaval",
    "umanitoba",
    "umich",
    "upenn",
    "uqam",
    "usask",
    "utm",
    "utsc",
    "utsg",
    "uwaterloo",
    "uwindsor",
    "uwo",
    "wlu",
    "yorku",
);

static BUILDINGS: LazyLock<HashMap<&'static str, Vec<Building>>> = LazyLock::new(|| {
    TABLES
        .iter()
        .map(|(school, table)| {
            let buildings = serde_json::from_str(table)
                .unwrap_or_else(|error| panic!("{school}'s building table: {error}"));
            (*school, buildings)
        })
        .collect()
});

/// `school`'s buildings; none for a school without a table.
pub fn buildings(school: &str) -> &'static [Building] {
    BUILDINGS.get(school).map_or(&[], Vec::as_slice)
}

/// The building of `school` Sonnet picked as `building:<id>`.
pub fn picked(school: &str, answer: &str) -> Option<&'static Building> {
    let id = answer.strip_prefix(PICK_PREFIX)?.trim();
    buildings(school).iter().find(|building| building.id == id)
}

/// The map location of an event in `building`: its official name, then its school.
pub fn map_location(building: &Building, school_name: &str) -> String {
    format!("{}, {school_name}", building.name)
}

/// `school`'s buildings as the labeler lists them, one per line: the id Sonnet
/// answers with, the official name, then the aliases the name does not already
/// spell (nicknames, old codes). `None` for a school without a table.
pub fn prompt(school: &str) -> Option<String> {
    let buildings = buildings(school);
    if buildings.is_empty() {
        return None;
    }
    let lines: Vec<String> = buildings
        .iter()
        .map(|building| {
            let name = building.name.to_lowercase();
            let also: Vec<&str> = building
                .aliases
                .iter()
                .filter(|alias| **alias != building.id && !name.contains(&alias.to_lowercase()))
                .map(String::as_str)
                .collect();
            if also.is_empty() {
                format!("{}: {}", building.id, building.name)
            } else {
                format!(
                    "{}: {} (also {})",
                    building.id,
                    building.name,
                    also.join(", ")
                )
            }
        })
        .collect();
    Some(format!(
        "BUILDINGS AT {school} (place an event in one as building:<id>):\n{}",
        lines.join("\n")
    ))
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::*;
    use crate::controlbox::EVENT_DISCOVERY;

    #[test]
    fn every_shared_table_is_listed_and_valid() {
        let folder = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../frontend/src/shared/campus/buildings"
        );
        let mut files: Vec<String> = std::fs::read_dir(folder)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .filter_map(|name| name.strip_suffix(".json").map(str::to_owned))
            .collect();
        files.sort();
        let listed: Vec<&str> = TABLES.iter().map(|(school, _)| *school).collect();
        assert_eq!(files, listed);
        let radius = EVENT_DISCOVERY.map_geocoding.search_radius_degrees;
        for school in listed {
            let table = buildings(school);
            assert!(!table.is_empty(), "{school}");
            let ids: HashSet<&str> = table.iter().map(|building| building.id.as_str()).collect();
            assert_eq!(ids.len(), table.len(), "{school} repeats an id");
            let center = EVENT_DISCOVERY.views.map_campus_centers[school];
            for building in table {
                let (longitude, latitude) = building.coordinates();
                assert!(
                    (longitude - center.0).abs() <= radius && (latitude - center.1).abs() <= radius,
                    "{school} {} is far from its campus",
                    building.id
                );
            }
        }
    }

    #[test]
    fn a_pick_names_a_listed_building() {
        let davis = picked("uwaterloo", "building:DC").unwrap();
        assert_eq!(davis.name, "William G. Davis Computer Research Centre");
        assert_eq!(
            map_location(davis, "University of Waterloo"),
            "William G. Davis Computer Research Centre, University of Waterloo"
        );
        assert!(picked("uwaterloo", "building:NOPE").is_none());
        assert!(picked("uwaterloo", "DC").is_none());
        assert!(picked("testu", "building:DC").is_none());
    }

    #[test]
    fn the_prompt_lists_ids_names_and_the_aliases_names_miss() {
        let prompt = prompt("uwaterloo").unwrap();
        assert!(
            prompt
                .starts_with("BUILDINGS AT uwaterloo (place an event in one as building:<id>):\n")
        );
        assert!(prompt.contains(
            "\nDC: William G. Davis Computer Research Centre (also Davis Centre, Davis Center)\n"
        ));
        assert!(prompt.contains("\nE7: Engineering 7 (also PSE, Pearl Sullivan)\n"));
        assert!(prompt.contains("\nE5: Engineering 5\n"));
        assert!(super::prompt("testu").is_none());
    }
}
