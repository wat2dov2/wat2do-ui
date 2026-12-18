-- Scraped source_video_url columns are nullable; image-only fixtures intentionally omit them.
-- Deterministic, production-scale local data for API and query profiling.
-- Current production cardinalities at creation: 398 Waterloo clubs,
-- 117 Waterloo events in total, and 45 upcoming Waterloo events.

BEGIN;

-- discovery_queries intentionally starts empty: only actual browsing writes analytics.

UPDATE public.schools SET language = 'fr' WHERE slug IN ('ulaval', 'mun');

UPDATE public.schools
SET location_examples = examples.locations
FROM (VALUES
    ('uwaterloo', ARRAY['MC', 'SLC']::text[]),
    ('ualberta', ARRAY['Students Union Building', 'Cameron Library']::text[]),
    ('ulaval', ARRAY['Pavillon Alphonse-Desjardins', 'PEPS']::text[])
) AS examples(slug, locations)
WHERE schools.slug = examples.slug;

UPDATE public.schools
SET
    name = 'University of Waterloo',
    city = 'Waterloo',
    timezone = 'America/Toronto',
    language = 'en',
    faculties = ARRAY['Arts', 'Engineering', 'Environment', 'Health', 'Mathematics', 'Science'],
    recipient_id = '76214170483',
    primary_color = '#000000',
    secondary_color = '#FED34C'
WHERE slug = 'uwaterloo';

UPDATE public.site_banner
SET
    message_translation_key = 'siteBanner.businessSupport.message',
    cta_label_translation_key = 'siteBanner.businessSupport.cta',
    cta_href = '/support-local',
    enabled = false,
    updated_at = now()
WHERE id = 1;

WITH club_seed AS (
    SELECT
        ordinal,
        CASE ordinal
            WHEN 1 THEN 'UW Board Games Club'
            WHEN 2 THEN 'UW Computer Science Club'
            WHEN 3 THEN 'Pre-Pharmacy, UW'
            WHEN 4 THEN 'UW Music Society'
            WHEN 5 THEN 'UW Intramurals'
            ELSE format('Waterloo Student Club %s', lpad(ordinal::text, 3, '0'))
        END AS club_name,
        CASE ordinal % 5
            WHEN 0 THEN 'wusa'
            WHEN 1 THEN 'independent'
            WHEN 2 THEN 'faculty-society'
            WHEN 3 THEN 'student-service'
            ELSE 'academic'
        END AS club_type
    FROM generate_series(1, 398) AS ordinal
)
INSERT INTO public.clubs (
    club_name,
    categories,
    club_page,
    ig,
    logo_url,
    school_id,
    club_type,
    status,
    created_at
)
SELECT
    club_seed.club_name,
    jsonb_build_array(
        (
            ARRAY[
                'Arts & Culture',
                'Academics & Science',
                'Business',
                'Community Service',
                'Environment',
                'Games & Recreation',
                'Health',
                'Media & Web',
                'Politics & Advocacy',
                'Religion & Spirituality'
            ]
        )[((club_seed.ordinal - 1) % 10) + 1]
    ),
    format(
        'https://wat2do.local/clubs/%s',
        lpad(club_seed.ordinal::text, 3, '0')
    ),
    format('waterlooorg%s', lpad(club_seed.ordinal::text, 3, '0')),
    format(
        'https://picsum.photos/seed/wat2do-local-org-%s/512/512',
        club_seed.ordinal
    ),
    (SELECT id FROM public.schools WHERE slug = 'uwaterloo'),
    club_seed.club_type,
    'approved',
    now() - (club_seed.ordinal % 72) * interval '1 hour'
FROM club_seed
WHERE NOT EXISTS (
    SELECT 1
    FROM public.clubs existing
    WHERE existing.school_id = (
        SELECT id FROM public.schools WHERE slug = 'uwaterloo'
    )
      AND existing.club_name = club_seed.club_name
);

-- Campus Recreation runs intramurals, so the local site has a campus
-- organizer for the campus events preview (CAMPUS_EVENTS_USER_IDS).
UPDATE public.clubs
SET organizer_kind = 'campus'
WHERE school_id = (SELECT id FROM public.schools WHERE slug = 'uwaterloo')
  AND club_name = 'UW Intramurals';

UPDATE public.events AS event
SET
    club_id = club.id,
    source_image_url = format(
        'https://picsum.photos/seed/wat2do-local-event-%s/1200/630',
        substring(event.source_url FROM '/([0-9]{3})$')
    ),
    ingestion_source = 'seed'
FROM public.clubs AS club
WHERE event.school_id = (
        SELECT id FROM public.schools WHERE slug = 'uwaterloo'
    )
  AND event.source_url LIKE 'https://wat2do.io/mock-events/%'
  AND club.school_id = (
        SELECT id FROM public.schools WHERE slug = 'uwaterloo'
    )
  AND club.club_name = event.club;

UPDATE public.event_dates AS event_date
SET
    dtstart_utc = (
        date_trunc('day', now() AT TIME ZONE 'America/Toronto')
        - make_interval(days => substring(event.source_url FROM '/([0-9]{3})$')::integer - 40)
        + interval '18 hours'
    ) AT TIME ZONE 'America/Toronto',
    dtend_utc = (
        date_trunc('day', now() AT TIME ZONE 'America/Toronto')
        - make_interval(days => substring(event.source_url FROM '/([0-9]{3})$')::integer - 40)
        + interval '20 hours'
    ) AT TIME ZONE 'America/Toronto'
FROM public.events AS event
WHERE event.id = event_date.event_id
  AND event.source_url IN (
      'https://wat2do.io/mock-events/046',
      'https://wat2do.io/mock-events/047',
      'https://wat2do.io/mock-events/048',
      'https://wat2do.io/mock-events/049',
      'https://wat2do.io/mock-events/050'
  );

