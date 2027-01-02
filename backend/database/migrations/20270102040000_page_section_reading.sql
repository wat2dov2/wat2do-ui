-- How far people read a page and what they stopped at (rust/src/api/routes/reading_map.rs):
-- one row per day, page and section, counting visits. No row says who read, and none can
-- be told apart from another visit of the same day.
CREATE TABLE public.page_section_reading (
    day date NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::date,
    page text NOT NULL,
    section text NOT NULL,
    reached integer NOT NULL DEFAULT 0 CHECK (reached >= 0),
    seen integer NOT NULL DEFAULT 0 CHECK (seen >= 0),
    seconds bigint NOT NULL DEFAULT 0 CHECK (seconds >= 0),
    PRIMARY KEY (page, day, section)
);

COMMENT ON COLUMN public.page_section_reading.section IS
    'Named by what it says, not by where it stands, so a redesign keeps its counts (backend/controlbox/reading_map.json).';
COMMENT ON COLUMN public.page_section_reading.reached IS
    'Visits that got at least this far down the page.';
COMMENT ON COLUMN public.page_section_reading.seen IS
    'Visits that had it on screen for seen_after_seconds or longer.';
COMMENT ON COLUMN public.page_section_reading.seconds IS
    'How long those visits had it on screen, together, each up to maximum_section_seconds.';

ALTER TABLE public.page_section_reading ENABLE ROW LEVEL SECURITY;

GRANT ALL ON public.page_section_reading TO service_role;
