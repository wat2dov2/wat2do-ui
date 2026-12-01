-- A club that asked to be left out (instagram_excluded_clubs.asked_by_club) is never
-- followed again (Tony, 2026-12-01: "make sure we never scrape their accounts ... and
-- that they don't get automated followed again"). The post sweep already skips them;
-- this keeps every school's follow row for them out of the queue:
--   pending / approved -> rejected (the scorer, the club sync and people can't re-queue it)
--   followed           -> unfollow (the emulator unfollows it, then marks it rejected)
-- Our own carousel rules (asked_by_club = false, the Hillel accounts) are untouched.

BEGIN;

CREATE OR REPLACE FUNCTION public.keep_opted_out_clubs_unfollowed()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF NEW.status IN ('pending', 'approved', 'followed') AND EXISTS (
        SELECT 1 FROM public.instagram_excluded_clubs AS x
        WHERE x.asked_by_club AND x.ig_handle = lower(NEW.handle)
    ) THEN
        NEW.status := CASE WHEN NEW.status = 'followed' THEN 'unfollow' ELSE 'rejected' END;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS keep_opted_out_clubs_unfollowed ON public.instagram_follow_candidates;
CREATE TRIGGER keep_opted_out_clubs_unfollowed
    BEFORE INSERT OR UPDATE OF status, handle ON public.instagram_follow_candidates
    FOR EACH ROW EXECUTE FUNCTION public.keep_opted_out_clubs_unfollowed();

-- A new opt-out (ig opt-out, exclude_club) applies to the follow rows right away.
CREATE OR REPLACE FUNCTION public.unfollow_newly_opted_out_club()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF NEW.asked_by_club THEN
        UPDATE public.instagram_follow_candidates AS f
        SET status = f.status, updated_at = now()
        WHERE lower(f.handle) = NEW.ig_handle
          AND f.status IN ('pending', 'approved', 'followed');
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS unfollow_newly_opted_out_club ON public.instagram_excluded_clubs;
CREATE TRIGGER unfollow_newly_opted_out_club
    AFTER INSERT OR UPDATE OF asked_by_club, ig_handle ON public.instagram_excluded_clubs
    FOR EACH ROW EXECUTE FUNCTION public.unfollow_newly_opted_out_club();

-- The clubs that already asked.
UPDATE public.instagram_follow_candidates AS f
SET status = f.status, updated_at = now()
WHERE f.status IN ('pending', 'approved', 'followed')
  AND EXISTS (
      SELECT 1 FROM public.instagram_excluded_clubs AS x
      WHERE x.asked_by_club AND x.ig_handle = lower(f.handle)
  );

COMMIT;
