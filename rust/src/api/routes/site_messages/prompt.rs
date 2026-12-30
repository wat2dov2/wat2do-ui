//! The AI's system prompt: `site_messages/prompt.md` in the local prompts folder
//! ([`crate::prompts`]), filled with what the database says of the page's school.

use anyhow::{Result, ensure};
use sqlx::PgPool;

use crate::prompts;
use crate::schools::School;

const PROMPT: &str = "site_messages/prompt.md";
/// Where the events are for a message sent from wat2do.io itself.
const NO_SCHOOL: &str = "universities in Canada and the United States";
const NO_SCHOOL_PAGE: &str = "\
The visitor is on wat2do.io itself, where no school is picked yet, so you cannot search here: \
always leave \"searches\" empty. For anything about events, clubs or roles, say that they can pick \
their school in the school menu at the top left first and then ask again there. You can answer \
questions about Wat2Do itself here.";

/// What the AI is told before it reads the conversation.
pub async fn system(db: &PgPool, school: Option<&School>, can_write_back: bool) -> Result<String> {
    let schools: i64 = sqlx::query_scalar("SELECT count(*) FROM public.schools WHERE NOT hidden")
        .fetch_one(db)
        .await?;
    let page = match school {
        Some(school) => school_page(db, school).await?,
        None => NO_SCHOOL_PAGE.to_owned(),
    };
    fill(
        &prompts::read(PROMPT)?,
        &[
            ("school", school.map_or(NO_SCHOOL, |school| &school.name)),
            ("page", &page),
            ("schools", &schools.to_string()),
            ("write_back", if can_write_back { "yes" } else { "no" }),
        ],
    )
}

/// What Wat2Do lists and reads for `school`.
async fn school_page(db: &PgPool, school: &School) -> Result<String> {
    let (clubs, read): (i64, i64) = sqlx::query_as(
        "SELECT count(*), count(*) FILTER (WHERE EXISTS ( \
             SELECT 1 FROM public.instagram_swept_accounts account \
             WHERE account.school_id = c.school_id AND account.handle = public.club_handle_key(c.ig))) \
         FROM public.clubs c \
         WHERE c.school_id = $1 AND c.status = 'approved' AND c.organizer_kind <> 'campus'",
    )
    .bind(school.id)
    .fetch_one(db)
    .await?;
    let calendars: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM public.directory_sources WHERE school_id = $1 ORDER BY name",
    )
    .bind(school.id)
    .fetch_all(db)
    .await?;
    let calendars = if calendars.is_empty() {
        "none yet".to_owned()
    } else {
        calendars.join(", ")
    };
    // A school's Instagram account opens some weeks after its pages.
    let account = if school.recipient_id.is_some() {
        format!("@wat2do.{}", school.slug)
    } else {
        "none yet".to_owned()
    };
    Ok(format!(
        "The visitor is on the pages of {name}.\n\
         - Clubs and student unions of {name} listed here: {clubs}. Wat2Do reads the public Instagram posts of {read} of them every day.\n\
         - Calendars of {name} that Wat2Do reads too: {calendars}.\n\
         - Wat2Do's Instagram account for {name}: {account}.",
        name = school.name,
    ))
}

/// `template` with each placeholder filled: one that is missing or unknown is a
/// mistake in the prompt, never something to answer with.
fn fill(template: &str, values: &[(&str, &str)]) -> Result<String> {
    for (key, _) in values {
        ensure!(
            template.contains(&format!("{{{{{key}}}}}")),
            "the prompt lacks {{{{{key}}}}}"
        );
    }
    let prompt = prompts::fill(template, values);
    ensure!(
        !prompt.contains("{{"),
        "the prompt has a placeholder nothing fills"
    );
    Ok(prompt)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_or_unknown_placeholder_fails() {
        let values = [("school", "Test University"), ("page", "Its pages.")];
        assert_eq!(
            fill("{{school}}: {{page}} {{school}}", &values).unwrap(),
            "Test University: Its pages. Test University"
        );
        let missing = fill("{{school}}", &values).unwrap_err();
        assert_eq!(missing.to_string(), "the prompt lacks {{page}}");
        let unknown = fill("{{school}} {{page}} {{today}}", &values).unwrap_err();
        assert_eq!(
            unknown.to_string(),
            "the prompt has a placeholder nothing fills"
        );
    }
}

/// Against a real Postgres loaded with our schema (`test_database`).
#[cfg(test)]
mod database_tests {
    use super::*;
    use crate::api::routes::site_messages::search::database_tests::TestSchool;
    use crate::api::test_database::database;

    #[tokio::test]
    async fn the_prompt_says_what_is_listed_and_read_for_the_school() {
        let Some(db) = database() else { return };
        let TestSchool { mut school, .. } = TestSchool::new(&db, "Quidditch").await;
        sqlx::query(
            "INSERT INTO public.clubs (club_name, ig, school_id, organizer_kind) \
             VALUES ('Union', NULL, $1, 'student_gov'), ('Office', 'office', $1, 'campus')",
        )
        .bind(school.id)
        .execute(&db)
        .await
        .unwrap();
        let prompt = system(&db, Some(&school), false).await.unwrap();
        for line in [
            format!("lists events at {} and at ", school.name),
            "listed here: 2. Wat2Do reads the public Instagram posts of 1 of them".to_owned(),
            format!(
                "Calendars of {} that Wat2Do reads too: none yet.",
                school.name
            ),
            format!("Instagram account for {}: none yet.", school.name),
            "write back to this visitor: no.".to_owned(),
        ] {
            assert!(prompt.contains(&line), "{line} is not in {prompt}");
        }

        sqlx::query(
            "INSERT INTO public.directory_sources (school_id, name, url, default_club) \
             VALUES ($1, 'Test union events', 'https://example.com/' || $1, 'Union'), \
                    ($1, 'Test games', 'https://example.com/games' || $1, 'Union')",
        )
        .bind(school.id)
        .execute(&db)
        .await
        .unwrap();
        school.recipient_id = Some("123".into());
        let prompt = system(&db, Some(&school), true).await.unwrap();
        assert!(prompt.contains("reads too: Test games, Test union events."));
        assert!(prompt.contains(&format!(": @wat2do.{}.", school.slug)));
        assert!(prompt.contains("write back to this visitor: yes."));

        let prompt = system(&db, None, false).await.unwrap();
        assert!(prompt.contains(NO_SCHOOL) && prompt.contains(NO_SCHOOL_PAGE));
    }
}
