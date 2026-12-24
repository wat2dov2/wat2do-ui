-- A run of the directory reader ends when Claude's usage limit turns an agent
-- away. The sources it left are read first in the next run, so the last ones in
-- the list are not left out every time.
ALTER TABLE public.directory_sources ADD COLUMN read_at timestamptz;

COMMENT ON COLUMN public.directory_sources.read_at IS
    'When the reader last came to this source, reached or not; the longest ago is read first.';
