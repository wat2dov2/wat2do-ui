-- George Mason University, at gmu.wat2do.io: the school and its email domain. The term
-- dates are Spring 2027, the term it launches into (the registrar's calendar: classes
-- from January 19, exams May 5 to May 12). The colors are Mason's green behind the
-- Wat2Do mark in its gold. recipient_id stays empty until wat2do's Instagram account
-- for the school exists. Its club directory (Mason360) is closed to our reader, so
-- there is no club directory source; the campus calendar and the varsity schedule are
-- loaded apart, by hand.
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
    'gmu',
    'George Mason University',
    'America/New_York',
    'US',
    'Fairfax',
    '2027-01-19',
    '2027-05-12',
    'https://registrar.gmu.edu/calendars-2/spring_2027/',
    '#005239',
    '#FFC733'
)
ON CONFLICT (slug) DO NOTHING;

-- Students, staff and faculty all have <name>@gmu.edu.
INSERT INTO public.school_email_domains (school_id, domain, is_primary)
SELECT s.id, d.domain, d.is_primary
FROM (
    VALUES
        ('gmu.edu', true)
) AS d(domain, is_primary)
JOIN public.schools s ON s.slug = 'gmu'
ON CONFLICT (domain) DO NOTHING;
