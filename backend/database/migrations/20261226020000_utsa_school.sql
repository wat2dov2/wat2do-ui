-- The University of Texas at San Antonio (UT San Antonio), at utsa.wat2do.io: the
-- school and its student email domains. The term dates are Spring 2027, the term it
-- launches into (the registrar's calendar: classes from January 19, final exams May 10
-- to 14). The colors are UT San Antonio Orange behind the Wat2Do mark in Midnight.
-- recipient_id stays empty until wat2do's Instagram account for the school exists. Its
-- club directory (RowdyLink) closes its club and event pages to robots in robots.txt,
-- so there is no club directory source.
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
    'utsa',
    'The University of Texas at San Antonio',
    'America/Chicago',
    'US',
    'San Antonio',
    '2027-01-19',
    '2027-05-14',
    'https://www.utsa.edu/registrar/reg_materials/reg_calendar_spring.pdf',
    '#F15A22',
    '#032044'
)
ON CONFLICT (slug) DO NOTHING;

-- Students' addresses are @my.utsa.edu; utsa.edu is the staff's and faculty's.
INSERT INTO public.school_email_domains (school_id, domain, is_primary)
SELECT s.id, d.domain, d.is_primary
FROM (
    VALUES
        ('my.utsa.edu', true),
        ('utsa.edu', false)
) AS d(domain, is_primary)
JOIN public.schools s ON s.slug = 'utsa'
ON CONFLICT (domain) DO NOTHING;
