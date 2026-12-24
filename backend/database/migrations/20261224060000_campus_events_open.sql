-- Campus events open to everyone school by school (Tony, 2026-12-23): the switch is a
-- column, so opening a school's events, approving its offices and closing it again are
-- one transaction, with no release.
ALTER TABLE public.schools ADD COLUMN campus_events_open boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.schools.campus_events_open IS
    'Whether everyone may tell this school''s campus events from its clubs'' (non_club_hosts in GET /schools). While false, only the accounts trying campus events out can (GET /clubs/campus), and nothing public changes.';

-- Whether an event is kept out of what Wat2Do picks and sends (featured events, carousels,
-- the morning email), which stay the clubs' and the unions' own: the campus runs it with
-- no one else (isCampusEvent on the site), at a school whose campus events are open.
CREATE FUNCTION public.campus_event_kept_out(p_school_id integer, p_club_id integer, p_cohost_club_ids integer[])
    RETURNS boolean
    LANGUAGE sql STABLE SET search_path TO ''
AS $function$
    SELECT EXISTS (SELECT 1 FROM public.schools WHERE id = p_school_id AND campus_events_open)
        AND EXISTS (SELECT 1 FROM public.clubs WHERE id = p_club_id AND organizer_kind = 'campus')
        AND NOT EXISTS (
            SELECT 1 FROM public.clubs WHERE id = ANY (p_cohost_club_ids) AND organizer_kind <> 'campus'
        );
$function$;

REVOKE ALL ON FUNCTION public.campus_event_kept_out(integer, integer, integer[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.campus_event_kept_out(integer, integer, integer[]) TO service_role;

NOTIFY pgrst, 'reload schema';
