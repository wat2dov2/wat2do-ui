-- A calendar may give each night of a show a page of its own. The nights are
-- dates of one event, so a date says which page it was read from, and a page
-- that changes later moves its own dates only.
ALTER TABLE public.event_dates ADD COLUMN source_url text;

COMMENT ON COLUMN public.event_dates.source_url IS
    'Campus events (all_events.ingestion_source campus_calendar): the calendar''s page that gives this date.';

UPDATE public.event_dates AS date
SET source_url = event.source_url
FROM public.all_events AS event
WHERE event.id = date.event_id AND event.ingestion_source = 'campus_calendar';

CREATE INDEX event_dates_source_url_idx ON public.event_dates (source_url)
    WHERE source_url IS NOT NULL;
