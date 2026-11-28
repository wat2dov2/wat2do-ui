-- Measuring whether the logged-out post sweep (rust/src/ingestion/post_sweep.rs) can
-- replace Instagram's digests: the posts it saw and when it first saw each, and every
-- hour's reads, outcomes and refusals. The maintenance report compares the sightings with
-- the posts the notification ledger recorded (services/maintenance/readings.py).

-- One row per post the sweep saw in a read's window, by its shortcode: when it first saw
-- it (a later read, or another handle's, keeps the first time) and when it was posted.
CREATE TABLE IF NOT EXISTS public.instagram_post_sweep_sightings (
    shortcode varchar(64) PRIMARY KEY,
    handle varchar(30) NOT NULL,
    posted_at timestamptz,
    seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS instagram_post_sweep_sightings_seen_at_idx
    ON public.instagram_post_sweep_sightings (seen_at);

COMMENT ON COLUMN public.instagram_post_sweep_sightings.posted_at IS
    'When the post went up, from its media ID; null when its grid entry had none.';
COMMENT ON COLUMN public.instagram_post_sweep_sightings.seen_at IS
    'When the sweep first saw the post in a profile grid.';

ALTER TABLE public.instagram_post_sweep_sightings ENABLE ROW LEVEL SECURITY;

GRANT ALL ON public.instagram_post_sweep_sightings TO service_role;

-- One row per hour (its start): profiles read, pages with no profile, pages not rendered,
-- posts queued and logged-out refusals (each a new pause of every logged-out read).
CREATE TABLE IF NOT EXISTS public.instagram_post_sweep_hours (
    hour timestamptz PRIMARY KEY,
    reads integer NOT NULL DEFAULT 0,
    no_profile integer NOT NULL DEFAULT 0,
    not_rendered integer NOT NULL DEFAULT 0,
    queued integer NOT NULL DEFAULT 0,
    refusals integer NOT NULL DEFAULT 0
);

ALTER TABLE public.instagram_post_sweep_hours ENABLE ROW LEVEL SECURITY;

GRANT ALL ON public.instagram_post_sweep_hours TO service_role;

-- The report reads the ledger's posts by when they were recorded.
CREATE INDEX IF NOT EXISTS instagram_notification_media_created_at_idx
    ON public.instagram_notification_media (created_at);

-- The sweep's settings moved to their own control file, which the processor reads live.
COMMENT ON COLUMN public.instagram_post_sweep.due_at IS
    'When the handle is read next (controlbox/post_sweep.json schedule).';
