-- A position keeps its deadline twice: the day (deadline_date) and, when the post states
-- one, the exact time (deadline_at), which the site shows first. The ingestion agent
-- rewrites a reposted position by hand and could move the day alone: six positions due
-- 2026-12-26 kept a time from September and read "Closed" while they were open (Tony,
-- 2026-12-25). When only the day changes and the time no longer falls on it at the
-- school, the time is dropped; a day corrected to match its time keeps it.
CREATE FUNCTION public.drop_stale_position_deadline_time()
    RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
AS $function$
BEGIN
    IF NEW.deadline_date IS DISTINCT FROM (
        SELECT (NEW.deadline_at AT TIME ZONE school.timezone)::date
        FROM public.schools school
        WHERE school.id = NEW.school_id
    ) THEN
        NEW.deadline_at := NULL;
    END IF;
    RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.drop_stale_position_deadline_time() FROM PUBLIC;

CREATE TRIGGER drop_stale_position_deadline_time
    BEFORE UPDATE OF deadline_date ON public.positions
    FOR EACH ROW
    WHEN (
        NEW.deadline_at IS NOT NULL
        AND NEW.deadline_at IS NOT DISTINCT FROM OLD.deadline_at
        AND NEW.deadline_date IS DISTINCT FROM OLD.deadline_date
    )
    EXECUTE FUNCTION public.drop_stale_position_deadline_time();
