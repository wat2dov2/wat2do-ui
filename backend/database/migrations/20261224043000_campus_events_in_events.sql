-- Campus calendar events live in the events table (Tony, 2026-12-23), so that pages,
-- saving, sharing, reminders and calendar files work for them once they open to
-- everyone. Until then nobody but the accounts trying them out may see one.
--
-- So the table is now public.all_events, with `preview` on the events not open yet, and
-- public.events is a view of the rest. Everything that reads or writes "events" goes
-- through the view and cannot meet a preview event; only GET /events/campus and the
-- jobs that prepare those events name all_events. Opening them is one update
-- (preview = false); the view can then go and the table take its name back.
--
-- While the view stands, add a column to all_events and then to the view (CREATE OR
-- REPLACE VIEW, last), and group a query by every events column it selects.
ALTER TABLE public.events RENAME TO all_events;

ALTER TABLE public.all_events
    ADD COLUMN preview boolean NOT NULL DEFAULT false,
    DROP CONSTRAINT events_ingestion_source_check,
    ADD CONSTRAINT events_ingestion_source_check CHECK (ingestion_source IN
        ('manual', 'submission', 'instagram_scraper', 'directory', 'seed', 'campus_calendar'));

COMMENT ON COLUMN public.all_events.preview IS
    'True for a campus event not open to everyone yet: only the accounts trying campus events out see it (GET /events/campus), and the events view leaves it out.';

CREATE VIEW public.events AS
SELECT id, title, description, location, price, food, registration, source_image_url,
       source_url, category, club, ig_handle, discord_handle, x_handle, tiktok_handle,
       fb_handle, other_handle, display_handle, added_at, created_by, dtstart_utc,
       dtend_utc, club_id, cancelled, ingestion_source, association_affiliated, school_id,
       employers_on_campus, free_food_on_campus, sports_game, campus_season_ids,
       source_video_url, cohost_club_ids, competition, featured, source_posted_at,
       last_source_posted_at, last_source_changed_at, map_location, map_coordinates,
       carousel_requested_at, title_svg, promotable, labelled_at
FROM public.all_events
WHERE NOT preview;

COMMENT ON VIEW public.events IS
    'The events open to everyone: all_events without its preview ones. Read and write events here.';

REVOKE ALL ON public.events FROM PUBLIC;
GRANT ALL ON public.events TO service_role;
-- A view keeps reading the table it was made on whatever its name, so this one is made
-- again over the events view.
CREATE OR REPLACE VIEW public.admin_list_entries WITH (security_invoker = true) AS
SELECT 'events'::text AS resource, e.id::text AS id, s.slug AS school,
       NULL::text AS status, e.category::text AS category,
       concat_ws(' ', e.title, e.club) AS search_text, d.starts_at AS sort_at
FROM public.events e
JOIN (SELECT event_id, min(dtstart_utc) AS starts_at FROM public.event_dates GROUP BY event_id) d ON d.event_id = e.id
JOIN public.schools s ON s.id = e.school_id
UNION ALL
SELECT 'reports', r.id::text, s.slug, r.status::text, NULL,
       concat_ws(' ', e.title, r.reason, r.event_id), r.reported_at
FROM public.reported_events r
LEFT JOIN public.events e ON e.id = r.event_id
LEFT JOIN public.schools s ON s.id = e.school_id
UNION ALL
SELECT 'submissions', es.id::text, s.slug, es.status::text, NULL,
       concat_ws(' ', es.event_data->>'title', c.club_name, u.email), es.submitted_at
FROM public.event_submissions es
LEFT JOIN public.schools s ON s.id = es.school_id
LEFT JOIN public.clubs c ON c.id::text = es.event_data->>'club_id'
LEFT JOIN public.users u ON u.id = es.user_id
UNION ALL
SELECT 'claims', cc.id::text, s.slug, cc.status::text, NULL,
       concat_ws(' ', c.club_name, u.full_name, u.email, cc.executive_role), cc.created_at
FROM public.club_claims cc
LEFT JOIN public.clubs c ON c.id = cc.club_id
LEFT JOIN public.schools s ON s.id = c.school_id
LEFT JOIN public.users u ON u.id = cc.user_id
UNION ALL
SELECT 'clubSubmissions', c.id::text, s.slug, c.status::text, NULL,
       concat_ws(' ', c.club_name, u.email), NULL::timestamptz
FROM public.clubs c
LEFT JOIN public.schools s ON s.id = c.school_id
LEFT JOIN public.users u ON u.id = c.created_by
WHERE c.submitted;

-- What PostgREST embeds on an event takes a row of what it reads, now the view.
DROP FUNCTION public.event_cohosts(public.all_events);
DROP FUNCTION public.club_names(public.all_events);

CREATE FUNCTION public.event_cohosts(public.events) RETURNS SETOF public.clubs
    LANGUAGE sql STABLE SET search_path TO ''
AS $function$
    SELECT club.* FROM public.clubs AS club WHERE club.id = ANY(($1).cohost_club_ids) ORDER BY club.id;
$function$;

CREATE FUNCTION public.club_names(public.events) RETURNS text
    LANGUAGE sql STABLE SET search_path TO ''
AS $function$
    SELECT concat_ws(' ', ($1).club, (SELECT string_agg(club_name, ' ') FROM public.clubs WHERE id = ANY(($1).cohost_club_ids)));
$function$;

