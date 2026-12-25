-- University of Houston (UH), at houston.wat2do.io: the school and its student email
-- domains. The slug is "houston", since "uh" is also the University of Hawaii. The
-- term dates are Spring 2027, the term it launches into (the university's academic
-- calendar: classes from January 19, final exams May 5 to 11). The colors are UH's red
-- behind the Wat2Do mark in white. recipient_id stays empty until wat2do's Instagram
-- account for the school exists. Its club directory's robots.txt disallows /engage/,
-- so there is no directory source.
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
    'houston',
    'University of Houston',
    'America/Chicago',
    'US',
    'Houston',
    '2027-01-19',
    '2027-05-11',
    'https://www.uh.edu/one-stop/academic-calendars/2026-2027/spring/index.php',
    '#C8102E',
    '#FFFFFF'
)
ON CONFLICT (slug) DO NOTHING;

-- Students' addresses are <CougarNet ID>@cougarnet.uh.edu; uh.edu is the staff's and
-- faculty's.
INSERT INTO public.school_email_domains (school_id, domain, is_primary)
SELECT s.id, d.domain, d.is_primary
FROM (
    VALUES
        ('cougarnet.uh.edu', true),
        ('uh.edu', false)
) AS d(domain, is_primary)
JOIN public.schools s ON s.slug = 'houston'
ON CONFLICT (domain) DO NOTHING;
