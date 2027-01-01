-- Whether the address an event, a role or a club names still answers
-- (rust/src/ingestion/source_checks.rs). One row per address, however many listings name
-- it: an Instagram post, a club's Instagram account, or a page elsewhere (a school
-- calendar's event, a club's own page, a Discord invite).
--
-- Nothing is written on the listings. What a listing shows is decided by this table when
-- it is read, so a source that answers again brings its listings back by itself.
CREATE TABLE public.source_checks (
    url text PRIMARY KEY,
    kind text NOT NULL CHECK (kind IN ('post', 'account', 'page')),
    -- Whether an open role, an event to come or a club named it when it was last asked.
    -- The guard measures the share of missing sources among these alone.
    listed boolean NOT NULL DEFAULT true,
    asked_at timestamptz,
    live_at timestamptz,
    missing_since timestamptz,
    gone_at timestamptz,
    suspected_at timestamptz,
    note text,
    state text GENERATED ALWAYS AS (CASE
        WHEN gone_at IS NOT NULL THEN 'gone'
        WHEN live_at IS NOT NULL AND missing_since IS NULL THEN 'live'
        ELSE 'unknown'
    END) STORED,
    CONSTRAINT source_checks_gone_only_after_missing
        CHECK (gone_at IS NULL OR missing_since IS NOT NULL)
);

COMMENT ON COLUMN public.source_checks.asked_at IS
    'When it was last asked, whatever the answer. Null while only the club reader saw it.';
COMMENT ON COLUMN public.source_checks.live_at IS
    'When it was last seen there, asked or in its club''s profile grid. Null once an answer told nothing for sure (a private account).';
COMMENT ON COLUMN public.source_checks.missing_since IS
    'First seen gone: the first of the unbroken run of answers that it is not there.';
COMMENT ON COLUMN public.source_checks.gone_at IS
    'When a later answer, at least confirm_after_hours after the first, said so again. Only this takes its listings off the lists.';
COMMENT ON COLUMN public.source_checks.suspected_at IS
    'When the club reader first missed it among the account''s posts from its time. It is then asked before its turn, once.';
COMMENT ON COLUMN public.source_checks.note IS
    'What the last answer said when it told neither, or the handle an account was renamed to.';

CREATE INDEX source_checks_asked_idx ON public.source_checks (kind, asked_at);
-- Every list leaves these out.
CREATE INDEX source_checks_gone_idx ON public.source_checks (url) WHERE gone_at IS NOT NULL;

-- Which events an address belongs to. Positions have theirs in their unique index.
CREATE INDEX all_events_source_url_idx ON public.all_events (source_url);

ALTER TABLE public.source_checks ENABLE ROW LEVEL SECURITY;

GRANT ALL ON public.source_checks TO service_role;
