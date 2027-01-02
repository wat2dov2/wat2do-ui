-- The companies an event's post or poster names as part of it. A club often writes its
-- guests on the poster alone, where no search could read them (Tony, 2027-01-02: "barclays"
-- found four events elsewhere and not the two at Waterloo). `career_labels.companies` is
-- another thing: what a text pass reads in career events and roles, without their posters,
-- and writes again whenever the text changes.
ALTER TABLE public.all_events
    ADD COLUMN companies text[] NOT NULL DEFAULT '{}'
        CONSTRAINT events_companies_are_named CHECK (array_position(companies, NULL) IS NULL);

COMMENT ON COLUMN public.all_events.companies IS
    'The companies its post or poster names as hosting, sponsoring or coming, for the searches.';

CREATE OR REPLACE VIEW public.events AS
SELECT id, title, description, location, price, food, registration, source_image_url,
       source_url, category, club, ig_handle, discord_handle, x_handle, tiktok_handle,
       fb_handle, other_handle, display_handle, added_at, created_by, dtstart_utc,
       dtend_utc, club_id, cancelled, ingestion_source, association_affiliated, school_id,
       employers_on_campus, free_food_on_campus, sports_game, campus_season_ids,
       source_video_url, cohost_club_ids, competition, featured, source_posted_at,
       last_source_posted_at, last_source_changed_at, map_location, map_coordinates,
       carousel_requested_at, title_svg, promotable, labelled_at, companies
FROM public.all_events
WHERE NOT preview;

-- The admin lists' search reads them too.
CREATE OR REPLACE VIEW public.admin_list_entries WITH (security_invoker = true) AS
SELECT 'events'::text AS resource, e.id::text AS id, s.slug AS school,
       NULL::text AS status, e.category::text AS category,
       concat_ws(' ', e.id, e.title, e.club, e.ig_handle, c.ig, e.description, e.location,
           CASE WHEN e.cohost_club_ids <> '{}' THEN
               (SELECT string_agg(concat_ws(' ', h.club_name, h.ig), ' ')
                FROM public.clubs h WHERE h.id = ANY(e.cohost_club_ids)) END,
           e.food, array_to_string(e.companies, ' '), e.source_url) AS search_text,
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
       concat_ws(' ', r.event_id, e.title, e.club, e.description,
           array_to_string(e.companies, ' '), e.source_url, r.reason),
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
