-- What a directory source is read for, and what its reader has to know. The
-- sources so far are read for what students run; one read for the campus's own
-- events too has them listed as previews until the school opens them
-- (schools.campus_events_open).
ALTER TABLE public.directory_sources
    ADD COLUMN reads text NOT NULL DEFAULT 'clubs'
        CONSTRAINT directory_sources_reads_check CHECK (reads IN ('clubs', 'campus', 'varsity')),
    ADD COLUMN default_club_id integer REFERENCES public.clubs (id) ON DELETE SET NULL,
    ADD COLUMN pages text[] NOT NULL DEFAULT '{}',
    ADD COLUMN utc_times boolean NOT NULL DEFAULT false,
    ADD COLUMN feed_name text NOT NULL DEFAULT '',
    ADD COLUMN home_places text[] NOT NULL DEFAULT '{}',
    ADD COLUMN notes text NOT NULL DEFAULT '';

COMMENT ON COLUMN public.directory_sources.reads IS
    'clubs: what students run. campus: that and what the campus runs, when it passes the friend test. varsity: an athletics schedule''s home games, read without a model.';
COMMENT ON COLUMN public.directory_sources.default_club_id IS
    'The organization that hosts a campus event whose own host has none here; default_club is its name.';
COMMENT ON COLUMN public.directory_sources.pages IS
    'The listing''s addresses when url alone is not the whole of it: {page:1-5}, {year} with {month}, {mm} or {month0}, {week} (unix time), {from} and {to}. Empty: url.';
COMMENT ON COLUMN public.directory_sources.utc_times IS
    'The listing gives its times in UTC; they are rewritten in the school''s time before anyone reads them.';
COMMENT ON COLUMN public.directory_sources.feed_name IS
    'varsity: the school''s name before each sport in the schedule.';
COMMENT ON COLUMN public.directory_sources.home_places IS
    'varsity: words of which a home game''s place has at least one.';
COMMENT ON COLUMN public.directory_sources.notes IS
    'campus: what the agent is told about this calendar.';
