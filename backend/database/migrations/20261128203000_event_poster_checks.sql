-- The carousel draft audit's poster check (rust/src/instagram_publishing/audit.rs):
-- a vision model judges whether an event's poster shows its key details (what it
-- is, plus a date or time) as designed artwork or legible text, not a plain photo,
-- a video frame, a logo or an empty graphic (Tony, 2026-11-28).
-- One row per event, for the poster it judged: a new poster is judged again.
-- An event whose current poster failed is never a carousel slide or featured, but
-- stays promotable, so a better poster brings it back.

CREATE TABLE IF NOT EXISTS public.event_poster_checks (
    event_id integer PRIMARY KEY REFERENCES public.events (id) ON DELETE CASCADE,
    source_image_url text NOT NULL,
    shows_details boolean NOT NULL,
    reason text NOT NULL DEFAULT '',
    checked_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON COLUMN public.event_poster_checks.source_image_url IS
    'The poster judged (events.source_image_url then); a verdict counts only while it is still the event''s poster.';
COMMENT ON COLUMN public.event_poster_checks.shows_details IS
    'True when the poster shows what the event is and its date or time as artwork or legible text.';

ALTER TABLE public.event_poster_checks ENABLE ROW LEVEL SECURITY;

GRANT ALL ON public.event_poster_checks TO service_role;
