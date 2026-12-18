-- Florida International University, wat2do's 39th school (Tony, 2026-12-17), at
-- fiu.wat2do.io: the school, its student email domain and its event directory.
-- The term dates are Spring 2027, the term it launches into
-- (https://onestop.fiu.edu/academic-calendar/: classes from January 11, finals
-- week April 26 to May 1). The colors are the Instagram avatar's: FIU Blue
-- behind the Wat2Do mark in FIU Gold. recipient_id is wat2do.fiu's Instagram ID,
-- read from its own profile page when the account was made on 2026-12-17.
INSERT INTO public.schools (
    slug,
    name,
    timezone,
    country,
    city,
    semester_start,
    semester_end,
    url_with_semester_dates,
    primary_color,
    secondary_color,
    recipient_id
)
VALUES (
    'fiu',
    'Florida International University',
    'America/New_York',
    'US',
    'Miami',
    '2027-01-11',
    '2027-05-01',
    'https://onestop.fiu.edu/academic-calendar/',
    '#081E3F',
    '#D1A644',
    '80756190975'
)
ON CONFLICT (slug) DO NOTHING;

-- Students' addresses are <username>@fiu.edu.
INSERT INTO public.school_email_domains (school_id, domain, is_primary)
SELECT id, 'fiu.edu', true
FROM public.schools
WHERE slug = 'fiu'
ON CONFLICT (domain) DO NOTHING;

-- Panther Connect, FIU's Campus Labs Engage site, read through its public
-- iCalendar feed like UCF's Knights Connect: robots.txt disallows only
-- /engage/api/ there, not /engage/events.ics. Every event names its host, so
-- the source has no publishing club.
INSERT INTO public.directory_sources (school_id, name, url, default_club, default_club_ig)
SELECT id, 'Panther Connect Events', 'https://fiu.campuslabs.com/engage/events.ics', 'FIU Student Government Association', NULL
FROM public.schools
WHERE slug = 'fiu'
ON CONFLICT (url) DO NOTHING;
