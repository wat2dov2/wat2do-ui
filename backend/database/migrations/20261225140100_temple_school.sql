-- Temple University, at temple.wat2do.io: the school and its student email domain. The
-- term dates are Spring 2027, the term it launches into (the registrar's calendar:
-- classes from January 11, final exams April 28 to May 4). The colors are Temple's
-- cherry behind the Wat2Do mark in white. recipient_id stays empty until wat2do's
-- Instagram account for the school exists. Its club directory (Owl Connect) disallows
-- every robot in robots.txt, so there is no directory source.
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
    'temple',
    'Temple University',
    'America/New_York',
    'US',
    'Philadelphia',
    '2027-01-11',
    '2027-05-04',
    'https://registrar.temple.edu/academic-calendar/2026-2027-academic-calendar',
    '#A41E35',
    '#FFFFFF'
)
ON CONFLICT (slug) DO NOTHING;

-- Students, staff and faculty all have <AccessNet username>@temple.edu.
INSERT INTO public.school_email_domains (school_id, domain, is_primary)
SELECT s.id, d.domain, d.is_primary
FROM (
    VALUES
        ('temple.edu', true)
) AS d(domain, is_primary)
JOIN public.schools s ON s.slug = 'temple'
ON CONFLICT (domain) DO NOTHING;
