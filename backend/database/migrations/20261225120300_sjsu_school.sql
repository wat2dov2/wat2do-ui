-- San José State University (SJSU), at sjsu.wat2do.io: the school and its email
-- domain. The term dates are Spring 2027, the term it launches into (the university's
-- 2026-27 calendar: classes from January 27, final exams May 19 to 25). The colors are
-- the school's blue behind the Wat2Do mark in its gold. recipient_id stays empty until
-- wat2do's Instagram account for the school exists. Its club directory's group pages
-- need a login, so there is no directory source.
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
    'sjsu',
    'San José State University',
    'America/Los_Angeles',
    'US',
    'San Jose',
    '2027-01-27',
    '2027-05-25',
    'https://www.sjsu.edu/classes/calendar/2026-2027.php',
    '#0055A2',
    '#E5A823'
)
ON CONFLICT (slug) DO NOTHING;

-- Students' addresses are <name>@sjsu.edu, like the staff's and faculty's.
INSERT INTO public.school_email_domains (school_id, domain, is_primary)
SELECT s.id, d.domain, d.is_primary
FROM (
    VALUES
        ('sjsu.edu', true)
) AS d(domain, is_primary)
JOIN public.schools s ON s.slug = 'sjsu'
ON CONFLICT (domain) DO NOTHING;
