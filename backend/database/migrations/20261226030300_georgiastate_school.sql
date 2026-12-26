-- Georgia State University, at georgiastate.wat2do.io: the school and its email
-- domains. The slug is not gsu, which Georgia Southern, Grambling State and Governors
-- State use too. The term dates are Spring 2027, the term it launches into (the
-- University System of Georgia's calendar: classes from January 11, final exams April
-- 27 to May 4). The colors are Georgia State's blue behind the Wat2Do mark in white.
-- recipient_id stays empty until wat2do's Instagram account for the school exists. Its
-- own sites and its club directory are closed to robots, so there is no club directory
-- source; the varsity schedule is loaded apart, by hand. The Perimeter College
-- campuses are separate and not counted.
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
    'georgiastate',
    'Georgia State University',
    'America/New_York',
    'US',
    'Atlanta',
    '2027-01-11',
    '2027-05-04',
    'https://www.usg.edu/academic-calendars/spring/2027/',
    '#0039A6',
    '#FFFFFF'
)
ON CONFLICT (slug) DO NOTHING;

-- Students have <CampusID>@student.gsu.edu, staff and faculty <CampusID>@gsu.edu.
INSERT INTO public.school_email_domains (school_id, domain, is_primary)
SELECT s.id, d.domain, d.is_primary
FROM (
    VALUES
        ('student.gsu.edu', true),
        ('gsu.edu', false)
) AS d(domain, is_primary)
JOIN public.schools s ON s.slug = 'georgiastate'
ON CONFLICT (domain) DO NOTHING;
