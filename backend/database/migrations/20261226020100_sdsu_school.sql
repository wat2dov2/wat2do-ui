-- San Diego State University, at sdsu.wat2do.io: the school and its student email
-- domain. The term dates are Spring 2027, the term it launches into (the registrar's
-- calendar: classes from January 21, final exams May 6 to 12). The colors are SDSU's
-- black behind the Wat2Do mark in its bright red. recipient_id stays empty until
-- wat2do's Instagram account for the school exists. Its club directory (Presence) and
-- its event list are open; the event source is added after the deploy.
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
    'sdsu',
    'San Diego State University',
    'America/Los_Angeles',
    'US',
    'San Diego',
    '2027-01-21',
    '2027-05-12',
    'https://registrar.sdsu.edu/calendars/academic/spring-2027',
    '#000000',
    '#D41736'
)
ON CONFLICT (slug) DO NOTHING;

-- Students, staff and faculty all have <SDSUid>@sdsu.edu.
INSERT INTO public.school_email_domains (school_id, domain, is_primary)
SELECT s.id, d.domain, d.is_primary
FROM (
    VALUES
        ('sdsu.edu', true)
) AS d(domain, is_primary)
JOIN public.schools s ON s.slug = 'sdsu'
ON CONFLICT (domain) DO NOTHING;
