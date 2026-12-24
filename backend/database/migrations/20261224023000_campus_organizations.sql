-- The organization alone decides what an event is, whatever brought it in (Tony,
-- 2026-12-23): a department calendar's event belongs to a club row, and is the
-- campus's when that row's organizer_kind says so. An office with no row yet gets
-- one with status 'preview', which only the accounts trying campus events out are
-- told of (GET /clubs/campus), until campus events open to everyone.
ALTER TABLE public.clubs
    DROP CONSTRAINT IF EXISTS chk_clubs_status,
    ADD CONSTRAINT chk_clubs_status
        CHECK (status IN ('pending', 'approved', 'rejected', 'preview'));

COMMENT ON COLUMN public.clubs.status IS
    'A review''s pending, approved or rejected; or preview: a campus office known only to the accounts trying campus events out, with no public page, never listed, matched to an event or named to anyone else.';

ALTER TABLE public.campus_calendar_events
    ADD COLUMN IF NOT EXISTS club_id integer REFERENCES public.clubs (id);

CREATE INDEX IF NOT EXISTS ix_campus_calendar_events_club_id
    ON public.campus_calendar_events (club_id);

COMMENT ON COLUMN public.campus_calendar_events.club_id IS
    'The organization that runs it, which says whether it is a club''s event or the campus''s; not shown while NULL.';
COMMENT ON COLUMN public.campus_calendar_events.host IS
    'The office as its calendar names it, to find its organization (club_id) by; the site shows the organization''s name.';

-- The ingestion agent looks hosts up here for public events, so it never finds a preview office.
ALTER POLICY ingest_agent_read ON public.clubs USING (status <> 'preview');
