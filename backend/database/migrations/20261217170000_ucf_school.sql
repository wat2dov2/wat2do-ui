-- The University of Central Florida, wat2do's 38th school (Tony, 2026-12-11), at
-- ucf.wat2do.io: the school, its student email domain and its event directory.
-- The term dates are Spring 2027, the term it launches into
-- (https://calendar.ucf.edu/2027/spring: classes from January 11, final exams
-- April 28 to May 4). The colors are the Instagram avatar's: black behind the
-- Wat2Do mark in UCF gold. recipient_id stays empty until wat2do.ucf's
-- notifications are seen on the emulator.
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
    secondary_color
)
VALUES (
    'ucf',
    'University of Central Florida',
    'America/New_York',
    'US',
    'Orlando',
    '2027-01-11',
    '2027-05-04',
    'https://calendar.ucf.edu/2027/spring',
    '#000000',
    '#FFC904'
)
ON CONFLICT (slug) DO NOTHING;

-- Students' addresses are <NID>@ucf.edu; knights.ucf.edu was retired in 2023.
INSERT INTO public.school_email_domains (school_id, domain, is_primary)
SELECT id, 'ucf.edu', true
FROM public.schools
WHERE slug = 'ucf'
ON CONFLICT (domain) DO NOTHING;

-- Knights Connect, UCF's Campus Labs Engage site, read through its public
-- iCalendar feed like Cornell's and Columbia's: robots.txt disallows only
-- /engage/api/ there, not /engage/events.ics. Every event names its host, so
-- the source has no publishing club.
INSERT INTO public.directory_sources (school_id, name, url, default_club, default_club_ig)
SELECT id, 'Knights Connect Events', 'https://knightconnect.campuslabs.com/engage/events.ics', 'UCF Student Government', NULL
FROM public.schools
WHERE slug = 'ucf'
ON CONFLICT (url) DO NOTHING;
