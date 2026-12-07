BEGIN;

-- Campus Labs Engage event searches as event-directory sources (Tony, 2026-12-07).
-- The directory scrape reads an Engage URL through its discovery API, page by page
-- (rust/src/ingestion/engage.rs), and hands the directory agent a compact listing.
-- Of the schools wat2do serves, these run a public Engage site; Berkeley's CalLink
-- needs a login, and the other schools have none.
INSERT INTO public.directory_sources (school_id, name, url, default_club, default_club_ig)
SELECT s.id, v.name, v.url, v.default_club, v.default_club_ig
FROM (VALUES
    ('umich', 'Maize Pages Events', 'https://maizepages.umich.edu/api/discovery/event/search', 'The University of Michigan Central Student Government', 'umcsg'),
    ('ucalgary', 'SU Clubs Events', 'https://suuofc.campuslabs.ca/engage/api/discovery/event/search', 'Students'' Union, U of C', 'suuofc'),
    ('nyu', 'NYU Engage Events', 'https://engage.nyu.edu/api/discovery/event/search', 'Student Government Assembly / Student Senators Council', 'nyustudentgov'),
    ('brocku', 'ExperienceBU Events', 'https://experiencebu.brocku.ca/api/discovery/event/search', 'Brock University Students'' Union', 'brockbusu'),
    ('tmu', 'ExploreTMU Events', 'https://torontomu.campuslabs.ca/engage/api/discovery/event/search', 'Toronto Met Students'' Union', 'yourtmsu')
) AS v(slug, name, url, default_club, default_club_ig)
JOIN public.schools AS s ON s.slug = v.slug
ON CONFLICT (url) DO NOTHING;

COMMIT;
