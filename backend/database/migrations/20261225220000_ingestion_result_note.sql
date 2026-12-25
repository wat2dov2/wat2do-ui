-- Why the reader listed or turned down a source, in its own words. Until now only the
-- status was kept, so nobody could tell why 54 events another site showed were
-- missing here (Tony, 2026-12-25).
ALTER TABLE public.ingestion_items ADD COLUMN result_note text;
