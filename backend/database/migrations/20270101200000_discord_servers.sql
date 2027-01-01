-- The Discord servers whose announcement channels ours follows, each a club's. Discord puts
-- every message they publish into our channel, and the processor queues it for that club
-- and its school (rust/src/ingestion/discord.rs).
CREATE TABLE public.discord_servers (
    id bigint PRIMARY KEY,
    -- As our channel shows it.
    name text NOT NULL,
    -- Null until somebody says whose server it is: its messages wait and the watchdog is red.
    club_id integer REFERENCES public.clubs(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    -- When its messages were last looked through; null until they first are.
    read_at timestamptz
);
CREATE INDEX discord_servers_club_idx ON public.discord_servers (club_id);

ALTER TABLE public.discord_servers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discord_servers FROM PUBLIC;
GRANT ALL ON public.discord_servers TO service_role;

-- The three followed since May 2026, where the school has the club.
INSERT INTO public.discord_servers (id, name, club_id)
SELECT server.id, server.name, club.id
FROM (VALUES
    (179058465170259968, 'UW Smash Club', 'Smash, UW'),
    (802006885250629633, 'UWaterloo Cybersecurity Club', 'UW Cyber Security'),
    (701982524049457183, 'UW Cycling Club', 'Cycling Club')
) AS server(id, name, club_name)
JOIN public.schools AS school ON school.slug = 'uwaterloo'
JOIN public.clubs AS club ON club.school_id = school.id AND club.club_name = server.club_name
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.ingestion_items
    ADD COLUMN discord_server_id bigint REFERENCES public.discord_servers(id) ON DELETE SET NULL,
    DROP CONSTRAINT ingestion_items_source_check,
    ADD CONSTRAINT ingestion_items_source_check
        CHECK (source IN ('instagram', 'directory', 'dm', 'discord'));

ALTER TABLE public.all_events
    DROP CONSTRAINT events_ingestion_source_check,
    ADD CONSTRAINT events_ingestion_source_check CHECK (ingestion_source IN
        ('manual', 'submission', 'instagram_scraper', 'directory', 'seed', 'campus_calendar', 'discord'));

ALTER TABLE public.positions
    DROP CONSTRAINT positions_ingestion_source_valid,
    ADD CONSTRAINT positions_ingestion_source_valid CHECK (ingestion_source IN
        ('manual', 'instagram_scraper', 'directory', 'seed', 'discord'));
