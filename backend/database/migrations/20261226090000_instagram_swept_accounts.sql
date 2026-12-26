-- The Instagram accounts the post sweep reads, and for which school: the one place that says so.
-- A school's own wat2do account decides by whom it follows. A new school gets its website first
-- and its Instagram account weeks later, and until that account follows somebody, the school's
-- listed clubs are read instead, since the reads are logged out and need no follow (2026-12-26:
-- the clubs of 17 schools had never been read). The campus's own accounts are not among them.
CREATE VIEW public.instagram_swept_accounts WITH (security_invoker = true) AS
WITH followed AS (
  SELECT school_id, handle, followed_at
  FROM public.instagram_follow_candidates
  WHERE status = 'followed'
), swept AS (
  SELECT school_id, handle, followed_at FROM followed
  UNION ALL
  SELECT DISTINCT c.school_id, lower(trim(both '@' from c.ig)), NULL::timestamptz
  FROM public.clubs AS c
  WHERE c.status = 'approved' AND c.organizer_kind <> 'campus' AND trim(both '@ ' from c.ig) <> ''
    AND NOT EXISTS (SELECT 1 FROM followed AS f WHERE f.school_id = c.school_id)
)
SELECT s.id AS school_id, s.slug, swept.handle, swept.followed_at
FROM swept
JOIN public.schools AS s ON s.id = swept.school_id
WHERE NOT s.hidden
  -- A club that asked to be left out is never read.
  AND NOT EXISTS (SELECT 1 FROM public.instagram_excluded_clubs AS x
    WHERE x.asked_by_club AND x.ig_handle = lower(swept.handle));

REVOKE ALL ON public.instagram_swept_accounts FROM PUBLIC;
GRANT SELECT ON public.instagram_swept_accounts TO service_role;
