-- Hunter College of the City University of New York (CUNY), at hunter.wat2do.io: the
-- school and its student email domains. The term dates are Spring 2027, the term it
-- launches into (Hunter's academic calendar: classes from January 28, final exams May
-- 21 to 27). The colors are Hunter Purple behind the Wat2Do mark in Hunter's gold.
-- recipient_id stays empty until wat2do's Instagram account for the school exists. The
-- clubs come from the list on Hunter's own page, so there is no directory source.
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
    'hunter',
    'Hunter College',
    'America/New_York',
    'US',
    'New York',
    '2027-01-28',
    '2027-05-27',
    'https://www.hunter.cuny.edu/students/registration/academic-calendar/',
    '#5F259F',
    '#FFC72A'
)
ON CONFLICT (slug) DO NOTHING;

-- Students' addresses are @stu-mail.hunter.cuny.edu since 2026; hunter.cuny.edu is the
-- staff's and faculty's, and myhunter.cuny.edu is left to earlier alumni. Every CUNY
-- student also has an address at login.cuny.edu, shared by all the CUNY colleges, so
-- it belongs to no one school.
INSERT INTO public.school_email_domains (school_id, domain, is_primary)
SELECT s.id, d.domain, d.is_primary
FROM (
    VALUES
        ('stu-mail.hunter.cuny.edu', true),
        ('hunter.cuny.edu', false)
) AS d(domain, is_primary)
JOIN public.schools s ON s.slug = 'hunter'
ON CONFLICT (domain) DO NOTHING;
