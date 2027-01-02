//! The recruiting posts a carousel's last slide lists (Tony, 2026-12-24:
//! "clubs looking for people as an extra like slide"), one card per post: a
//! post's roles share its poster, so a card per role would repeat it.
//!
//! The slide comes after the outro and covers the same window, so each post is
//! shown once. A carousel nobody recruited in has no such slide, and positions
//! alone never make a carousel.

use std::collections::HashSet;

use chrono::{NaiveDate, Utc};
use indexmap::IndexMap;
use serde::Serialize;
use sqlx::PgPool;
use sqlx::types::Json;

use super::batches::{
    BatchRow, HIDDEN_CATEGORIES, KIND_EVENTS, caption_school, club_handle, excluded_club_handles,
};
use crate::api::errors::ApiError;
use crate::api::events::store::source_gone;
use crate::db::read_with_retry;

/// What students run, as opposed to unions and the campus (`clubs.organizer_kind`).
const STUDENT_CLUB: &str = "student_club";

/// One club's recruiting post, as the slide and the admin preview read it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PositionPost {
    pub club: String,
    pub ig_handle: Option<String>,
    /// The roles still open, in the order they were listed.
    pub roles: Vec<String>,
    /// The soonest last day to apply among them, when any names one.
    pub deadline: Option<NaiveDate>,
    pub source_image_url: Option<String>,
}

/// One position of the window, with what decides whether its post is listed.
#[derive(Debug, Clone, sqlx::FromRow)]
struct Role {
    title: String,
    deadline_date: Option<NaiveDate>,
    source_url: String,
    source_image_url: Option<String>,
    club_id: i32,
    club: String,
    ig_handle: Option<String>,
    organizer_kind: String,
    categories: Option<Json<Vec<String>>>,
}

/// The recruiting posts the batch's positions slide lists: those whose
/// positions were added in the batch's window, as the outro's events were. A
/// batch that has posted keeps its slide's image instead.
pub(super) async fn position_posts(
    db: &PgPool,
    row: &BatchRow,
) -> Result<Vec<PositionPost>, ApiError> {
    if !row.lists_closing_slides() || row.batch_kind != KIND_EVENTS {
        return Ok(Vec::new());
    }
    let ((_, zone, _), excluded, roles) = tokio::try_join!(
        caption_school(db, &row.school),
        excluded_club_handles(db),
        window_roles(db, row)
    )?;
    let today = Utc::now().with_timezone(&zone).date_naive();
    Ok(open_posts(roles, &excluded, today))
}

/// The school's active positions added in the batch's window whose post is still up,
/// oldest first.
async fn window_roles(db: &PgPool, row: &BatchRow) -> Result<Vec<Role>, ApiError> {
    Ok(read_with_retry(|| {
        sqlx::query_as::<_, Role>(concat!(
            "SELECT p.title, p.deadline_date, p.source_url, p.source_image_url, p.club_id, \
                 c.club_name AS club, c.ig AS ig_handle, c.organizer_kind, c.categories \
             FROM public.positions p JOIN public.clubs c ON c.id = p.club_id \
             WHERE p.school_id = $1 AND p.is_active AND p.added_at >= $2 AND p.added_at < $3 \
             AND NOT ",
            source_gone!("p"),
            " ORDER BY p.id",
        ))
        .bind(row.school_id)
        .bind(row.window_start)
        .bind(row.window_end)
        .fetch_all(db)
    })
    .await?)
}

