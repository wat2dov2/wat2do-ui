-- Events from a school's own department calendars, while campus events are tried out
-- (Tony, 2026-12-23): only the accounts CAMPUS_EVENTS_USER_IDS lists may see them.
-- They are kept apart from public.events on purpose. The feed, search, event pages,
-- sitemap, map, labels, emails, notifications and Instagram all read public.events, so
-- none of them can show one of these; GET /events/campus alone reads this table.
CREATE TABLE IF NOT EXISTS public.campus_calendar_events (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    school_id integer NOT NULL REFERENCES public.schools (id) ON DELETE CASCADE,
    source_url text NOT NULL,
    title text NOT NULL CHECK (title <> ''),
    host text NOT NULL CHECK (host <> ''),
    description text,
    location text NOT NULL,
    category text NOT NULL,
    occurrences jsonb NOT NULL
        CHECK (jsonb_typeof(occurrences) = 'array' AND jsonb_array_length(occurrences) > 0),
    added_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (school_id, source_url)
);

ALTER TABLE public.campus_calendar_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.campus_calendar_events FROM PUBLIC;
GRANT ALL ON public.campus_calendar_events TO service_role;

COMMENT ON TABLE public.campus_calendar_events IS
    'Department calendar events only the accounts trying campus events out see (GET /events/campus); never in public.events.';
COMMENT ON COLUMN public.campus_calendar_events.source_url IS
    'The event''s page on the department''s site. It tells one event from another and is never sent to the site.';
COMMENT ON COLUMN public.campus_calendar_events.host IS
    'The office that runs it, as its own site names it.';
COMMENT ON COLUMN public.campus_calendar_events.occurrences IS
    'Its dates, soonest first: [{"dtstart_utc": "2027-01-11T20:30:00Z", "dtend_utc": "2027-01-11T21:30:00Z" | null}].';
