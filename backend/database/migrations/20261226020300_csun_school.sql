-- California State University, Northridge, at csun.wat2do.io: the school and its
-- student email domains. The term dates are Spring 2027, the term it launches into
-- (the academic calendar: weekday classes from January 20, final exams May 8 to 14).
-- The colors are CSUN Red behind the Wat2Do mark in white. recipient_id stays empty
-- until wat2do's Instagram account for the school exists. Its clubs are a list on one
-- page of its site, so there is no club directory source.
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
    'csun',
    'California State University, Northridge',
    'America/Los_Angeles',
    'US',
    'Los Angeles',
    '2027-01-20',
    '2027-05-14',
    'https://w2.csun.edu/sites/default/files/2026-06/2026-2027_Academic%20Calendar_FINAL%2006-11-26_4.pdf',
    '#D00D2D',
    '#FFFFFF'
)
ON CONFLICT (slug) DO NOTHING;

-- Students' addresses are @my.csun.edu; csun.edu is the staff's and faculty's.
INSERT INTO public.school_email_domains (school_id, domain, is_primary)
SELECT s.id, d.domain, d.is_primary
FROM (
    VALUES
        ('my.csun.edu', true),
        ('csun.edu', false)
) AS d(domain, is_primary)
JOIN public.schools s ON s.slug = 'csun'
ON CONFLICT (domain) DO NOTHING;
