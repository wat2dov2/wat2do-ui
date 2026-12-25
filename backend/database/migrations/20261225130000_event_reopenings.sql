-- When an event kept out of carousels was put back on offer. A draft offers only the
-- events that are new since the school's last carousel, so an event hidden by the
-- promotion rules at that time and reopened after it never had its turn: 168 of the
-- 820 events reopened on 2026-12-25, after the rules were changed to follow Tony's own
-- picks. The trigger writes the time whoever reopens the event: the labeler or a
-- person's update.
CREATE TABLE public.event_reopenings (
    event_id integer PRIMARY KEY REFERENCES public.all_events (id) ON DELETE CASCADE,
    reopened_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.event_reopenings IS
    'The last time each event went from not promotable to promotable (all_events.promotable).';

ALTER TABLE public.event_reopenings ENABLE ROW LEVEL SECURITY;

GRANT ALL ON public.event_reopenings TO service_role;

CREATE FUNCTION public.record_event_reopening()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO 'public'
AS $function$
BEGIN
    INSERT INTO public.event_reopenings (event_id) VALUES (NEW.id)
    ON CONFLICT (event_id) DO UPDATE SET reopened_at = now();
    RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.record_event_reopening() FROM PUBLIC;

CREATE TRIGGER record_event_reopening
    AFTER UPDATE OF promotable ON public.all_events
    FOR EACH ROW
    WHEN (OLD.promotable IS FALSE AND NEW.promotable IS NOT FALSE)
    EXECUTE FUNCTION public.record_event_reopening();
