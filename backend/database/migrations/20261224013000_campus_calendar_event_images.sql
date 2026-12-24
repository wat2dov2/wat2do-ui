-- Pictures for department calendar events (Tony, 2026-12-23: events that are not a
-- club's need images like the clubs' posters). A picture on the event's own page is
-- copied into our event-images storage as a club's poster is, never hotlinked; an
-- event without one keeps image_url NULL and the site draws it a cover.
ALTER TABLE public.campus_calendar_events
    ADD COLUMN IF NOT EXISTS image_url text
        CONSTRAINT campus_calendar_events_image_url_check CHECK (image_url LIKE 'https://%'),
    ADD COLUMN IF NOT EXISTS image_source_url text;

COMMENT ON COLUMN public.campus_calendar_events.image_url IS
    'Its poster in our own event-images storage; NULL when its page has no picture of the event.';
COMMENT ON COLUMN public.campus_calendar_events.image_source_url IS
    'The picture image_url was copied from, so a reader can tell when the page has a new one. Never sent to the site.';

-- Student unions are the university-wide ones (Tony, 2026-12-23: student unions are not clubs).
COMMENT ON COLUMN public.clubs.organizer_kind IS
    'Who runs the club''s page: student_club (societies and councils of a faculty, course or residence included), student_gov (the student union or government of the whole university, its graduate students or one of its colleges or campuses) or campus (a university office or varsity athletics).';
