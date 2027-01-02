-- Clubs listed on the site whose account the follow queue turned down while the club was
-- quiet: its newest post was old by then, or nobody could see one (an unreadable profile,
-- one without posts, one that looked gone). The scorer looks at them again now and then
-- (services/instagram_follow/scoring.py, look_again), because a quiet club wakes up
-- (2026-11-25: a Waterloo club was turned down the day after its first post in two years).
-- `quiet_days` is how old its newest post was when it was turned down, from what the scorer
-- or the club reader saw (null when neither saw one): a small number means it was turned
-- down for something else, and the scorer leaves it out. `gone` is a profile the emulator
-- found gone or hidden: those are looked at first. An account a person turned down and a
-- club that asked to be left out are not in it.
CREATE VIEW public.instagram_quiet_clubs WITH (security_invoker = true) AS
SELECT f.id, f.school_id, s.slug, f.handle, f.updated_at AS looked_at,
       f.follow_error IS NOT NULL AS gone,
       floor(extract(epoch FROM coalesce(f.decided_at, f.scored_at, f.updated_at)
                     - greatest(f.last_posted_at, p.newest_post_at)) / 86400)::int AS quiet_days
FROM public.instagram_follow_candidates AS f
JOIN public.schools AS s ON s.id = f.school_id
JOIN public.clubs AS c
  ON c.school_id = f.school_id AND public.club_handle_key(c.ig) = public.club_handle_key(f.handle)
LEFT JOIN public.instagram_post_sweep AS p ON p.handle = f.handle
WHERE f.status = 'rejected' AND f.decided_by IS NULL AND f.removed_at IS NULL
  AND c.status = 'approved' AND c.organizer_kind <> 'campus'
  AND NOT s.hidden
  AND NOT EXISTS (SELECT 1 FROM public.instagram_excluded_clubs AS x
    WHERE x.asked_by_club AND x.ig_handle = lower(f.handle));

REVOKE ALL ON public.instagram_quiet_clubs FROM PUBLIC;
GRANT SELECT ON public.instagram_quiet_clubs TO service_role;

-- The data API learns about the new view.
NOTIFY pgrst, 'reload schema';
