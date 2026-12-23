-- Kennesaw State University (KSU, Georgia), wat2do's 40th school (Tony, 2026-12-23),
-- at kennesaw.wat2do.io: the school, its student email domains and its event directory.
-- The slug is "kennesaw", since "ksu" is also Kansas State's. The term dates are
-- Spring 2027, the term it launches into (the registrar's academic calendar: classes
-- from January 11, final exams April 27 to May 3). The colors are the Instagram
-- avatar's: KSU Gold behind the Wat2Do mark in black. recipient_id is
-- wat2do.kennesaw's Instagram ID, read from its own profile page when the account
-- was made on 2026-12-23.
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
    'kennesaw',
    'Kennesaw State University',
    'America/New_York',
    'US',
    'Kennesaw',
    '2027-01-11',
    '2027-05-03',
    'https://campus.kennesaw.edu/current-students/registrar/academic-calendars.php',
    '#FFC629',
    '#000000',
    '14840370982'
)
ON CONFLICT (slug) DO NOTHING;

-- Students' addresses are <NetID>@students.kennesaw.edu; KSU's own forms also take
-- <NetID>@kennesaw.edu.
INSERT INTO public.school_email_domains (school_id, domain, is_primary)
SELECT s.id, d.domain, d.is_primary
FROM (
    VALUES
        ('students.kennesaw.edu', true),
        ('kennesaw.edu', false)
) AS d(domain, is_primary)
JOIN public.schools s ON s.slug = 'kennesaw'
ON CONFLICT (domain) DO NOTHING;

-- Owl Life's Campus Labs Engage site, read through its public iCalendar feed like
-- UCF's Knights Connect: robots.txt disallows only /engage/api/ there, not
-- /engage/events.ics. owllife.kennesaw.edu itself has opened Suitable since Fall 2026,
-- whose robots.txt blocks every bot, so the source is the Engage host. Every event
-- names its host, so the source has no publishing club.
INSERT INTO public.directory_sources (school_id, name, url, default_club, default_club_ig)
SELECT id, 'Owl Life Events', 'https://kennesaw.campuslabs.com/engage/events.ics', 'Student Government Association', NULL
FROM public.schools
WHERE slug = 'kennesaw'
ON CONFLICT (url) DO NOTHING;
