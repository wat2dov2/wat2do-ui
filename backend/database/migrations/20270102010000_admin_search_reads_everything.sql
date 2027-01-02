-- The admin events search read an event's title and club only, so a company its
-- description names was not found (Tony, 2027-01-01: "stripe"). Each list's search_text
-- now holds what its public search reads, and what an admin has at hand: an event's id,
-- its post's link, and the email somebody gave with a submission.
--
-- An event's first date is looked up event by event, so a search looks it up for the
-- events it found and not for all of them.
CREATE OR REPLACE VIEW public.admin_list_entries WITH (security_invoker = true) AS
SELECT 'events'::text AS resource, e.id::text AS id, s.slug AS school,
       NULL::text AS status, e.category::text AS category,
       concat_ws(' ', e.id, e.title, e.club, e.ig_handle, c.ig, e.description, e.location,
           CASE WHEN e.cohost_club_ids <> '{}' THEN
               (SELECT string_agg(concat_ws(' ', h.club_name, h.ig), ' ')
                FROM public.clubs h WHERE h.id = ANY(e.cohost_club_ids)) END,
           e.food, e.source_url) AS search_text,
       d.starts_at AS sort_at
FROM public.events e
CROSS JOIN LATERAL (
    SELECT dtstart_utc AS starts_at FROM public.event_dates
    WHERE event_id = e.id ORDER BY dtstart_utc LIMIT 1
) d
JOIN public.schools s ON s.id = e.school_id
LEFT JOIN public.clubs c ON c.id = e.club_id
UNION ALL
SELECT 'reports', r.id::text, s.slug, r.status::text, NULL,
       concat_ws(' ', r.event_id, e.title, e.club, e.description, e.source_url, r.reason),
       r.reported_at
FROM public.reported_events r
LEFT JOIN public.events e ON e.id = r.event_id
LEFT JOIN public.schools s ON s.id = e.school_id
UNION ALL
SELECT 'submissions', es.id::text, s.slug, es.status::text, NULL,
       concat_ws(' ', es.event_id, es.event_data->>'title', c.club_name, c.ig,
           es.event_data->>'description', es.event_data->>'location', es.event_data->'food',
           es.event_data->>'source_url', es.submitted_by_email, u.email),
       es.submitted_at
FROM public.event_submissions es
LEFT JOIN public.schools s ON s.id = es.school_id
LEFT JOIN public.clubs c ON c.id::text = es.event_data->>'club_id'
LEFT JOIN public.users u ON u.id = es.user_id
UNION ALL
SELECT 'claims', cc.id::text, s.slug, cc.status::text, NULL,
       concat_ws(' ', c.club_name, c.ig, u.full_name, u.email, cc.executive_role), cc.created_at
FROM public.club_claims cc
LEFT JOIN public.clubs c ON c.id = cc.club_id
LEFT JOIN public.schools s ON s.id = c.school_id
LEFT JOIN public.users u ON u.id = cc.user_id
UNION ALL
SELECT 'clubSubmissions', c.id::text, s.slug, c.status::text, NULL,
       concat_ws(' ', c.club_name, c.ig, c.club_page, c.submitted_by_email, u.email),
       NULL::timestamptz
FROM public.clubs c
LEFT JOIN public.schools s ON s.id = c.school_id
LEFT JOIN public.users u ON u.id = c.created_by
WHERE c.submitted;