WITH historical_seed AS (
    SELECT
        ordinal,
        format('Historical Waterloo Event %s', lpad(ordinal::text, 3, '0')) AS title,
        format(
            'Synthetic historical event %s for local query profiling.',
            ordinal
        ) AS description,
        (
            ARRAY[
                'Student Life Centre',
                'Dana Porter Library',
                'Engineering 5',
                'Mathematics 3',
                'Federation Hall',
                'Physical Activities Complex',
                'Environment 3',
                'Hagey Hall'
            ]
        )[((ordinal - 1) % 8) + 1] AS location,
        (
            ARRAY[
                'Arts & Culture',
                'Academics & Science',
                'Business',
                'Community Service',
                'Environment',
                'Games & Recreation',
                'Health',
                'Media & Web',
                'Politics & Advocacy',
                'Religion & Spirituality'
            ]
        )[((ordinal - 1) % 10) + 1] AS category,
        format('https://wat2do.local/seed/events/%s', lpad(ordinal::text, 3, '0')) AS source_url,
        (
            date_trunc('day', now() AT TIME ZONE 'America/Toronto')
            - make_interval(days => ordinal + 10)
            + make_interval(hours => 9 + (ordinal % 8))
        ) AT TIME ZONE 'America/Toronto' AS dtstart_utc
    FROM generate_series(1, 67) AS ordinal
),
resolved_seed AS (
    SELECT
        historical_seed.*,
        club.id AS club_id,
        club.club_name
    FROM historical_seed
    JOIN public.clubs AS club
      ON club.school_id = (
          SELECT id FROM public.schools WHERE slug = 'uwaterloo'
      )
     AND club.club_name = format(
         'Waterloo Student Club %s',
         lpad((((historical_seed.ordinal - 1) % 393) + 6)::text, 3, '0')
     )
),
inserted_events AS (
    INSERT INTO public.events (
        title,
        description,
        location,
        price,
        food,
        registration,
        source_image_url,
        school_id,
        source_url,
        category,
        club,
        ig_handle,
        display_handle,
        added_at,
        club_id,
        ingestion_source
    )
    SELECT
        resolved_seed.title,
        resolved_seed.description,
        resolved_seed.location,
        CASE WHEN resolved_seed.ordinal % 4 = 0 THEN 10 ELSE 0 END,
        CASE resolved_seed.ordinal % 4
            WHEN 0 THEN NULL
            WHEN 1 THEN '["Pizza"]'::jsonb
            WHEN 2 THEN '["Coffee", "Cookies"]'::jsonb
            ELSE '["Snacks"]'::jsonb
        END,
        resolved_seed.ordinal % 3 = 0,
        format(
            'https://picsum.photos/seed/wat2do-local-history-%s/1200/630',
            resolved_seed.ordinal
        ),
        (SELECT id FROM public.schools WHERE slug = 'uwaterloo'),
        resolved_seed.source_url,
        resolved_seed.category,
        resolved_seed.club_name,
        format('waterlooorg%s', lpad((((resolved_seed.ordinal - 1) % 393) + 6)::text, 3, '0')),
        format('@waterlooorg%s', lpad((((resolved_seed.ordinal - 1) % 393) + 6)::text, 3, '0')),
        now() - make_interval(days => resolved_seed.ordinal % 90),
        resolved_seed.club_id,
        'seed'
    FROM resolved_seed
    WHERE NOT EXISTS (
        SELECT 1
        FROM public.events existing
        WHERE existing.source_url = resolved_seed.source_url
    )
    RETURNING id, source_url
),
resolved_events AS (
    SELECT event.id, event.source_url
    FROM public.events AS event
    JOIN historical_seed ON historical_seed.source_url = event.source_url

    UNION ALL

    SELECT inserted_events.id, inserted_events.source_url
    FROM inserted_events
),
scheduled_events AS (
    SELECT
        resolved_events.id AS event_id,
        historical_seed.dtstart_utc,
        historical_seed.dtstart_utc + interval '2 hours' AS dtend_utc
    FROM resolved_events
    JOIN historical_seed ON historical_seed.source_url = resolved_events.source_url
)
INSERT INTO public.event_dates (event_id, dtstart_utc, dtend_utc, tz)
SELECT
    scheduled_events.event_id,
    scheduled_events.dtstart_utc,
    scheduled_events.dtend_utc,
    'America/Toronto'
FROM scheduled_events
WHERE NOT EXISTS (
    SELECT 1
    FROM public.event_dates existing
    WHERE existing.event_id = scheduled_events.event_id
);

-- BEGIN hourly school mock events (local seed only).
WITH hourly_seed AS (
    SELECT
        slot, school.slug, school.timezone,
        date_trunc('day', now() AT TIME ZONE school.timezone)
            + make_interval(hours => slot) AS local_start,
        school.id AS school_id,
        -- A different club per slot, so the featured row (one card per club) fills up.
        (SELECT id FROM public.clubs WHERE school_id = school.id ORDER BY id
            OFFSET slot % greatest((SELECT count(*) FROM public.clubs WHERE school_id = school.id), 1)
            LIMIT 1) AS club_id
    FROM public.schools school
    CROSS JOIN generate_series(0, 47) AS slot
    WHERE school.slug IN ('uwaterloo', 'ualberta', 'ulaval')
), prepared AS (
    SELECT *,
        format('https://wat2do.local/seed/hourly/%s%s',
            CASE WHEN slug = 'uwaterloo' THEN '' ELSE slug || '/' END,
            to_char(local_start, 'YYYY-MM-DD-HH24')) AS source_url
    FROM hourly_seed
), inserted AS (
    INSERT INTO public.events (
        title, description, location, price, food, registration,
        employers_on_campus, free_food_on_campus, sports_game, campus_season_ids,
        source_image_url, school_id, source_url, category, club, club_id,
        added_at, ingestion_source
    )
    SELECT
        format('%s Mock %s - %s', CASE slug WHEN 'uwaterloo' THEN 'Waterloo' WHEN 'ualberta' THEN 'Alberta' ELSE 'ULaval' END,
            to_char(local_start, 'Mon DD HH24:MI'),
            (ARRAY['Study Social', 'Board Games', 'Coffee Meetup', 'Campus Workshop',
                'Employer Recruiting Booth', 'Free Campus Lunch', 'Basketball Game',
                'Employer Networking With Free Pizza'])[slot % 8 + 1]),
        format('Synthetic local event for calendar and filter testing. %s Expected school-local start: %s (%s).',
            CASE slot % 8
                WHEN 4 THEN 'Meet employer recruiters in person on campus.'
                WHEN 5 THEN 'Complimentary lunch on campus; admission is free.'
                WHEN 6 THEN 'Attend a scheduled official school varsity basketball match on campus.'
                WHEN 7 THEN 'Meet employer recruiters on campus. Admission is $5; pizza is complimentary.'
                ELSE 'Food, if listed, is sold separately.'
            END,
            to_char(local_start, 'YYYY-MM-DD HH24:MI'), timezone),
        CASE WHEN slug = 'uwaterloo'
            THEN (ARRAY['Student Life Centre', 'Dana Porter Library', 'Engineering 5', 'Mathematics 3'])[slot % 4 + 1]
            WHEN slug = 'ualberta' THEN (ARRAY['Students Union Building', 'Cameron Library', 'CAB', 'Van Vliet Centre'])[slot % 4 + 1]
            ELSE (ARRAY['Pavillon Alphonse-Desjardins', 'Pavillon Jean-Charles-Bonenfant', 'PEPS', 'Pavillon Maurice-Pollack'])[slot % 4 + 1]
        END,
        CASE WHEN slot % 4 IN (2, 3) THEN 5 ELSE 0 END,
        CASE WHEN slot % 2 = 0 OR slot % 8 IN (5, 7)
            THEN '["Pizza", "Snacks"]'::jsonb ELSE '[]'::jsonb END,
        slot % 3 = 0,
        slot % 8 IN (4, 7), slot % 8 IN (5, 7), slot % 8 = 6,
        ARRAY[]::text[], -- These synthetic activities have no campus-season theme.
        format('https://picsum.photos/seed/wat2do-hourly-%s/1200/630', slot),
        school_id, source_url,
        (ARRAY['Games & Recreation', 'Arts & Culture', 'Business', 'Health',
            'Business', 'Games & Recreation', 'Health', 'Business'])[slot % 8 + 1],
        coalesce((SELECT club_name FROM public.clubs WHERE id = prepared.club_id), 'Local campus events'),
        club_id, now() - make_interval(hours => slot % 36), 'seed'
    FROM prepared
    WHERE NOT EXISTS (SELECT 1 FROM public.events e WHERE e.source_url = prepared.source_url)
    RETURNING id, source_url
), resolved AS (
    SELECT id, source_url FROM inserted
    UNION ALL
    SELECT e.id, e.source_url FROM public.events e JOIN prepared p USING (source_url)
)
INSERT INTO public.event_dates (event_id, dtstart_utc, dtend_utc, tz)
SELECT r.id,
    p.local_start AT TIME ZONE p.timezone,
    (p.local_start + interval '1 hour') AT TIME ZONE p.timezone,
    p.timezone
FROM resolved r JOIN prepared p USING (source_url)
WHERE NOT EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = r.id);
-- END hourly school mock events.