REVOKE ALL ON FUNCTION public.event_cohosts(public.events), public.club_names(public.events) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.event_cohosts(public.events), public.club_names(public.events) TO service_role;

-- The ingestion agent reads and writes the events open to everyone, and only those.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'wat2do_ingest_agent') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON public.events TO wat2do_ingest_agent;
        GRANT EXECUTE ON FUNCTION public.event_cohosts(public.events), public.club_names(public.events)
            TO wat2do_ingest_agent;
        REVOKE ALL ON public.all_events FROM wat2do_ingest_agent;
    END IF;
END
$$;

-- The trigger functions three tables share tell them apart by name.
CREATE OR REPLACE FUNCTION public.skip_ingestion_writes_to_ticketed_events()
    RETURNS trigger
    LANGUAGE plpgsql
AS $function$
declare
  v_event_id integer;
begin
  if current_user = 'wat2do_ingest_agent' then
    if tg_table_name in ('events', 'all_events') then
      v_event_id := old.id;
    elsif tg_op = 'DELETE' then
      v_event_id := old.event_id;
    else
      v_event_id := new.event_id;
    end if;
    if public.is_ticketed_event(v_event_id) then
      -- Skipping the row leaves the club's event exactly as the club set it.
      return null;
    end if;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.capture_event_change_alert()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO 'public'
AS $function$
DECLARE
    v_event_id integer;
BEGIN
    IF TG_TABLE_NAME IN ('events', 'all_events') THEN
        IF (OLD.location, OLD.cancelled) IS NOT DISTINCT FROM (NEW.location, NEW.cancelled) THEN
            RETURN NEW;
        END IF;
        v_event_id := OLD.id;
    ELSE
        IF TG_OP = 'UPDATE'
           AND (OLD.dtstart_utc, OLD.dtend_utc, OLD.duration, OLD.tz)
               IS NOT DISTINCT FROM (NEW.dtstart_utc, NEW.dtend_utc, NEW.duration, NEW.tz)
        THEN
            RETURN NEW;
        END IF;
        v_event_id := COALESCE(NEW.event_id, OLD.event_id);
    END IF;

    -- Reading events skips dates cascading away with a deleted event.
    INSERT INTO public.event_change_alerts (event_id, snapshot)
    SELECT event.id, public.going_event_snapshot(event.id)
    FROM public.events AS event
    WHERE event.id = v_event_id
      AND EXISTS (
          SELECT 1 FROM public.user_going_events AS going WHERE going.event_id = event.id
      )
    ON CONFLICT (event_id) DO UPDATE SET changed_at = now();
    RETURN COALESCE(NEW, OLD);
END;
$function$;

CREATE OR REPLACE FUNCTION public.capture_ingestion_change()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO 'public'
AS $function$
BEGIN
    IF session_user <> 'wat2do_ingest_agent' THEN
        RETURN COALESCE(NEW, OLD);
    END IF;
    IF TG_TABLE_NAME = 'positions' THEN
        INSERT INTO public.ingestion_changes (kind, record_id, school_id)
        VALUES ('position', COALESCE(NEW.id, OLD.id), COALESCE(NEW.school_id, OLD.school_id))
        ON CONFLICT DO NOTHING;
    ELSIF TG_TABLE_NAME IN ('events', 'all_events') THEN
        INSERT INTO public.ingestion_changes (kind, record_id, school_id)
        VALUES ('event', COALESCE(NEW.id, OLD.id), COALESCE(NEW.school_id, OLD.school_id))
        ON CONFLICT DO NOTHING;
    ELSE
        INSERT INTO public.ingestion_changes (kind, record_id, school_id)
        SELECT 'event', event.id, event.school_id
        FROM public.events AS event
        WHERE event.id = COALESCE(NEW.event_id, OLD.event_id)
        ON CONFLICT DO NOTHING;
    END IF;
    RETURN COALESCE(NEW, OLD);
END;
$function$;

-- A place found on the map is found for the events not open yet too.
CREATE OR REPLACE FUNCTION public.share_map_location_coordinates()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO ''
AS $function$
BEGIN
    UPDATE public.all_events
    SET map_coordinates = NEW.coordinates
    WHERE school_id = NEW.school_id
        AND map_location = NEW.map_location
        AND map_coordinates IS DISTINCT FROM NEW.coordinates;
    RETURN NULL;
END;
$function$;

-- The department calendar events collected so far, each with its organization, its
-- poster and its dates.
INSERT INTO public.all_events
    (title, description, location, category, club, club_id, school_id, source_url,
     source_image_url, ingestion_source, added_at, preview)
SELECT e.title, e.description, e.location, e.category, c.club_name, e.club_id, e.school_id,
       e.source_url, e.image_url, 'campus_calendar', e.added_at, true
FROM public.campus_calendar_events e JOIN public.clubs c ON c.id = e.club_id
ORDER BY e.id;

INSERT INTO public.event_dates (event_id, dtstart_utc, dtend_utc, tz)
SELECT event.id, d.dtstart_utc, d.dtend_utc, s.timezone
FROM public.campus_calendar_events e
JOIN public.all_events event ON event.school_id = e.school_id AND event.source_url = e.source_url
    AND event.ingestion_source = 'campus_calendar'
JOIN public.schools s ON s.id = e.school_id
CROSS JOIN LATERAL jsonb_to_recordset(e.occurrences) AS d(dtstart_utc timestamptz, dtend_utc timestamptz);

DROP TABLE public.campus_calendar_events;

NOTIFY pgrst, 'reload schema';
