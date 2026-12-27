//! The photos varsity games show (Tony, 2026-12-25).
//!
//! An athletics schedule and its game pages carry no picture but the site's
//! logo, so `controlbox/team_photos.json` holds a few photos of each team: looked
//! at one by one, cut to a card's shape and kept in our own storage. A game
//! without a picture gets one of its own team's; nothing is downloaded or cut here.

use std::cmp::Reverse;
use std::collections::HashMap;

use anyhow::Result;
use sqlx::PgPool;

use super::campus::{CampusEvent, give_picture};
use super::varsity::words;
use crate::controlbox::{Players, TeamPhotos};
use crate::schools::School;

/// Whether `title` ("Women's Hockey vs York Lions", "Wrestling: Cornell Open")
/// names this team: the same sport and the same players. A title that does not say
/// whose team plays is only matched by a team listed as [`Players::Any`], and the
/// other way round, so a men's game never shows the women's team.
fn plays(team: &TeamPhotos, title: &str) -> bool {
    let sport = title.split(" vs ").next().unwrap_or(title);
    let sport = sport.split(": ").next().unwrap_or(sport);
    let mut wanted = words(&team.sport);
    match team.players {
        Players::Men => wanted.insert("men".to_owned()),
        Players::Women => wanted.insert("women".to_owned()),
        Players::Any => false,
    };
    words(sport) == wanted
}

/// A photo for each game that shows none, by its place in `shown`: what a team's
/// games show now, in order of time. Each gets the photo whose nearest game is
/// furthest away, so neighbouring games differ as long as the team has two.
fn spread<'a>(photos: &'a [String], shown: &[Option<&'a str>]) -> Vec<(usize, &'a str)> {
    let without: Vec<usize> = (0..shown.len())
        .filter(|place| shown[*place].is_none())
        .collect();
    let mut shown = shown.to_vec();
    let mut given = Vec::new();
    for place in without {
        let nearest = |photo: &str| {
            shown
                .iter()
                .enumerate()
                .filter(|(_, other)| **other == Some(photo))
                .map(|(other, _)| other.abs_diff(place))
                .min()
                .unwrap_or(usize::MAX)
        };
        let photo = photos
            .iter()
            .enumerate()
            .max_by_key(|(order, photo)| (nearest(photo), Reverse(*order)))
            .map(|(_, photo)| photo.as_str());
        if let Some(photo) = photo {
            shown[place] = Some(photo);
            given.push((place, photo));
        }
    }
    given
}

/// Give each of a schedule's `games` that is listed without a picture one of its
/// team's photos, and count those that got one. A game of a team that is not in
/// `teams` keeps showing its host's picture.
pub async fn give(
    pool: &PgPool,
    school: &School,
    games: &[CampusEvent],
    teams: &[TeamPhotos],
) -> Result<u64> {
    let titles: HashMap<&str, &str> = games
        .iter()
        .map(|game| (game.url.as_str(), game.title.as_str()))
        .collect();
    let pages: Vec<&str> = titles.keys().copied().collect();
    // A schedule's dates carry their game's page; an event may hold several.
    let events: Vec<(i32, String, Option<String>)> = sqlx::query_as(
        "SELECT e.id, min(d.source_url)::text, e.source_image_url::text \
         FROM public.all_events e JOIN public.event_dates d ON d.event_id = e.id \
         WHERE e.school_id = $1 AND d.source_url = ANY($2) \
         GROUP BY e.id, e.source_image_url ORDER BY min(d.dtstart_utc), e.id",
    )
    .bind(school.id)
    .bind(&pages)
    .fetch_all(pool)
    .await?;
    let mut given = 0;
    for team in teams.iter().filter(|team| team.school == school.slug) {
        let own: Vec<_> = events
            .iter()
            .filter(|(_, page, _)| {
                titles
                    .get(page.as_str())
                    .is_some_and(|title| plays(team, title))
            })
            .collect();
        let shown: Vec<_> = own
            .iter()
            .map(|(_, _, picture)| picture.as_deref())
            .collect();
        for (place, photo) in spread(&team.photos, &shown) {
            given += u64::from(give_picture(pool, own[place].0, photo).await?);
        }
    }
    Ok(given)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::controlbox::TEAM_PHOTOS;

    fn team(sport: &str, players: Players) -> TeamPhotos {
        TeamPhotos {
            school: "guelph".to_owned(),
            sport: sport.to_owned(),
            players,
            photos: Vec::new(),
        }
    }

    #[test]
    fn a_game_is_its_own_teams_only() {
        let women = team("Hockey", Players::Women);
        assert!(plays(&women, "Women's Hockey vs York Lions"));
        assert!(plays(&women, "Women\u{2019}s Ice Hockey vs York Lions"));
        assert!(plays(&women, "Pandas Hockey vs York Lions"));
        assert!(!plays(&women, "Men's Hockey vs York Lions"));
        assert!(!plays(&women, "Hockey vs York Lions"));
        assert!(!plays(&women, "Women's Field Hockey vs York Lions"));
        assert!(!plays(&women, "Women's Basketball vs Hockey Valley"));

        let shared = team("Swimming & Diving", Players::Any);
        assert!(plays(&shared, "Swimming and Diving: Winter Invite"));
        assert!(!plays(&shared, "Women's Swimming & Diving vs York"));
        assert!(!plays(&shared, "Swimming vs York"));

        let track = team("Track & Field", Players::Men);
        assert!(plays(&track, "Men's Track and Field: Relays"));
    }

    #[test]
    fn the_library_knows_teams_by_their_schedules_names() {
        for (school, title) in [
            ("cornell", "Wrestling vs Lehigh University"),
            ("mit", "Women's Swimming and Diving vs Springfield"),
            ("ualberta", "Pandas Volleyball vs University of Toronto"),
            ("ucalgary", "Track & Field: Dinos Classic"),
            ("wlu", "Men's Ice Hockey vs York Lions"),
        ] {
            let teams = TEAM_PHOTOS
                .teams
                .iter()
                .filter(|team| team.school == school && plays(team, title));
            assert_eq!(teams.count(), 1, "{school}: {title}");
        }
    }

    #[test]
    fn neighbouring_games_show_different_photos() {
        let photos = ["a", "b", "c"].map(str::to_owned);
        let shows = |shown: &[Option<&'static str>]| -> Vec<String> {
            let given = spread(&photos, shown);
            let mut all: Vec<String> = shown
                .iter()
                .map(|photo| photo.unwrap_or("-").to_owned())
                .collect();
            for (place, photo) in given {
                all[place] = photo.to_owned();
            }
            all
        };
        assert_eq!(shows(&[None; 7]), ["a", "b", "c", "a", "b", "c", "a"]);
        // A game added between others, or after them, takes the photo seen longest ago.
        assert_eq!(shows(&[Some("a"), None, Some("b")]), ["a", "c", "b"]);
        assert_eq!(
            shows(&[Some("c"), Some("a"), None, None]),
            ["c", "a", "b", "c"]
        );
        // A picture of a game's own is left alone.
        assert_eq!(shows(&[Some("own"), None]), ["own", "a"]);
    }

    #[test]
    fn one_photo_serves_every_game_and_none_serves_no_game() {
        let one = ["a".to_owned()];
        assert_eq!(spread(&one, &[None, None]), [(0, "a"), (1, "a")]);
        assert!(spread(&[], &[None, None]).is_empty());
    }
}
