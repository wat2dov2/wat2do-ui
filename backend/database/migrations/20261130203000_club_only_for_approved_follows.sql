-- A club is made only for an account the scorer or a person approved (Tony, 2026-11-30:
-- a reconcile inserted accounts the school followed as 'followed', and
-- club_for_followed_account gave each a club, a meme account among them).
--
-- The trigger now acts only when an approved row becomes followed (the emulator's follow
-- step), so an approved account whose club went away still gets one. A row inserted as
-- 'followed', or set to it from any other status, gets no club: it waits, still
-- followed, for the scorer (candidates.unscored), whose approval makes its club and
-- whose rejection unfollows it.

BEGIN;

CREATE OR REPLACE FUNCTION public.club_for_followed_account()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
    found integer;
BEGIN
    IF TG_OP <> 'UPDATE' OR OLD.status <> 'approved'
        OR NEW.status <> 'followed' OR NEW.club_id IS NOT NULL
        OR public.club_handle_key(NEW.handle) = '' THEN
        RETURN NEW;
    END IF;
    SELECT c.id INTO found
    FROM public.clubs AS c
    WHERE c.school_id = NEW.school_id
      AND public.club_handle_key(c.ig) = public.club_handle_key(NEW.handle);
    IF found IS NULL THEN
        INSERT INTO public.clubs (club_name, ig, club_type, school_id, created_by, submitted, status)
        VALUES (
            left(coalesce(nullif(btrim(NEW.name), ''), '@' || NEW.handle), 200),
            NEW.handle, 'independent', NEW.school_id, NULL, true, 'approved'
        )
        ON CONFLICT DO NOTHING
        RETURNING id INTO found;
    END IF;
    IF found IS NULL THEN
        -- Another writer added the club in between.
        SELECT c.id INTO found
        FROM public.clubs AS c
        WHERE c.school_id = NEW.school_id
          AND public.club_handle_key(c.ig) = public.club_handle_key(NEW.handle);
    END IF;
    NEW.club_id := found;
    RETURN NEW;
END;
$$;

COMMIT;