/// The posts to list for a carousel posted on `today` in the school's zone:
/// student clubs' only, not from a club that opted out or one the outro would
/// leave out for its category, and only the roles a student who sees the post
/// has until tomorrow or later to apply for. Soonest deadline first, posts
/// without one last.
fn open_posts(roles: Vec<Role>, excluded: &HashSet<String>, today: NaiveDate) -> Vec<PositionPost> {
    let mut posts: IndexMap<(String, i32), PositionPost> = IndexMap::new();
    for role in roles {
        let hidden = role.categories.is_some_and(|Json(categories)| {
            categories
                .iter()
                .any(|category| HIDDEN_CATEGORIES.contains(&category.as_str()))
        });
        let closed = role.deadline_date.is_some_and(|deadline| deadline <= today);
        if hidden
            || closed
            || role.organizer_kind != STUDENT_CLUB
            || excluded.contains(&club_handle(role.ig_handle.as_deref()))
        {
            continue;
        }
        let post = posts
            .entry((role.source_url, role.club_id))
            .or_insert_with(|| PositionPost {
                club: role.club,
                ig_handle: role.ig_handle,
                roles: Vec::new(),
                deadline: None,
                source_image_url: role.source_image_url,
            });
        post.roles.push(role.title);
        post.deadline = [post.deadline, role.deadline_date]
            .into_iter()
            .flatten()
            .min();
    }
    let mut posts: Vec<PositionPost> = posts.into_values().collect();
    posts.sort_by_key(|post| (post.deadline.is_none(), post.deadline));
    posts
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(2027, 1, day).unwrap()
    }

    /// A student club's role read from the post `source`.
    fn role(source: &str, title: &str, deadline: Option<NaiveDate>) -> Role {
        Role {
            title: title.into(),
            deadline_date: deadline,
            source_url: format!("https://www.instagram.com/p/{source}/"),
            source_image_url: Some(format!("https://media.test/{source}.jpg")),
            club_id: 1,
            club: "Robotics".into(),
            ig_handle: Some("uwrobotics".into()),
            organizer_kind: STUDENT_CLUB.into(),
            categories: Some(Json(vec!["Academics & Science".into()])),
        }
    }

    fn titles(posts: &[PositionPost]) -> Vec<&str> {
        posts.iter().map(|post| post.roles[0].as_str()).collect()
    }

    fn listed(roles: Vec<Role>) -> Vec<PositionPost> {
        open_posts(roles, &HashSet::new(), day(4))
    }

    #[test]
    fn a_post_is_one_card_with_its_open_roles_and_soonest_deadline() {
        let posts = listed(vec![
            role("A", "VP Finance", Some(day(9))),
            role("B", "Coach", None),
            role("A", "Webmaster", None),
            role("A", "Secretary", Some(day(7))),
            // Closed: it is neither a role of the card nor its deadline.
            role("A", "Treasurer", Some(day(2))),
        ]);
        assert_eq!(
            posts[0],
            PositionPost {
                club: "Robotics".into(),
                ig_handle: Some("uwrobotics".into()),
                roles: vec!["VP Finance".into(), "Webmaster".into(), "Secretary".into()],
                deadline: Some(day(7)),
                source_image_url: Some("https://media.test/A.jpg".into()),
            }
        );
        assert_eq!(titles(&posts), ["VP Finance", "Coach"]);
        assert_eq!(
            serde_json::to_value(&posts[0]).unwrap()["deadline"],
            "2027-01-07"
        );
    }

    #[test]
    fn one_post_by_two_clubs_is_a_card_for_each() {
        let mut other = role("A", "Designer", None);
        other.club_id = 2;
        other.club = "Design Club".into();
        let posts = listed(vec![role("A", "VP Finance", None), other]);
        assert_eq!(titles(&posts), ["VP Finance", "Designer"]);
    }

    #[test]
    fn a_post_needs_until_tomorrow_and_undated_ones_come_last() {
        let posts = listed(vec![
            role("undated", "Undated", None),
            role("later", "Later", Some(day(20))),
            role("yesterday", "Yesterday", Some(day(3))),
            role("today", "Today", Some(day(4))),
            role("tomorrow", "Tomorrow", Some(day(5))),
            role("undated2", "Undated too", None),
        ]);
        assert_eq!(
            titles(&posts),
            ["Tomorrow", "Later", "Undated", "Undated too"]
        );
    }

    #[test]
    fn unions_campus_offices_opted_out_and_hidden_clubs_are_left_out() {
        let with = |title: &str, change: fn(&mut Role)| {
            let mut role = role(title, title, None);
            change(&mut role);
            role
        };
        let roles = vec![
            with("Union", |role| role.organizer_kind = "student_gov".into()),
            with("Campus", |role| role.organizer_kind = "campus".into()),
            with("Opted out", |role| {
                role.ig_handle = Some(" @V1vaClub".into())
            }),
            with("Political", |role| {
                role.categories = Some(Json(vec![
                    "Community Service".into(),
                    "Politics & Advocacy".into(),
                ]))
            }),
            with("Religious", |role| {
                role.categories = Some(Json(vec!["Religion & Spirituality".into()]))
            }),
            with("No categories", |role| role.categories = None),
            with("No handle", |role| role.ig_handle = None),
        ];
        let excluded = HashSet::from(["v1vaclub".to_owned()]);
        let posts = open_posts(roles, &excluded, day(4));
        assert_eq!(titles(&posts), ["No categories", "No handle"]);
    }

    #[test]
    fn every_post_is_kept_for_the_slide_to_count() {
        // The slide draws ten cards, or nine and how many clubs are left.
        let roles = (0..14)
            .map(|n| role(&n.to_string(), "Treasurer", Some(day(10))))
            .collect();
        assert_eq!(listed(roles).len(), 14);
    }
}
