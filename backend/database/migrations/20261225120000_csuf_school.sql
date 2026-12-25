-- California State University, Fullerton (Cal State Fullerton, CSUF), at
-- csuf.wat2do.io: the school and its student email domains. The slug is "csuf", what
-- its own clubs and accounts use: "fullerton" is also Fullerton College, next door.
-- The term dates are Spring 2027, the term it launches into (the university's key
-- dates: classes from January 23, final exams May 15 to 21). The colors are Titan Blue
-- behind the Wat2Do mark in Titan Orange. recipient_id stays empty until wat2do's
-- Instagram account for the school exists. Its club directory's robots.txt disallows
-- /engage/, so there is no directory source.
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
    'csuf',
    'California State University, Fullerton',
    'America/Los_Angeles',
    'US',
    'Fullerton',
    '2027-01-23',
    '2027-05-21',
    'https://www.fullerton.edu/titan-hub/key-dates-and-deadlines/index.html',
    '#00244E',
    '#FF7900'
)
ON CONFLICT (slug) DO NOTHING;

-- Students' addresses are <username>@csu.fullerton.edu; fullerton.edu is the staff's
-- and faculty's.
INSERT INTO public.school_email_domains (school_id, domain, is_primary)
SELECT s.id, d.domain, d.is_primary
FROM (
    VALUES
        ('csu.fullerton.edu', true),
        ('fullerton.edu', false)
) AS d(domain, is_primary)
JOIN public.schools s ON s.slug = 'csuf'
ON CONFLICT (domain) DO NOTHING;
