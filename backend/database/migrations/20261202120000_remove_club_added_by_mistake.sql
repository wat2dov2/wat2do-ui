-- An admin can remove a club a school should never have listed (Tony, 2026-12-02, at
-- Chewtle's request: @asmeuw, a University of Washington club the follow crawl followed
-- for uwaterloo). POST /clubs/{id}/remove rejects the school's follow row for the club's
-- account and stamps it removed_at, then deletes the club's events and the club.
--
-- A removed row is never followed again: like an opted-out club's, it can only be
-- rejected, or waiting to be unfollowed while the school still follows it. The ingestion
-- agent lists nothing from a post whose owner the school removed (rust/src/ingestion/agent.rs).

BEGIN;

ALTER TABLE public.instagram_follow_candidates
    ADD COLUMN IF NOT EXISTS removed_at timestamptz;

COMMENT ON COLUMN public.instagram_follow_candidates.removed_at IS
    'When an admin removed the account from the school as added by mistake: never followed again, its posts never listed.';

CREATE OR REPLACE FUNCTION public.keep_opted_out_clubs_unfollowed()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF NEW.status IN ('pending', 'approved', 'followed') AND (
        NEW.removed_at IS NOT NULL
        OR EXISTS (
            SELECT 1 FROM public.instagram_excluded_clubs AS x
            WHERE x.asked_by_club AND x.ig_handle = lower(NEW.handle)
        )
    ) THEN
        NEW.status := CASE WHEN NEW.status = 'followed' THEN 'unfollow' ELSE 'rejected' END;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS keep_opted_out_clubs_unfollowed ON public.instagram_follow_candidates;
CREATE TRIGGER keep_opted_out_clubs_unfollowed
    BEFORE INSERT OR UPDATE OF status, handle, removed_at ON public.instagram_follow_candidates
    FOR EACH ROW EXECUTE FUNCTION public.keep_opted_out_clubs_unfollowed();

-- The data API learns about the new column.
NOTIFY pgrst, 'reload schema';

COMMIT;
