//! Where a carousel's slides were read from (Tony, 2026-11-28).
//!
//! One Instagram post gives a carousel one slide: two slides from the same
//! post (a double-header basketball reel read as two games) show the same
//! picture twice. A post that lists different events, each on its own poster,
//! may give up to `maximum_slides_per_post_separate_posters` (a club's week of
//! events filled Berkeley's 2026-11-18 carousel 7 of 8). Curation refuses an
//! answer over the caps and the draft audit takes the later slides off.
//!
//! An event read from a video (`store::video_sourced!`) is never a slide:
//! its poster can only be a frame of the video.

use std::collections::{BTreeMap, HashSet};

use anyhow::Result;
use sqlx::PgPool;

use crate::api::events::store;
use crate::controlbox::INSTAGRAM_PUBLISHING;

/// Where one slide's event was read from: its post and its poster.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SlideSource<'a> {
    pub post: Option<&'a str>,
    pub poster: Option<&'a str>,
}

/// Of `slides`, in slide order, the indexes over the caps: a slide is over
/// once the slides kept before it already hold `maximum_slides_per_post` from
/// its post with its poster, or `maximum_slides_per_post_separate_posters`
/// from its post in all. A slide with no known post is never over.
pub fn over_cap(slides: &[SlideSource<'_>]) -> Vec<usize> {
    let control = &*INSTAGRAM_PUBLISHING;
    let mut per_poster: BTreeMap<(&str, Option<&str>), usize> = BTreeMap::new();
    let mut per_post: BTreeMap<&str, usize> = BTreeMap::new();
    let mut over = Vec::new();
    for (index, slide) in slides.iter().enumerate() {
        let Some(post) = slide.post else { continue };
        let same_poster = per_poster.entry((post, slide.poster)).or_default();
        let same_post = per_post.entry(post).or_default();
        if *same_poster >= control.maximum_slides_per_post
            || *same_post >= control.maximum_slides_per_post_separate_posters
        {
            over.push(index);
        } else {
            *same_poster += 1;
            *same_post += 1;
        }
    }
    over
}

/// Of `ids`, the events read from a video.
pub async fn video_sourced_ids(db: &PgPool, ids: &[i64]) -> Result<HashSet<i64>> {
    let ids: Vec<i32> = ids.iter().map(|id| *id as i32).collect();
    let rows: Vec<i64> = sqlx::query_scalar(&format!(
        "SELECT e.id::int8 FROM public.events e WHERE e.id = ANY($1) AND {video}",
        video = store::video_sourced!("e"),
    ))
    .bind(&ids)
    .fetch_all(db)
    .await?;
    Ok(rows.into_iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slide<'a>(post: Option<&'a str>, poster: Option<&'a str>) -> SlideSource<'a> {
        SlideSource { post, poster }
    }

    #[test]
    fn one_slide_per_post_and_poster() {
        assert_eq!(INSTAGRAM_PUBLISHING.maximum_slides_per_post, 1);
        // The basketball reel read as two games: the second slide is over.
        let reel = [
            slide(Some("p/REEL"), Some("frame.jpg")),
            slide(Some("p/OTHER"), Some("bash.jpg")),
            slide(Some("p/REEL"), Some("frame.jpg")),
        ];
        assert_eq!(over_cap(&reel), [2]);
        // No poster is still one poster.
        assert_eq!(
            over_cap(&[slide(Some("p/A"), None), slide(Some("p/A"), None)]),
            [1]
        );
        // Unknown posts are never over.
        assert!(over_cap(&[slide(None, None), slide(None, None)]).is_empty());
    }

    #[test]
    fn a_post_of_separate_posters_gives_a_few_slides() {
        let limit = INSTAGRAM_PUBLISHING.maximum_slides_per_post_separate_posters;
        let posters: Vec<String> = (0..=limit).map(|n| format!("{n}.jpg")).collect();
        let week: Vec<SlideSource<'_>> = posters
            .iter()
            .map(|poster| slide(Some("p/WEEK"), Some(poster)))
            .collect();
        assert_eq!(over_cap(&week), [limit]);
    }
}
