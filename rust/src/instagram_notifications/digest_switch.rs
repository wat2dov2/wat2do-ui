//! The digest off switch: whether post and digest notifications are still processed.
//!
//! The logged-out post sweep (`crate::ingestion::post_sweep`) reads every followed club
//! itself, so once it has proved it finds what the digests bring, Tony can set
//! `controlbox/instagram_digest.json` `sweep_replaces_digests`: `process-notification`
//! then records no post or digest notification, so Brave reads no digest either. The
//! switch gives way by itself while the sweep cannot stand in, from its hourly tally
//! (`public.instagram_post_sweep_hours`): at least `fallback_refusals` logged-out refusals
//! in the last `fallback_hours`, or fewer than `fallback_min_sweep_reads` profiles read
//! in this hour and the last. A tally that cannot be read keeps digests on.

use sqlx::PgPool;

use crate::controlbox::{INSTAGRAM_DIGEST, InstagramDigest};

/// Whether this notification's posts are recorded.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DigestSwitch {
    /// Digests are read: the switch is not set.
    Read,
    /// The switch is set, but the sweep cannot stand in now: why.
    ReadAnyway(String),
    /// The switch is set and the sweep is keeping up: nothing is recorded.
    Skip,
}

/// What the sweep's tally says about the last hours.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SweepHealth {
    /// Logged-out refusals in the last `fallback_hours`.
    pub refusals: i64,
    /// Profiles read in this hour and the last.
    pub reads: i64,
}

/// The switch now, from the database.
pub async fn current(pool: &PgPool) -> DigestSwitch {
    let control = &*INSTAGRAM_DIGEST;
    if !control.sweep_replaces_digests {
        return DigestSwitch::Read;
    }
    match sweep_health(pool, control.fallback_hours).await {
        Ok(health) => decide(control, Some(health)),
        Err(_) => decide(control, None),
    }
}

/// The sweep's refusals in the last `hours` and its reads this hour and the last.
pub async fn sweep_health(pool: &PgPool, hours: i64) -> anyhow::Result<SweepHealth> {
    let (refusals, reads): (i64, i64) = sqlx::query_as(
        "SELECT \
           coalesce(sum(refusals) FILTER (WHERE hour > now() - make_interval(hours => $1::int)), 0)::bigint, \
           coalesce(sum(reads) FILTER (WHERE hour >= date_trunc('hour', now()) - interval '1 hour'), 0)::bigint \
         FROM public.instagram_post_sweep_hours \
         WHERE hour > now() - make_interval(hours => greatest($1::int, 2) + 1)",
    )
    .bind(i32::try_from(hours).unwrap_or(i32::MAX))
    .fetch_one(pool)
    .await?;
    Ok(SweepHealth { refusals, reads })
}

/// The switch for `control` given the sweep's health (None: it could not be read).
pub fn decide(control: &InstagramDigest, health: Option<SweepHealth>) -> DigestSwitch {
    if !control.sweep_replaces_digests {
        return DigestSwitch::Read;
    }
    let Some(health) = health else {
        return DigestSwitch::ReadAnyway("the post sweep's tally could not be read".into());
    };
    if health.refusals >= control.fallback_refusals {
        return DigestSwitch::ReadAnyway(format!(
            "the post sweep had {} logged-out refusals in {} h",
            health.refusals, control.fallback_hours
        ));
    }
    if health.reads < control.fallback_min_sweep_reads {
        return DigestSwitch::ReadAnyway(format!(
            "the post sweep read only {} profiles this hour and the last",
            health.reads
        ));
    }
    DigestSwitch::Skip
}

#[cfg(test)]
mod tests {
    use super::*;

    fn switched_on() -> InstagramDigest {
        let mut control: InstagramDigest = serde_json::from_str(include_str!(
            "../../../backend/controlbox/instagram_digest.json"
        ))
        .unwrap();
        control.sweep_replaces_digests = true;
        control
    }

    #[test]
    fn digests_are_read_until_the_switch_is_set() {
        let mut control = switched_on();
        control.sweep_replaces_digests = false;
        let healthy = SweepHealth {
            refusals: 0,
            reads: 10_000,
        };
        assert_eq!(decide(&control, Some(healthy)), DigestSwitch::Read);
    }

    #[test]
    fn a_set_switch_skips_digests_only_while_the_sweep_keeps_up() {
        let control = switched_on();
        let healthy = SweepHealth {
            refusals: control.fallback_refusals - 1,
            reads: control.fallback_min_sweep_reads,
        };
        assert_eq!(decide(&control, Some(healthy)), DigestSwitch::Skip);
        let refused = SweepHealth {
            refusals: control.fallback_refusals,
            ..healthy
        };
        assert!(matches!(
            decide(&control, Some(refused)),
            DigestSwitch::ReadAnyway(why) if why.contains("refusals")
        ));
        let stalled = SweepHealth {
            reads: control.fallback_min_sweep_reads - 1,
            ..healthy
        };
        assert!(matches!(
            decide(&control, Some(stalled)),
            DigestSwitch::ReadAnyway(why) if why.contains("read only")
        ));
        assert!(matches!(
            decide(&control, None),
            DigestSwitch::ReadAnyway(_)
        ));
    }
}
