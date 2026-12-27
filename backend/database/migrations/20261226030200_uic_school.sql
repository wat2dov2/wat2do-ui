-- The University of Illinois Chicago, at uic.wat2do.io: the school and its email
-- domain. The term dates are Spring 2027, the term it launches into (the registrar's
-- calendar: classes from January 11, final exams May 3 to May 7). The colors are UIC's
-- red behind the Wat2Do mark in its navy. recipient_id stays empty until wat2do's
-- Instagram account for the school exists. The groups in its club directory (UIC
-- Connection) open only after a login, so there is no club directory source; the
-- campus calendars and the varsity schedule are loaded apart, by hand.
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
    'uic',
    'University of Illinois Chicago',
    'America/Chicago',
    'US',
    'Chicago',
    '2027-01-11',
    '2027-05-07',
    'https://registrar.uic.edu/current-students/calendars/admin-calendar/',
    '#D50032',
    '#001E62'
)
ON CONFLICT (slug) DO NOTHING;

-- Students, staff and faculty all have <NetID>@uic.edu.
INSERT INTO public.school_email_domains (school_id, domain, is_primary)
SELECT s.id, d.domain, d.is_primary
FROM (
    VALUES
        ('uic.edu', true)
) AS d(domain, is_primary)
JOIN public.schools s ON s.slug = 'uic'
ON CONFLICT (domain) DO NOTHING;
