-- The Sonnet labeler (rust/src/ingestion/labels.rs, Tony, 2026-11-29: "I want Haiku to
-- still filter out events vs non-event posts, but Sonnet to decide the labels").
-- The ingestion agent's labels are a first guess; the labeler decides category,
-- competition, employers_on_campus, free_food_on_campus, sports_game,
-- campus_season_ids, promotable and food, then stamps labelled_at.
-- Null when Sonnet has not labelled the event as it is now: never, or the agent
-- has written it again since (the trigger below), so a later post is labelled afresh.

ALTER TABLE public.events
    ADD COLUMN IF NOT EXISTS labelled_at timestamptz;

COMMENT ON COLUMN public.events.labelled_at IS
    'When the Sonnet labeler last decided this event''s labels; null until it has, and again after the ingestion agent writes the event.';

CREATE OR REPLACE FUNCTION public.unlabel_ingestion_agent_event()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF current_user = 'wat2do_ingest_agent' OR session_user = 'wat2do_ingest_agent' THEN
        NEW.labelled_at := NULL;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS unlabel_ingestion_agent_event ON public.events;
CREATE TRIGGER unlabel_ingestion_agent_event
    BEFORE INSERT OR UPDATE ON public.events
    FOR EACH ROW EXECUTE FUNCTION public.unlabel_ingestion_agent_event();
