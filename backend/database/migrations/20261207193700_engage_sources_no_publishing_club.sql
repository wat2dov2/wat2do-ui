BEGIN;

-- Every Campus Labs Engage event names its own host organization, so these
-- sources have no publishing club: an unregistered host keeps its own name with
-- no club instead of falling back to the student government (2026-12-07: the
-- first run gave UCalgary's Students' Union a Biomechanics Student Association
-- study session and Michigan's CSG a Maize and Brew tasting).
UPDATE public.directory_sources
SET default_club_ig = NULL
WHERE url LIKE '%/api/discovery/event/search';

COMMIT;
