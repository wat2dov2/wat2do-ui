-- Every account a school follows has its club at that school (Tony, 2026-11-30: club
-- badges did nothing on events whose club was never created).
--
-- Approving an account creates its club (candidates.decide, the admin's decisions in
-- rust/src/api/routes/instagram_publishing/follow_candidates.rs), but rows imported or
-- approved before that, or whose club went away, reached 'followed' with no club. When
-- a row is set to 'followed' (the emulator's follow step) with no club, it is given the
-- school's club with its handle (one per handle, clubs_school_handle_key), or a new
-- approved club named after the account (its profile's name, else "@handle", which the
-- ingestion processor's club logo lane replaces with the real name as it copies the
-- account's picture as the club's logo).

BEGIN;

CREATE OR REPLACE FUNCTION public.club_for_followed_account()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
    found integer;
BEGIN
    IF NEW.status <> 'followed' OR NEW.club_id IS NOT NULL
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

DROP TRIGGER IF EXISTS club_for_followed_account ON public.instagram_follow_candidates;
CREATE TRIGGER club_for_followed_account
BEFORE INSERT OR UPDATE OF status ON public.instagram_follow_candidates
FOR EACH ROW
EXECUTE FUNCTION public.club_for_followed_account();

COMMIT;
