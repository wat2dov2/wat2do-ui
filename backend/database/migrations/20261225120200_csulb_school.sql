-- California State University, Long Beach (Cal State Long Beach, CSULB), at
-- csulb.wat2do.io: the school and its student email domains. The term dates are Spring
-- 2027, the term it launches into (the university's academic calendar: classes from
-- January 21, final exams May 10 to 15). The colors are Long Beach Gold behind the
-- Wat2Do mark in black: gold and not black behind it, so the avatar does not look like
-- UCF's or Waterloo's. recipient_id stays empty until wat2do's Instagram account for
-- the school exists. Its club directory's robots.txt disallows /engage/, so there is
-- no directory source.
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
    'csulb',
    'California State University, Long Beach',
    'America/Los_Angeles',
    'US',
    'Long Beach',
    '2027-01-21',
    '2027-05-15',
    'https://www.csulb.edu/academic-affairs/academic-affairs-calendar',
    '#EBA91B',
    '#000000'
)
ON CONFLICT (slug) DO NOTHING;

-- Students' addresses are <name>@student.csulb.edu; csulb.edu is the staff's and
-- faculty's.
INSERT INTO public.school_email_domains (school_id, domain, is_primary)
SELECT s.id, d.domain, d.is_primary
FROM (
    VALUES
        ('student.csulb.edu', true),
        ('csulb.edu', false)
) AS d(domain, is_primary)
JOIN public.schools s ON s.slug = 'csulb'
ON CONFLICT (domain) DO NOTHING;
