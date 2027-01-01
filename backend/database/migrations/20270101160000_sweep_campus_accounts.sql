-- The campus's own accounts are read too, at every school and followed or not (Tony, 2027-01-01:
-- the faculties, career, health and business offices belong on the site as organizations). Reads
-- are logged out, so they take no place in the school account's follows. Students' clubs stay as
-- they were: by whom the school's account follows, or all listed clubs while it follows nobody.
CREATE OR REPLACE VIEW public.instagram_swept_accounts WITH (security_invoker = true) AS
WITH followed AS (
  SELECT school_id, handle, followed_at
  FROM public.instagram_follow_candidates
  WHERE status = 'followed'
), swept AS (
  SELECT school_id, handle, followed_at FROM followed
  UNION ALL
  SELECT c.school_id, public.club_handle_key(c.ig), NULL::timestamptz
  FROM public.clubs AS c
  WHERE c.status = 'approved' AND public.club_handle_key(c.ig) <> ''
    AND NOT EXISTS (
      SELECT 1 FROM followed AS f
      WHERE f.school_id = c.school_id
        AND (c.organizer_kind <> 'campus' OR f.handle = public.club_handle_key(c.ig))
    )
)
SELECT s.id AS school_id, s.slug, swept.handle, swept.followed_at
FROM swept
JOIN public.schools AS s ON s.id = swept.school_id
WHERE NOT s.hidden
  -- A club that asked to be left out is never read.
  AND NOT EXISTS (SELECT 1 FROM public.instagram_excluded_clubs AS x
    WHERE x.asked_by_club AND x.ig_handle = lower(swept.handle));
