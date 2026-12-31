//! The links the career tier is advertised with (`?from=CODE` on its page): how
//! often each is followed, and who joined by it. Only a code in `premium_links`
//! counts, and nothing about who followed it is kept.

use sqlx::PgPool;

use crate::api::errors::ApiError;

/// The code itself, if it is one of ours.
pub async fn known<'a>(db: &PgPool, code: &'a str) -> Result<Option<&'a str>, ApiError> {
    if !may_be_a_code(code) {
        return Ok(None);
    }
    let known: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM public.premium_links WHERE code = $1)")
            .bind(code)
            .fetch_one(db)
            .await?;
    Ok(known.then_some(code))
}

/// Count one visit by a link on this UTC day, or nothing if the code is not ours.
pub async fn count_visit(db: &PgPool, code: &str) -> Result<(), ApiError> {
    if !may_be_a_code(code) {
        return Ok(());
    }
    sqlx::query(
        "INSERT INTO public.premium_link_days AS counted (code, day, visits) \
         SELECT code, (now() AT TIME ZONE 'utc')::date, 1 FROM public.premium_links \
         WHERE code = $1 \
         ON CONFLICT (code, day) DO UPDATE SET visits = counted.visits + 1",
    )
    .bind(code)
    .execute(db)
    .await?;
    Ok(())
}

/// The shape every code in the table has, so nothing else is asked for there.
fn may_be_a_code(text: &str) -> bool {
    (2..=32).contains(&text.len())
        && text
            .bytes()
            .all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'-'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_text_shaped_like_a_code_is_looked_up() {
        for code in ["ab", "lsat-discord", "2027", &"z".repeat(32)] {
            assert!(may_be_a_code(code), "{code}");
        }
        for other in [
            "",
            "a",
            "Lsat",
            "a_b",
            "a b",
            "\0\0",
            "caf\u{e9}",
            &"z".repeat(33),
        ] {
            assert!(!may_be_a_code(other), "{other:?}");
        }
    }
}