-- BEGIN real Waterloo events (local seed only).
-- Real events, posters and club logos copied from production's public feed
-- (api.wat2do.io), one a day from tomorrow, so the events page's featured row
-- shows real posters and titles locally. Each title is drawn as an SVG from its
-- poster, the way the ingestion agent draws one (events.title_svg).
WITH real_seed (ordinal, title, club_name, logo_url, location, category, price, poster, title_svg) AS (
    VALUES
        (1, 'Krispy Kreme Donut Sale', 'CESSxYCR', 'https://media.wat2do.io/organization-logos/a0affdab93cd460b9a2e3b1874bc7ad4.jpg', 'E7 1st floor', 'Community Service', NULL, 'https://media.wat2do.io/event-images/e2d3fe55a2b348b29548f2f676a12233.jpg', $svg$<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 70"><text x="210" y="56" text-anchor="middle" font-family="'Arial Rounded MT Bold','Nunito','Arial Black',sans-serif" font-weight="900" font-size="60" letter-spacing="-1" fill="#1f52c9" stroke="#fbd3df" stroke-width="5" paint-order="stroke" textLength="396" lengthAdjust="spacingAndGlyphs">DONUT SALE!</text></svg>$svg$),
        (2, 'Bagel Brunch', 'hillelwaterloolaurier', 'https://media.wat2do.io/organization-logos/2641259d52814bff81bd915a72ce6b78.jpg', 'The Lounge', 'Community Service', NULL, 'https://media.wat2do.io/event-images/35d3a990398a482cac778df32445dc6b.jpg', $svg$<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 190"><rect x="20" y="6" width="270" height="88" fill="#ffffff"/><text x="155" y="84" text-anchor="middle" font-family="'Arial Black','Helvetica Neue',Impact,sans-serif" font-weight="900" font-size="88" letter-spacing="-4" fill="#111111" textLength="250" lengthAdjust="spacingAndGlyphs">BAGEL</text><g transform="rotate(-5 200 140)"><rect x="70" y="100" width="275" height="70" fill="#7a4cf5"/><text x="207" y="157" text-anchor="middle" font-family="'Arial Black','Helvetica Neue',Impact,sans-serif" font-weight="900" font-size="56" letter-spacing="-2" fill="#ffffff" textLength="250" lengthAdjust="spacingAndGlyphs">BRUNCH!</text></g></svg>$svg$),
        (3, 'UW ACCE – Move for a Cause: Fitness Fundraiser', 'UW Chapter of Alliance for CancerCare Equity (ACCE-UW)', 'https://media.wat2do.io/organization-logos/282dfbc41f194237bac789b2f1e8d471.jpg', 'PAC Studio 1, 200 University Avenue West, Waterloo, ON N2L 3G1', 'Health', 12.0, 'https://media.wat2do.io/event-images/6c2beb5416d64d8195a3551005985f24.jpg', $svg$<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 160"><g font-family="'Avenir Next Condensed','Oswald','Arial Narrow',Impact,sans-serif" font-weight="800" text-anchor="middle" fill="#f4efe6" stroke="#2a2a33" stroke-width="3" paint-order="stroke"><text x="150" y="68" font-size="72" letter-spacing="1" textLength="270" lengthAdjust="spacingAndGlyphs">FITNESS</text><text x="150" y="146" font-size="72" letter-spacing="-1" textLength="290" lengthAdjust="spacingAndGlyphs">FUNDRAISER</text></g></svg>$svg$),
        (4, 'Bites & Insights', 'Association of Health Students Undergraduate Members', 'https://media.wat2do.io/organization-logos/ced9826e228249789b4db7728240b27f.jpg', 'Graduate House', 'Arts & Culture', 0.0, 'https://media.wat2do.io/event-images/c5e9ac14da2b42b89a5e220364e98227.jpg', $svg$<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 200"><text x="20" y="92" font-family="'Arial Black','Helvetica Neue',Impact,sans-serif" font-weight="900" font-size="100" letter-spacing="-4" fill="#2a95a0" textLength="230" lengthAdjust="spacingAndGlyphs">BITES</text><text x="80" y="180" font-family="'Snell Roundhand','Brush Script MT','Segoe Script',cursive" font-size="78" fill="#7fd0d8" textLength="270" lengthAdjust="spacingAndGlyphs">&amp; Insights</text></svg>$svg$),
        (5, 'Bachata And Salsa Classes', 'Mambo Club', 'https://media.wat2do.io/organization-logos/1f01e5bb6b714043bab0ed7afe44cbc9.jpg', 'Student Life Centre (SLC) Lower Atrium', 'Games & Recreation', 60.0, 'https://media.wat2do.io/event-images/a9762570c982448a98eaa267ffa31f66.jpg', $svg$<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 440 150"><text x="220" y="38" text-anchor="middle" font-family="'Brush Script MT','Marker Felt',cursive" font-style="italic" font-size="40" fill="#ffd53d" transform="rotate(-4 220 30)" textLength="150" lengthAdjust="spacingAndGlyphs">2026 Fall</text><g font-family="'Arial Black','Helvetica Neue',sans-serif" font-weight="900" text-anchor="middle" fill="#ffffff" letter-spacing="6"><text x="220" y="92" font-size="44" textLength="360" lengthAdjust="spacingAndGlyphs">BACHATA</text><text x="220" y="140" font-size="44" textLength="330" lengthAdjust="spacingAndGlyphs">&amp; SALSA</text></g></svg>$svg$),
        (6, 'Night Hike and S''mores', 'Outers Club', 'https://media.wat2do.io/organization-logos/5e748784f6d4497991ab497e2adf6959.jpg', 'CIF Parking Lot', 'Games & Recreation', NULL, 'https://media.wat2do.io/event-images/4ca091c290504d88a0364f6e548886ec.jpg', $svg$<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 190"><g font-family="'Didot','Bodoni 72','Playfair Display',Georgia,serif" font-weight="900" fill="#f3ead4" text-anchor="middle"><text x="200" y="52" font-size="50" letter-spacing="-1" textLength="300" lengthAdjust="spacingAndGlyphs">WOMEN IN</text><text x="200" y="104" font-size="50" letter-spacing="-1" textLength="380" lengthAdjust="spacingAndGlyphs">WILDERNESS</text></g><text x="200" y="160" text-anchor="middle" font-family="'Marker Felt','Chalkboard SE','Comic Sans MS',cursive" font-size="34" fill="#f99a1c" letter-spacing="2" textLength="370" lengthAdjust="spacingAndGlyphs">NIGHT HIKE &amp; S'MORES</text></svg>$svg$),
        (7, 'Women in Wilderness Walk and Bonfire', 'Women in Computer Science', 'https://media.wat2do.io/organization-logos/0cdd6f72dade483f877f535251818d7f.jpg', 'Columbia Icefield (CIF) Main Entrance', 'Games & Recreation', 0.0, 'https://media.wat2do.io/event-images/8340b7bfac594562a02c08ae3c7f72ac.jpg', $svg$<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 190"><g font-family="'Futura','Poppins','Century Gothic','Avenir Next',sans-serif" font-weight="800" font-size="62" letter-spacing="-3" fill="#ffe5ea" stroke="#d24c69" stroke-width="3" paint-order="stroke"><text x="14" y="58" textLength="280" lengthAdjust="spacingAndGlyphs">women in</text><text x="14" y="118" textLength="370" lengthAdjust="spacingAndGlyphs">wilderness</text><text x="14" y="178" textLength="372" lengthAdjust="spacingAndGlyphs">walk &amp; bonfire</text></g></svg>$svg$),
        (8, 'Brush & Bond', 'Science Society', 'https://media.wat2do.io/organization-logos/391e92799a6d43a2a988420c2b26862e.jpg', 'STC 0020', 'Arts & Culture', NULL, 'https://media.wat2do.io/event-images/54ace408a08d458588e4f2a22c2747ef.jpg', $svg$<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 210"><text x="20" y="84" font-family="'Bradley Hand','Marker Felt','Segoe Print',cursive" font-weight="700" font-size="78" fill="#aad6f7" transform="skewX(-8)" textLength="250" lengthAdjust="spacingAndGlyphs">Brush &amp;</text><text x="120" y="196" font-family="'Arial Black','Helvetica Neue',Impact,sans-serif" font-weight="900" font-size="104" letter-spacing="-3" fill="#fbf5e6" textLength="230" lengthAdjust="spacingAndGlyphs">BOND</text></svg>$svg$),
        (9, 'Blood On The Clocktower', 'Deception Board Games Club', 'https://media.wat2do.io/organization-logos/b53b3e458fc54909ac63da2946e5b6fe.jpg', 'Mathematics & Computer (MC) 4064', 'Games & Recreation', NULL, 'https://media.wat2do.io/event-images/db4a2c892a624192a4c6c323b678d4cc.jpg', $svg$<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 130"><g font-family="'Copperplate','Cinzel','Trajan Pro',Georgia,serif" font-weight="700" text-anchor="middle" fill="#ffffff" stroke="#141414" stroke-width="4" paint-order="stroke"><text x="200" y="54" font-size="50" letter-spacing="2" textLength="360" lengthAdjust="spacingAndGlyphs">BLOOD ON THE</text><text x="200" y="116" font-size="56" letter-spacing="2" textLength="384" lengthAdjust="spacingAndGlyphs">CLOCKTOWER</text></g></svg>$svg$),
        (10, 'Waterloo GeoGuessr', 'University of Waterloo Geoguessr Club (UWGG)', 'https://media.wat2do.io/organization-logos/4544c68ba6a04468b3c1cc79aa8683e6.jpg', 'Environment 3 (EV3) 4412', 'Games & Recreation', NULL, 'https://media.wat2do.io/event-images/5afc7a4717d04395a50513fbbc1e5dbe.jpg', $svg$<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 130"><text x="180" y="52" text-anchor="middle" font-family="'Avenir Next','Nunito','Segoe UI',sans-serif" font-weight="700" font-size="52" fill="#ffffff" textLength="230" lengthAdjust="spacingAndGlyphs">Waterloo</text><text x="180" y="118" text-anchor="middle" font-family="'Avenir Next','Nunito','Segoe UI',sans-serif" font-weight="800" font-size="54" letter-spacing="1" fill="#e6343a" stroke="#ffffff" stroke-width="5" paint-order="stroke" textLength="330" lengthAdjust="spacingAndGlyphs">GEOGUESSR</text></svg>$svg$),
        (11, 'Improv UW Drop-in Jams', 'Improv Club, UW', 'https://media.wat2do.io/organization-logos/3fedeb757896430c8613289e470b5a34.jpg', 'Arts Lecture Hall (AL) 113', 'Arts & Culture', NULL, 'https://media.wat2do.io/event-images/fc66f921536e41a78a3e97e2a938b35c.jpg', $svg$<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 140"><g font-family="Impact,'Haettenschweiler','Arial Narrow Bold',sans-serif" font-size="110" text-anchor="middle" letter-spacing="2"><text x="206" y="124" fill="#46c2ff" textLength="380" lengthAdjust="spacingAndGlyphs">IMPROV UW</text><text x="204" y="118" fill="#ff5fa8" textLength="380" lengthAdjust="spacingAndGlyphs">IMPROV UW</text><text x="202" y="112" fill="#ffd23f" textLength="380" lengthAdjust="spacingAndGlyphs">IMPROV UW</text><text x="200" y="104" fill="#ffffff" stroke="#151515" stroke-width="3" paint-order="stroke" textLength="380" lengthAdjust="spacingAndGlyphs">IMPROV UW</text></g></svg>$svg$),
        (12, 'Mental Health in Aviation', 'Aviation Society', 'https://media.wat2do.io/organization-logos/6c53667956a748478dd5946b30cf11ac.jpg', 'STC 0040', 'Health', NULL, 'https://media.wat2do.io/event-images/260af6a2f4d44c07b38b8fcefa1b9f18.jpg', $svg$<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 150"><g font-family="Impact,'Avenir Next Condensed','Arial Narrow Bold',sans-serif" text-anchor="middle" fill="#ffffff"><text x="200" y="64" font-size="70" letter-spacing="-1" textLength="384" lengthAdjust="spacingAndGlyphs">MENTAL HEALTH</text><text x="200" y="136" font-size="70" letter-spacing="-1" textLength="320" lengthAdjust="spacingAndGlyphs">IN AVIATION</text></g></svg>$svg$)
), school AS (
    SELECT id, timezone FROM public.schools WHERE slug = 'uwaterloo'
), new_clubs AS (
    INSERT INTO public.clubs (club_name, categories, logo_url, school_id, status)
    SELECT real_seed.club_name, jsonb_build_array(real_seed.category), real_seed.logo_url, school.id, 'approved'
    FROM real_seed CROSS JOIN school
    WHERE NOT EXISTS (
        SELECT 1 FROM public.clubs club WHERE club.school_id = school.id AND club.club_name = real_seed.club_name
    )
    RETURNING id, club_name
), prepared AS (
    SELECT real_seed.*, school.id AS school_id, school.timezone,
        format('https://wat2do.local/seed/real/%s', real_seed.ordinal) AS source_url,
        date_trunc('day', now() AT TIME ZONE school.timezone)
            + make_interval(days => real_seed.ordinal, hours => 18) AS local_start,
        coalesce(
            (SELECT id FROM new_clubs WHERE new_clubs.club_name = real_seed.club_name),
            (SELECT id FROM public.clubs club
             WHERE club.school_id = school.id AND club.club_name = real_seed.club_name ORDER BY id LIMIT 1)
        ) AS club_id
    FROM real_seed CROSS JOIN school
), inserted AS (
    INSERT INTO public.events (
        title, description, location, price, source_image_url, title_svg, school_id, source_url,
        category, club, club_id, added_at, ingestion_source
    )
    SELECT title, 'A real Waterloo event copied from production for the local featured row.',
        location, price, poster, title_svg, school_id, source_url, category, club_name, club_id,
        now() - make_interval(hours => ordinal), 'seed'
    FROM prepared
    WHERE NOT EXISTS (SELECT 1 FROM public.events e WHERE e.source_url = prepared.source_url)
    RETURNING id, source_url
), resolved AS (
    SELECT id, source_url FROM inserted
    UNION ALL
    SELECT e.id, e.source_url FROM public.events e JOIN prepared p USING (source_url)
)
INSERT INTO public.event_dates (event_id, dtstart_utc, dtend_utc, tz)
SELECT r.id,
    p.local_start AT TIME ZONE p.timezone,
    (p.local_start + interval '2 hours') AT TIME ZONE p.timezone,
    p.timezone
FROM resolved r JOIN prepared p USING (source_url)
WHERE NOT EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = r.id);

-- Wat2Do posted them in one carousel, which is what makes an event featured.
WITH carousel AS (
    INSERT INTO public.instagram_publish_batches (
        account_key, instagram_user_id, school_id, local_date,
        window_start, window_end, status, caption, published_at
    )
    SELECT school.slug, 'local-seed-not-a-meta-account', school.id,
        (now() AT TIME ZONE school.timezone)::date - 20,
        now() - interval '21 days', now() - interval '20 days',
        'published', 'Real Waterloo events for the local featured row', now() - interval '20 days'
    FROM public.schools school
    WHERE school.slug = 'uwaterloo'
    ON CONFLICT (account_key, local_date, batch_kind) DO NOTHING
    RETURNING id, account_key, school_id, published_at
)
INSERT INTO public.instagram_publish_items (batch_id, account_key, event_id, position, published_at)
SELECT carousel.id, carousel.account_key, event.id,
    row_number() OVER (ORDER BY event.id)::integer, carousel.published_at
FROM carousel
JOIN public.events event ON event.school_id = carousel.school_id
WHERE event.source_url LIKE 'https://wat2do.local/seed/real/%';
-- END real Waterloo events.

-- Paid, unpaid, and unspecified roles exercise filters without guessing from text.
INSERT INTO public.positions (
    club_id, school_id, title, description, position_type,
    is_paid, compensation, source_url, ingestion_source, deadline_date
)
SELECT club.id, club.school_id, role.title,
    'Help organize campus activities and support the club team.', role.position_type,
    role.is_paid, role.compensation, role.source_url, 'seed', current_date + 30
FROM public.clubs club
CROSS JOIN (VALUES
    ('Paid Program Assistant', 'staff', true, '$20/hour', 'https://example.com/positions/paid'),
    ('Volunteer Coordinator', 'volunteer', false, 'Unpaid', 'https://example.com/positions/unpaid'),
    ('Design Lead', 'committee', NULL, NULL, 'https://example.com/positions/unknown')
) AS role(title, position_type, is_paid, compensation, source_url)
WHERE club.club_name = 'UW Board Games Club'
ON CONFLICT DO NOTHING;

-- Enough Waterloo roles to exercise scrolling and position-type/paid filters.
INSERT INTO public.positions (
    club_id, school_id, title, description, position_type, is_paid,
    compensation, location, source_url, ingestion_source, deadline_date
)
SELECT club.id, club.school_id,
    format('Waterloo Demo %s - %s', slot,
        (ARRAY['Program Assistant', 'Outreach Coordinator', 'Design Lead', 'Research Intern'])[1 + (slot - 1) % 4]),
    'Synthetic local position for testing sticky listing controls, scrolling, search, and filters.',
    (ARRAY['staff', 'volunteer', 'committee', 'internship'])[1 + (slot - 1) % 4],
    slot % 2 = 0,
    CASE WHEN slot % 2 = 0 THEN '$20/hour' ELSE 'Unpaid' END,
    'University of Waterloo',
    format('https://wat2do.local/seed/positions/waterloo/%s', slot),
    'seed', current_date + 30
FROM public.clubs club
CROSS JOIN generate_series(1, 40) AS slot
WHERE club.club_name = 'UW Board Games Club'
  AND club.school_id = (SELECT id FROM public.schools WHERE slug = 'uwaterloo')
  AND NOT EXISTS (
      SELECT 1 FROM public.positions existing
      WHERE existing.source_url = format('https://wat2do.local/seed/positions/waterloo/%s', slot)
  )
ON CONFLICT DO NOTHING;

INSERT INTO public.position_submissions (id, school_id, submitted_by_email, position_data)
SELECT '00000000-0000-4000-9000-000000000001'::uuid, club.school_id, 'submitter@example.com',
    jsonb_build_object('club_id', club.id, 'title', 'Pending Outreach Lead',
        'description', 'Coordinate outreach activities for the club.', 'position_type', 'executive',
        'is_paid', false, 'source_url', 'https://example.com/positions/pending')
FROM public.clubs club
WHERE club.club_name = 'UW Board Games Club'
ON CONFLICT DO NOTHING;

-- Local Instagram review fixtures. Only newly created batches receive items,
-- so rerunning this seed preserves carousel edits made through the admin UI.
-- The deliberately fake Instagram ID cannot match real publishing credentials.
WITH scenarios(day_offset, status, error_message) AS (
    VALUES
        (0, 'ready_for_review', NULL::text),
        (1, 'ready_for_review', NULL::text),
        (2, 'failed',
            'Simulated local failure: Instagram session expired. No publishing was attempted.')
), new_batches AS (
    INSERT INTO public.instagram_publish_batches (
        account_key, instagram_user_id, school_id, local_date,
        window_start, window_end, status, caption, caption_intro, cover_body,
        error_message, browser_delivery_generation, browser_delivery_sources
    )
    SELECT school.slug, 'local-seed-not-a-meta-account', school.id,
        (now() AT TIME ZONE school.timezone)::date - scenario.day_offset,
        now() - make_interval(days => scenario.day_offset + 1),
        now() - make_interval(days => scenario.day_offset),
        scenario.status,
        CASE WHEN school.slug = 'ulaval' THEN 'Aperçu local des événements à ULaval' ELSE intro.value END,
        CASE WHEN school.slug = 'ulaval' THEN 'Aperçu local des événements à ULaval' ELSE intro.value END,
        '', scenario.error_message, NULL, NULL
    FROM public.schools school
    CROSS JOIN scenarios scenario
    CROSS JOIN (VALUES ('Fresh events at uwaterloo, added to Wat2Do in the last 24 hours 👀')) AS intro(value)
    WHERE school.slug IN ('uwaterloo', 'ulaval')
      AND (school.slug = 'uwaterloo' OR scenario.day_offset = 0)
    ON CONFLICT (account_key, local_date, batch_kind) DO NOTHING
    RETURNING id, account_key, school_id
), candidates AS (
    SELECT event.id, event.school_id,
        row_number() OVER (PARTITION BY event.school_id ORDER BY min(occurrence.dtstart_utc), event.id) AS position
    FROM public.events event
    JOIN public.event_dates occurrence ON occurrence.event_id = event.id
    WHERE event.source_url LIKE 'https://wat2do.local/seed/hourly/%'
      AND event.school_id IN (SELECT id FROM public.schools WHERE slug IN ('uwaterloo', 'ulaval'))
      AND occurrence.dtstart_utc > now()
      AND coalesce(event.source_image_url, '') <> ''
    GROUP BY event.id, event.school_id
)
INSERT INTO public.instagram_publish_items (batch_id, account_key, event_id, position)
SELECT batch.id, batch.account_key, event.id, event.position::integer
FROM new_batches batch
JOIN candidates event ON event.school_id = batch.school_id
WHERE event.position <= 6;

-- Refresh an expired local Laval preview without replacing carousel edits.
WITH expired_batches AS (
    SELECT batch.id, batch.account_key, batch.school_id,
        coalesce((SELECT max(position) FROM public.instagram_publish_items WHERE batch_id = batch.id), 0) AS last_position
    FROM public.instagram_publish_batches batch
    JOIN public.schools school ON school.id = batch.school_id
    WHERE batch.account_key = 'ulaval'
      AND batch.instagram_user_id = 'local-seed-not-a-meta-account'
      AND batch.status = 'ready_for_review'
      AND batch.local_date = (now() AT TIME ZONE school.timezone)::date
      AND NOT EXISTS (
          SELECT 1 FROM public.instagram_publish_items item
          JOIN public.events event ON event.id = item.event_id
          JOIN public.event_dates occurrence ON occurrence.event_id = event.id
          WHERE item.batch_id = batch.id
            AND nullif(trim(event.source_image_url), '') IS NOT NULL
            AND coalesce(occurrence.dtend_utc, occurrence.dtstart_utc) > now()
      )
)
INSERT INTO public.instagram_publish_items (batch_id, account_key, event_id, position)
SELECT batch.id, batch.account_key, candidate.id,
    batch.last_position + row_number() OVER (PARTITION BY batch.id ORDER BY candidate.starts_at, candidate.id)::integer
FROM expired_batches batch
CROSS JOIN LATERAL (
    SELECT event.id, min(occurrence.dtstart_utc) AS starts_at
    FROM public.events event
    JOIN public.event_dates occurrence ON occurrence.event_id = event.id
    WHERE event.school_id = batch.school_id
      AND event.source_url LIKE 'https://wat2do.local/seed/hourly/ulaval/%'
      AND nullif(trim(event.source_image_url), '') IS NOT NULL
      AND occurrence.dtstart_utc > now()
      AND NOT EXISTS (
          SELECT 1 FROM public.instagram_publish_items item
          WHERE item.batch_id = batch.id AND item.event_id = event.id
      )
    GROUP BY event.id
    ORDER BY starts_at, event.id
    LIMIT 6
) candidate;

-- WAT-278: intentionally incorrect occurrence timezone must not override school time.
WITH prepared AS (
    SELECT school.id AS school_id, school.timezone,
        (now() AT TIME ZONE school.timezone)::date + 1 + fixture.start_time AS local_start,
        fixture.title,
        format('https://wat2do.local/seed/instagram-timezone/%s/%s',
            (now() AT TIME ZONE school.timezone)::date, fixture.slug) AS source_url
    FROM public.schools school
    CROSS JOIN (VALUES
        ('evening', time '18:00', 'WAT-278 - Edmonton 6 PM'),
        ('late-night', time '23:30', 'WAT-278 - Edmonton 11:30 PM (same day)')
    ) AS fixture(slug, start_time, title)
    WHERE school.slug = 'ualberta'
), inserted AS (
    INSERT INTO public.events (
        title, description, location, price, food, registration,
        source_image_url, school_id, source_url, category, club, added_at, ingestion_source
    )
    SELECT title,
        'WAT-278 regression fixture: Instagram output must use Edmonton school time, despite the deliberately incorrect Toronto occurrence timezone.',
        'University of Alberta', 0, '[]'::jsonb, false,
        'https://picsum.photos/seed/wat2do-timezone/1200/630',
        school_id, source_url, 'Games & Recreation', 'Local timezone test', now(), 'seed'
    FROM prepared
    WHERE NOT EXISTS (SELECT 1 FROM public.events e WHERE e.source_url = prepared.source_url)
    RETURNING id, source_url
), resolved AS (
    SELECT id, source_url FROM inserted
    UNION ALL
    SELECT e.id, e.source_url FROM public.events e JOIN prepared p USING (source_url)
)
INSERT INTO public.event_dates (event_id, dtstart_utc, dtend_utc, tz)
SELECT r.id, p.local_start AT TIME ZONE p.timezone,
    (p.local_start + interval '30 minutes') AT TIME ZONE p.timezone, 'America/Toronto'
FROM resolved r JOIN prepared p USING (source_url)
WHERE NOT EXISTS (SELECT 1 FROM public.event_dates d WHERE d.event_id = r.id);

WITH new_batches AS (
    INSERT INTO public.instagram_publish_batches (
        account_key, instagram_user_id, school_id, local_date,
        window_start, window_end, status, caption, caption_intro, cover_body,
        browser_delivery_generation, browser_delivery_sources
    )
    SELECT school.slug, 'local-seed-not-a-meta-account', school.id,
        (now() AT TIME ZONE school.timezone)::date,
        now() - interval '1 day', now(), 'ready_for_review',
        'WAT-278 timezone regression', 'WAT-278 timezone regression',
        'Both events should show Edmonton time: 6 PM and 11:30 PM on the same day.', NULL, NULL
    FROM public.schools school
    WHERE school.slug = 'ualberta'
    ON CONFLICT (account_key, local_date, batch_kind) DO NOTHING
    RETURNING id, account_key, school_id, local_date
)
INSERT INTO public.instagram_publish_items (batch_id, account_key, event_id, position)
SELECT batch.id, batch.account_key, event.id,
    row_number() OVER (PARTITION BY batch.id ORDER BY occurrence.dtstart_utc, event.id)::integer
FROM new_batches batch
JOIN public.events event ON event.school_id = batch.school_id
JOIN public.event_dates occurrence ON occurrence.event_id = event.id
WHERE event.source_url LIKE format('https://wat2do.local/seed/instagram-timezone/%s/%%', batch.local_date);

ANALYZE public.clubs;
-- Multi-school moderation fixtures. Stable IDs preserve review decisions on reruns.
-- These synthetic users have no auth account and cannot sign in.
DO $$
BEGIN
CREATE TEMP TABLE moderation_seed ON COMMIT DROP AS
SELECT s.id AS school_id, s.slug, s.timezone, slot,
    md5('wat2do-local-moderation-user-' || s.slug || '-' || slot)::uuid AS user_id,
    format('moderation-%s-%s@example.invalid', s.slug, slot) AS email
FROM public.schools s
CROSS JOIN generate_series(1, 2) AS slot
WHERE s.slug IN ('uwaterloo', 'ualberta', 'ulaval');

INSERT INTO public.users (id, auth_id, email, full_name, school_id)
SELECT user_id, user_id::text, email,
    format('Demo %s Submitter %s', slug, slot), school_id
FROM moderation_seed
ON CONFLICT DO NOTHING;

-- Slot 2 submissions leave the optional submitter email blank.
INSERT INTO public.clubs (
    club_name, school_id, categories, club_type, status, created_by, submitted_by_email, submitted, club_page
)
SELECT format('Demo %s %s Club %s', fixture.slug, kind.label, fixture.slot),
    fixture.school_id, '["Games & Recreation"]'::jsonb, 'independent',
    kind.status, CASE WHEN kind.status = 'pending' THEN fixture.user_id END,
    CASE WHEN fixture.slot = 1 THEN fixture.email END, true,
    format('https://example.invalid/moderation/%s/%s/%s', fixture.slug, kind.label, fixture.slot)
FROM moderation_seed fixture
CROSS JOIN (VALUES ('Submission', 'pending'), ('Claim', 'approved')) AS kind(label, status)
WHERE NOT EXISTS (
    SELECT 1 FROM public.clubs c
    WHERE c.school_id = fixture.school_id
      AND c.club_name = format('Demo %s %s Club %s', fixture.slug, kind.label, fixture.slot)
);

-- Directory fixtures remain visible as clubs but are excluded from submission review.
INSERT INTO public.clubs (
    club_name, school_id, categories, club_type, status, submitted_by_email
)
SELECT format('Demo %s Directory %s Club', fixture.slug, kind.label),
    fixture.school_id, '["Games & Recreation"]'::jsonb, 'independent', 'approved', kind.email
FROM moderation_seed fixture
CROSS JOIN (VALUES ('Missing email', NULL::text), ('Blank email', '   ')) AS kind(label, email)
WHERE fixture.slot = 1 AND NOT EXISTS (
    SELECT 1 FROM public.clubs c
    WHERE c.school_id = fixture.school_id
      AND c.club_name = format('Demo %s Directory %s Club', fixture.slug, kind.label)
);

INSERT INTO public.club_claims (id, club_id, user_id, executive_role, proof_url, created_at)
SELECT md5('wat2do-local-claim-' || fixture.slug || '-' || fixture.slot)::uuid,
    club.id, fixture.user_id,
    CASE WHEN fixture.slot = 1 THEN 'President' ELSE 'Events Coordinator' END,
    format('https://example.invalid/moderation/%s/claim-proof/%s', fixture.slug, fixture.slot),
    now() - make_interval(mins => fixture.slot * 3)
FROM moderation_seed fixture
JOIN public.clubs club ON club.school_id = fixture.school_id
    AND club.club_name = format('Demo %s Claim Club %s', fixture.slug, fixture.slot)
ON CONFLICT DO NOTHING;

INSERT INTO public.event_submissions (id, user_id, school_id, submitted_by_email, event_data, submitted_at)
SELECT md5('wat2do-local-event-submission-' || fixture.slug || '-' || fixture.slot)::uuid,
    fixture.user_id, fixture.school_id, fixture.email,
    jsonb_build_object(
        'title', format('Demo %s Event Submission %s', fixture.slug, fixture.slot),
        'description', 'Synthetic local submission for testing cross-school moderation.',
        'location', format('%s Student Centre', fixture.slug),
        'map_location', format('%s Student Centre', fixture.slug),
        'club_id', club.id,
        'category', 'Games & Recreation',
        'price', 0,
        'source_url', format('https://example.invalid/moderation/%s/event/%s', fixture.slug, fixture.slot),
        'source_image_url', format('https://picsum.photos/seed/moderation-%s-%s/1080/1350', fixture.slug, fixture.slot),
        'occurrences', jsonb_build_array(jsonb_build_object(
            'dtstart_utc', now() + make_interval(days => fixture.slot + 7),
            'dtend_utc', now() + make_interval(days => fixture.slot + 7, hours => 2),
            'tz', fixture.timezone
        ))
    ), now() - make_interval(mins => fixture.slot * 2)
FROM moderation_seed fixture
JOIN public.clubs club ON club.school_id = fixture.school_id
    AND club.club_name = format('Demo %s Claim Club %s', fixture.slug, fixture.slot)
ON CONFLICT DO NOTHING;

INSERT INTO public.reported_events (id, event_id, user_id, reason, status, reported_at, resolved_at)
SELECT md5('wat2do-local-event-report-' || fixture.slug || '-' || fixture.slot)::uuid,
    event.id, fixture.user_id,
    format('Demo %s report %s: please verify the event location.', fixture.slug, fixture.slot),
    CASE WHEN fixture.slot = 1 THEN 'pending' ELSE 'resolved' END,
    now() - make_interval(mins => fixture.slot * 2),
    CASE WHEN fixture.slot = 2 THEN now() END
FROM moderation_seed fixture
JOIN LATERAL (
    SELECT id FROM public.events
    WHERE school_id = fixture.school_id AND source_url LIKE 'https://wat2do.local/seed/%'
    ORDER BY id OFFSET fixture.slot - 1 LIMIT 1
) event ON true
ON CONFLICT DO NOTHING;
END;
$$;

ANALYZE public.events;
-- Do not fabricate notification consent for seeded users.
-- Missing morning-email preferences resolve to disabled; evidence is recorded
-- only when a user saves an explicit preference or follows an unsubscribe link.
ANALYZE public.event_dates;
ANALYZE public.positions;

-- A pending local nomination exercises Sponsors independently of contact email.
INSERT INTO public.sponsor_submissions (id, school_id, business_name, email, message)
SELECT '77777777-7777-4777-8777-777777777771', id, 'Campus Corner Cafe',
       'student@example.com', 'A nearby cafe needs student support during road construction.'
FROM public.schools WHERE slug = 'uwaterloo'
ON CONFLICT (id) DO NOTHING;

-- Local examples for the admin Competitor pain points page, one per audience.
INSERT INTO public.competitor_pain_points
    (id, competitor, source, url, author, quote, pain_point, audience, posted_at, status)
VALUES
    ('88888888-8888-4888-8888-888888888881', 'eventbrite', 'reddit',
     'https://www.reddit.com/r/example/comments/seed1/', 'club_treasurer',
     'Eventbrite took a fee from every free RSVP for our club social.',
     'Fees on free club events', 'organizer', now() - interval '1 day', 'new'),
    ('88888888-8888-4888-8888-888888888882', 'meetup', 'app_store',
     'https://apps.apple.com/ca/app/meetup/id375990038?see-all=reviews#seed2', 'firstyear22',
     'Nothing near campus shows up, just paid groups miles away.',
     'No relevant campus events nearby', 'attendee', now() - interval '2 days', 'seen'),
    ('88888888-8888-4888-8888-888888888883', 'fable', 'x',
     'https://x.com/example/status/1888888888888888883', 'someone',
     'The app keeps logging me out.', 'Unreliable login', 'other', NULL, 'dismissed')
ON CONFLICT (id) DO NOTHING;

-- Local examples for the admin feature backlog: one open feature and one built.
INSERT INTO public.competitor_pain_point_features
    (key, title, problem, change, audience, status, demand, pain, fit, edge, ease,
     rationale, competitors, complaint_urls, report_count, first_seen, last_seen)
VALUES
    ('free-for-clubs', 'Say clearly that wat2do is free for clubs',
     'Clubs pay ticketing fees even on free events.',
     'Add a free-forever line to the club sign-up and ticketing pages.',
     'organizer', 'open', 4, 4, 5, 3, 5,
     'Fees come up for Eventbrite every week, and the change is one line of copy.',
     '["Eventbrite"]', '["https://www.reddit.com/r/example/comments/seed1/"]',
     2, current_date - 6, current_date - 1),
    ('campus-only-events', 'Show only events on or near campus',
     'Students see paid events far from campus.',
     'Default every list to the student''s own school.',
     'attendee', 'built', 3, 3, 5, 4, 2,
     'wat2do already scopes every list to one school.',
     '["Meetup"]', '["https://apps.apple.com/ca/app/meetup/id375990038?see-all=reviews#seed2"]',
     1, current_date - 2, current_date - 2)
ON CONFLICT (key) DO NOTHING;

-- Local example for the admin Outreach page: one unclaimed club with its email and pitch.
INSERT INTO public.outreach_leads
    (id, club_id, email, email_source_url, email_found_by, found_at, status, claim_token,
     pitch_fit, pitch_reason, pitch_script, pitch_email_subject, pitch_email_body, pitched_at)
SELECT
    '99999999-9999-4999-8999-999999999992', id, 'boardgames@example.com',
    'https://example.com/clubs/board-games', 'club_page', now(), 'new',
    '99999999-9999-4999-8999-999999999993', true,
    'Open board game nights with snacks, the kind of night students drop into.',
    'POV: your next game night is packed and you don''t recognize half the room. I''m Tony, and I run Wat2Do.',
    'Your game nights, on Wat2Do',
    E'Hi Board Games Club team,\n\nI made you a short video.\n\nThe payout terms:\n{{payout_terms_url}}\n\nClaim your page: {{claim_url}}\n\nTony',
    now()
FROM public.clubs WHERE club_name = 'UW Board Games Club'
ORDER BY id LIMIT 1
ON CONFLICT (id) DO NOTHING;

-- Local example for the admin Campus partners page: Waterloo's clubs office, with
-- one claim sent from its co-branded page (/partners/wusa-clubs) waiting for review.
INSERT INTO public.campus_partners (id, school_id, slug, name, kind, report_token)
SELECT '99999999-9999-4999-8999-999999999994', id, 'wusa-clubs', 'WUSA Clubs', 'clubs_office',
    '99999999-9999-4999-8999-999999999995'
FROM public.schools WHERE slug = 'uwaterloo'
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.club_claims (id, club_id, user_id, executive_role, partner_id)
SELECT md5('wat2do-local-partner-claim-uwaterloo')::uuid, id,
    md5('wat2do-local-moderation-user-uwaterloo-1')::uuid, 'President',
    '99999999-9999-4999-8999-999999999994'
FROM public.clubs WHERE club_name = 'UW Board Games Club'
ORDER BY id LIMIT 1
ON CONFLICT (id) DO NOTHING;

COMMIT;

-- Give seeded draft carousels a safe, non-time-sensitive example sticker.
UPDATE public.instagram_publish_batches AS batch
SET sticker_selections = (
    SELECT coalesce(jsonb_object_agg(item.event_id::text, '["campus-pick"]'::jsonb), '{}'::jsonb)
    FROM public.instagram_publish_items AS item WHERE item.batch_id = batch.id
)
WHERE batch.status = 'ready_for_review' AND batch.sticker_selections = '{}'::jsonb;

-- position_interactions is intentionally empty: seeded position click counts start at zero.

-- Shared-club seed fixtures reuse two existing Waterloo clubs.
UPDATE public.events AS event SET cohost_club_ids = ARRAY[cohost.id]
FROM public.clubs AS owner, public.clubs AS cohost
WHERE event.club_id = owner.id AND owner.club_name = 'UW Board Games Club'
  AND cohost.club_name = 'UW Computer Science Club' AND cohost.school_id = owner.school_id;
UPDATE public.positions AS position SET cohost_club_ids = ARRAY[cohost.id]
FROM public.clubs AS owner, public.clubs AS cohost
WHERE position.club_id = owner.id AND owner.club_name = 'UW Board Games Club'
  AND cohost.club_name = 'UW Computer Science Club' AND cohost.school_id = owner.school_id;

-- Explicit editorial and competition examples for discovery filters.
UPDATE public.events SET featured = true, competition = true
WHERE id = (SELECT id FROM public.events WHERE ingestion_source = 'seed' AND title LIKE '%Board Games%' ORDER BY id LIMIT 1);

-- Songs the Mac's emulator job tries, in random order, on newly published carousels;
-- an Asian or K-pop song plays only at the controlbox's asian_song_schools.
INSERT INTO public.instagram_songs (query, asian_campuses_only)
VALUES
    ('the weeknd after hours', false),
    ('dua lipa houdini', false),
    ('sabrina carpenter espresso', false),
    ('bts spring day', true)
ON CONFLICT DO NOTHING;

-- Accounts the uwaterloo account might follow, in each state the admin review shows.
INSERT INTO public.instagram_follow_candidates (
    school_id, handle, name, source, found_via, status, read_status, followers_count,
    last_posted_at, score, verdict, reason, scored_at
)
SELECT school.id, seed.handle, seed.name, 'crawl', ARRAY['uwmsa'], seed.status, seed.read_status,
    seed.followers_count, now() - make_interval(days => seed.days_ago),
    seed.score, seed.verdict, seed.reason, now()
FROM public.schools school
CROSS JOIN (VALUES
    ('uwboardgames', 'UW Board Games Club', 'pending', 'ok', 840, 3,
        88, 'approve', 'Weekly board game nights for Waterloo students'),
    ('uw.pottery', 'Pottery at UW', 'pending', 'ok', 210, 40,
        55, 'review', 'Workshops posted, but only a few this term'),
    ('waterloo.memes', 'Waterloo Memes', 'rejected', 'ok', 9200, 1,
        12, 'reject', 'Meme page, not a club')
) AS seed(handle, name, status, read_status, followers_count, days_ago, score, verdict, reason)
WHERE school.slug = 'uwaterloo'
ON CONFLICT (school_id, handle) DO NOTHING;

-- An account the crawl found and the uwaterloo account followed a few hours ago, with the
-- posts the scorer read, for the admin Clubs page's Automated follows tab.
INSERT INTO public.instagram_follow_candidates (
    school_id, handle, name, source, found_via, status, read_status, followers_count,
    last_posted_at, score, verdict, reason, scored_at, followed_at, recent_posts
)
SELECT school.id, 'uwcubing', 'UW Cubing Club', 'crawl', ARRAY['uwmsa', 'uwboardgames'],
    'followed', 'ok', 512, now() - interval '2 days', 92, 'approve',
    'Weekly speedcubing meetups and termly competitions on campus', now() - interval '1 day',
    now() - interval '3 hours',
    jsonb_build_array(
        jsonb_build_object('url', 'https://www.instagram.com/p/uwcubing1/',
            'posted_at', now() - interval '2 days',
            'caption', 'Fall cubing open this Saturday in the SLC Great Hall', 'image', null),
        jsonb_build_object('url', 'https://www.instagram.com/p/uwcubing2/',
            'posted_at', now() - interval '9 days',
            'caption', 'Weekly meetup moved to MC 2034', 'image', null)
    )
FROM public.schools school
WHERE school.slug = 'uwaterloo'
ON CONFLICT (school_id, handle) DO NOTHING;

-- A club the school's official club directory lists, waiting to be scored.
INSERT INTO public.instagram_follow_candidates (school_id, handle, name, source, found_via, status)
SELECT school.id, 'uwcheeseclub', 'Cheese Club', 'directory', ARRAY['WUSA Clubs'], 'pending'
FROM public.schools school
WHERE school.slug = 'uwaterloo'
ON CONFLICT (school_id, handle) DO NOTHING;

-- The existing ULaval draft exercises review before an Instagram account is connected.
UPDATE public.instagram_publish_batches
SET instagram_user_id = NULL
WHERE account_key = 'ulaval' AND status = 'ready_for_review';

-- Seeded venues are plain building names; their map locations name the campus
-- and city the way the ingestion agent writes them, so the map can place them.
UPDATE public.events AS event
SET map_location = format('%s, %s, %s', event.location, school.name, school.city)
FROM public.schools AS school
WHERE school.id = event.school_id
  AND (event.map_location IS NULL OR event.map_location = event.location);

-- Free QR tickets on a few upcoming club events, so the ticket card, the
-- club's desk and the door scanner have something to show locally.
INSERT INTO public.event_ticketing (event_id)
SELECT event.id
FROM public.events AS event
WHERE event.ingestion_source = 'seed'
  AND event.club_id IS NOT NULL
  AND NOT event.cancelled
  AND EXISTS (
      SELECT 1 FROM public.event_dates AS event_date
      WHERE event_date.event_id = event.id AND event_date.dtstart_utc > now()
  )
ORDER BY event.id
LIMIT 3
ON CONFLICT (event_id) DO NOTHING;

-- Every date of those events has tickets.
INSERT INTO public.event_ticketing_dates (event_id, event_date_id)
SELECT event_date.event_id, event_date.id
FROM public.event_dates AS event_date
JOIN public.event_ticketing AS ticketing ON ticketing.event_id = event_date.event_id
ON CONFLICT (event_date_id) DO NOTHING;

-- Their tickets go on sale in two free releases: 40 per date on sale now,
-- and 20 more from two days on.
INSERT INTO public.event_ticket_releases (event_id, on_sale_at, quantity, price_cents)
SELECT ticketing.event_id, release.on_sale_at, release.quantity, 0
FROM public.event_ticketing AS ticketing
CROSS JOIN (VALUES (now() - interval '1 day', 40), (now() + interval '2 days', 20))
  AS release (on_sale_at, quantity)
WHERE NOT EXISTS (
    SELECT 1 FROM public.event_ticket_releases AS existing
    WHERE existing.event_id = ticketing.event_id
);
