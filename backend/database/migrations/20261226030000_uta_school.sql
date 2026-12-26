-- The University of Texas at Arlington, at uta.wat2do.io: the school and its email
-- domains. The term dates are Spring 2027, the term it launches into (the university's
-- calendar: classes from January 11, final exams April 29 to May 5). The colors are
-- UTA Blue behind the Wat2Do mark in white. recipient_id stays empty until wat2do's
-- Instagram account for the school exists. Its club directory (MavEngage) disallows
-- /engage/ in robots.txt, so there is no club directory source; the campus calendar
-- and the varsity schedule are loaded apart, by hand.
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
    'uta',
    'University of Texas at Arlington',
    'America/Chicago',
    'US',
    'Arlington',
    '2027-01-11',
    '2027-05-05',
    'https://www.uta.edu/academics/academic-calendar/spring-2027',
    '#0064B1',
    '#FFFFFF'
)
ON CONFLICT (slug) DO NOTHING;

-- Students have <name>@mavs.uta.edu, staff and faculty <name>@uta.edu.
INSERT INTO public.school_email_domains (school_id, domain, is_primary)
SELECT s.id, d.domain, d.is_primary
FROM (
    VALUES
        ('mavs.uta.edu', true),
        ('uta.edu', false)
) AS d(domain, is_primary)
JOIN public.schools s ON s.slug = 'uta'
ON CONFLICT (domain) DO NOTHING;
