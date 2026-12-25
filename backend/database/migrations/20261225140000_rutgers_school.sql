-- Rutgers University-New Brunswick, at rutgers.wat2do.io: the school and its student
-- email domains. Rutgers' Newark and Camden campuses are not part of it. The term
-- dates are Spring 2027, the term it launches into (the New Brunswick registrar's
-- calendar: classes from January 19, final exams May 6 to 12). The colors are Rutgers
-- Red behind the Wat2Do mark in black. recipient_id stays empty until wat2do's
-- Instagram account for the school exists. Its club directory (The Arc) disallows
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
    'rutgers',
    'Rutgers University-New Brunswick',
    'America/New_York',
    'US',
    'New Brunswick',
    '2027-01-19',
    '2027-05-12',
    'https://nbregistrar.rutgers.edu/registration-calendar',
    '#CC0033',
    '#000000'
)
ON CONFLICT (slug) DO NOTHING;

-- Students' addresses are <NetID>@scarletmail.rutgers.edu; rutgers.edu is the staff's
-- and faculty's, at every campus.
INSERT INTO public.school_email_domains (school_id, domain, is_primary)
SELECT s.id, d.domain, d.is_primary
FROM (
    VALUES
        ('scarletmail.rutgers.edu', true),
        ('rutgers.edu', false)
) AS d(domain, is_primary)
JOIN public.schools s ON s.slug = 'rutgers'
ON CONFLICT (domain) DO NOTHING;
