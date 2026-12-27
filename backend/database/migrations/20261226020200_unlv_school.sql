-- The University of Nevada, Las Vegas, at unlv.wat2do.io: the school and its student
-- email domains. The term dates are Spring 2027, the term it launches into (the
-- university's calendar: classes from January 19, final exams May 10 to 15). The
-- colors are UNLV scarlet behind the Wat2Do mark in black. recipient_id stays empty
-- until wat2do's Instagram account for the school exists. Its club directory (the
-- Involvement Center) closes its club and event pages to robots in robots.txt, so
-- there is no club directory source.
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
    'unlv',
    'University of Nevada, Las Vegas',
    'America/Los_Angeles',
    'US',
    'Las Vegas',
    '2027-01-19',
    '2027-05-15',
    'https://www.unlv.edu/academic-resources/contract-obligation',
    '#E31837',
    '#000000'
)
ON CONFLICT (slug) DO NOTHING;

-- Students' addresses are @unlv.nevada.edu; unlv.edu is the staff's and faculty's.
INSERT INTO public.school_email_domains (school_id, domain, is_primary)
SELECT s.id, d.domain, d.is_primary
FROM (
    VALUES
        ('unlv.nevada.edu', true),
        ('unlv.edu', false)
) AS d(domain, is_primary)
JOIN public.schools s ON s.slug = 'unlv'
ON CONFLICT (domain) DO NOTHING;
