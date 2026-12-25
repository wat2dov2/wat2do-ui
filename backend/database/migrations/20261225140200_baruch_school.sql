-- Baruch College of the City University of New York (CUNY), at baruch.wat2do.io: the
-- school and its student email domains. The term dates are Spring 2027, the term it
-- launches into (the registrar's calendar: classes from January 28, final exams May 21
-- to 27). The colors are Baruch Blue behind the Wat2Do mark in Baruch's light blue.
-- recipient_id stays empty until wat2do's Instagram account for the school exists. Its
-- club directory's robots.txt disallows /engage/, so there is no directory source.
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
    'baruch',
    'Baruch College',
    'America/New_York',
    'US',
    'New York',
    '2027-01-28',
    '2027-05-27',
    'https://enrollmentmanagement.baruch.cuny.edu/registrar/academic-calendar/',
    '#05336B',
    '#6CACE4'
)
ON CONFLICT (slug) DO NOTHING;

-- Students' addresses are @stu-mail.baruch.cuny.edu since spring 2026; baruch.cuny.edu
-- is the staff's and faculty's. Every CUNY student also has an address at
-- login.cuny.edu, shared by all the CUNY colleges, so it belongs to no one school.
INSERT INTO public.school_email_domains (school_id, domain, is_primary)
SELECT s.id, d.domain, d.is_primary
FROM (
    VALUES
        ('stu-mail.baruch.cuny.edu', true),
        ('baruch.cuny.edu', false)
) AS d(domain, is_primary)
JOIN public.schools s ON s.slug = 'baruch'
ON CONFLICT (domain) DO NOTHING;
