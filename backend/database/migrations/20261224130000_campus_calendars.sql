-- The campuses' own calendars, read since 20261224073000 can say so (Tony, 2026-12-23):
-- 27 athletics schedules, 51 calendars of universities, faculties, museums, theatres
-- and recreation centres, and the 11 main calendars wat2do read for clubs already.
-- Each was looked at on 2026-12-23, and on 2026-12-24 its site's robots.txt let every
-- reader in.
-- What they bring is a preview until its school's campus events are open.

-- The organizations that host what they bring and that wat2do had no row for, known to
-- nobody else until their school opens. Several clubs carry their university's name by
-- mistake, so only a campus organization of the same name counts as the same one.
INSERT INTO public.clubs (club_name, categories, club_page, school_id, organizer_kind, status)
SELECT v.name, jsonb_build_array(v.category), v.page, school.id, 'campus', 'preview'
FROM (VALUES
    ('berkeley', 'Cal Athletics', 'Sports & Fitness', 'https://calbears.com/'),
    ('kennesaw', 'Kennesaw State Owls Athletics', 'Sports & Fitness', 'https://ksuowls.com/'),
    ('nyu', 'NYU Athletics', 'Sports & Fitness', 'https://gonyuathletics.com/'),
    ('mcmaster', 'McMaster Marauders', 'Sports & Fitness', 'https://marauders.ca/'),
    ('yorku', 'York Lions Athletics', 'Sports & Fitness', 'https://yorkulions.ca/'),
    ('berkeley', 'Cal Recreational Sports', 'Sports & Fitness', 'https://recwell.berkeley.edu/'),
    ('concordia', 'Concordia Faculty of Fine Arts', 'Arts & Culture', 'https://www.concordia.ca/finearts.html'),
    ('guelph', 'Art Gallery of Guelph', 'Arts & Culture', 'https://artgalleryofguelph.ca/'),
    ('mit', 'MIT List Visual Arts Center', 'Arts & Culture', 'https://listart.mit.edu/'),
    ('tmu', 'The Image Centre', 'Arts & Culture', 'https://theimagecentre.ca/'),
    ('ucf', 'University of Central Florida', 'Academics & Science', 'https://www.ucf.edu/'),
    ('ucf', 'Addition Financial Arena', 'Arts & Culture', 'https://www.additionfiarena.com/'),
    ('umich', 'University Musical Society', 'Arts & Culture', 'https://ums.org/'),
    ('utm', 'University of Toronto Mississauga', 'Academics & Science', 'https://www.utm.utoronto.ca/'),
    ('utm', 'UTM Recreation, Athletics & Wellness', 'Sports & Fitness', 'https://www.utm.utoronto.ca/athletics/'),
    ('utm', 'Theatre Erindale', 'Arts & Culture', 'https://www.utm.utoronto.ca/english-drama/theatre-erindale'),
    ('cornell', 'Cornell University', 'Academics & Science', 'https://www.cornell.edu/'),
    ('kennesaw', 'Geer College of the Arts', 'Arts & Culture', 'https://arts.kennesaw.edu/'),
    ('mun', 'Memorial University', 'Academics & Science', 'https://www.mun.ca/'),
    ('mun', 'MUN School of Music', 'Arts & Culture', 'https://www.mun.ca/music/'),
    ('ottawa', 'uOttawa Faculty of Arts', 'Arts & Culture', 'https://www.uottawa.ca/faculty-arts/'),
    ('udem', 'Université de Montréal', 'Academics & Science', 'https://www.umontreal.ca/'),
    ('upenn', 'University of Pennsylvania', 'Academics & Science', 'https://www.upenn.edu/'),
    ('upenn', 'Penn Live Arts', 'Arts & Culture', 'https://pennlivearts.org/'),
    ('upenn', 'Penn Museum', 'Arts & Culture', 'https://www.penn.museum/'),
    ('uwo', 'Western University', 'Academics & Science', 'https://www.uwo.ca/'),
    ('carleton', 'Carleton University', 'Academics & Science', 'https://carleton.ca/'),
    ('carleton', 'Carleton Student Experience Office', 'Games & Recreation', 'https://carleton.ca/seo/'),
    ('dalhousie', 'Dalhousie University', 'Academics & Science', 'https://www.dal.ca/'),
    ('dalhousie', 'Dalhousie Art Gallery', 'Arts & Culture', 'https://artgallery.dal.ca/'),
    ('nyu', 'NYU Skirball', 'Arts & Culture', 'https://nyuskirball.org/'),
    ('nyu', 'Grey Art Museum', 'Arts & Culture', 'https://greyartmuseum.nyu.edu/'),
    ('queensu', 'Queen''s University', 'Academics & Science', 'https://www.queensu.ca/'),
    ('queensu', 'Isabel Bader Centre for the Performing Arts', 'Arts & Culture', 'https://www.queensu.ca/theisabel/'),
    ('ubc', 'University of British Columbia', 'Academics & Science', 'https://www.ubc.ca/'),
    ('ubc', 'Chan Centre for the Performing Arts', 'Arts & Culture', 'https://chancentre.com/'),
    ('ubc', 'Museum of Anthropology at UBC', 'Arts & Culture', 'https://moa.ubc.ca/'),
    ('ulaval', 'Université Laval', 'Academics & Science', 'https://www.ulaval.ca/'),
    ('uqam', 'Coeur des sciences de l''UQAM', 'Academics & Science', 'https://coeurdessciences.uqam.ca/'),
    ('uqam', 'Galerie de l''UQAM', 'Arts & Culture', 'https://galerie.uqam.ca/'),
    ('utsg', 'University of Toronto Faculty of Music', 'Arts & Culture', 'https://music.utoronto.ca/'),
    ('columbia', 'Miller Theatre', 'Arts & Culture', 'https://www.millertheatre.com/'),
    ('fiu', 'FIU Career and Talent Development', 'Business', 'https://career.fiu.edu/'),
    ('fiu', 'The Wolfsonian-FIU', 'Arts & Culture', 'https://wolfsonian.org/'),
    ('sfu', 'Gibson Art Museum', 'Arts & Culture', 'https://gibson.sfu.ca/'),
    ('umanitoba', 'University of Manitoba', 'Academics & Science', 'https://umanitoba.ca/'),
    ('usask', 'USask College of Arts and Science', 'Academics & Science', 'https://artsandscience.usask.ca/'),
    ('uwaterloo', 'University of Waterloo', 'Academics & Science', 'https://uwaterloo.ca/'),
    ('uwindsor', 'University of Windsor', 'Academics & Science', 'https://www.uwindsor.ca/'),
    ('wlu', 'Wilfrid Laurier University', 'Academics & Science', 'https://www.wlu.ca/'),
    ('yorku', 'York University', 'Academics & Science', 'https://www.yorku.ca/'),
    ('tmu', 'Toronto Metropolitan University', 'Academics & Science', 'https://www.torontomu.ca/'),
    ('ottawa', 'University of Ottawa', 'Academics & Science', 'https://www.uottawa.ca/'),
    ('concordia', 'Concordia University', 'Academics & Science', 'https://www.concordia.ca/'),
    ('guelph', 'University of Guelph', 'Academics & Science', 'https://www.uoguelph.ca/'),
    ('uqam', 'UQAM', 'Academics & Science', 'https://uqam.ca/'),
    ('nyu', 'New York University', 'Academics & Science', 'https://www.nyu.edu/'),
    ('berkeley', 'UC Berkeley', 'Academics & Science', 'https://www.berkeley.edu/'),
    ('sfu', 'Simon Fraser University', 'Academics & Science', 'https://www.sfu.ca/')
) AS v (school, name, category, page)
JOIN public.schools AS school ON school.slug = v.school
WHERE NOT EXISTS (
    SELECT 1 FROM public.clubs AS club
    WHERE club.school_id = school.id AND club.organizer_kind = 'campus' AND lower(club.club_name) = lower(v.name)
);

-- `host` is the organization's Instagram handle when it has one here, else its name.
INSERT INTO public.directory_sources
    (school_id, name, url, reads, default_club, default_club_id, pages, utc_times, feed_name, home_places, notes)
SELECT school.id, v.name, v.url, v.reads, v.default_club, host.id, v.pages, v.utc_times, v.feed_name, v.home_places, v.notes
FROM (VALUES
    ('berkeley', 'Cal Athletics home games', 'https://calbears.com/calendar.ashx/calendar.ics', 'varsity', 'Cal Athletics', '', '{}'::text[], false, 'California', ARRAY['Berkeley', 'Haas Pavilion', 'Spieker', 'Edwards Stadium', 'Witter Rugby', 'Hellman'], ''),
    ('guelph', 'Gryphon Athletics home games', 'https://gryphons.ca/calendar.ashx/calendar.ics', 'varsity', 'Gryphon Athletics', 'gryphonsguelph', '{}'::text[], false, 'University of Guelph', ARRAY['Guelph'], ''),
    ('mit', 'MIT Athletics home games', 'https://mitathletics.com/calendar.ashx/calendar.ics', 'varsity', 'MIT Athletics', 'mitathletics', '{}'::text[], false, 'Massachusetts Institute of Technology', ARRAY['Cambridge, MA'], ''),
    ('tmu', 'TMU Bold home games', 'https://tmubold.ca/calendar.ashx/calendar.ics', 'varsity', 'TMU Bold', 'tmubold', '{}'::text[], false, 'TMU Athletics & Recreation', ARRAY['Mattamy'], ''),
    ('umich', 'Michigan Wolverines Athletics home games', 'https://mgoblue.com/calendar.ashx/calendar.ics', 'varsity', 'Michigan Wolverines Athletics', 'um_athletics', '{}'::text[], false, 'University of Michigan', ARRAY['Ann Arbor'], ''),
    ('uwindsor', 'Windsor Lancers home games', 'https://golancers.ca/calendar.ashx/calendar.ics', 'varsity', 'Windsor Lancers', 'windsorlancers', '{}'::text[], false, 'University of Windsor', ARRAY['Toldo', 'Adie Knox', 'Dennis Fairall', 'Windsor, ON'], ''),
    ('brocku', 'Golden Badgers home games', 'https://gobadgers.ca/calendar.ashx/calendar.ics', 'varsity', 'Golden Badgers', 'brockbadgers', '{}'::text[], false, 'Brock University', ARRAY['St. Catharines', 'Thorold'], ''),
    ('cornell', 'Cornell Sports home games', 'https://cornellbigred.com/calendar.ashx/calendar.ics', 'varsity', 'Cornell Sports', 'cornellsports', '{}'::text[], false, 'Cornell', ARRAY['Ithaca'], ''),
    ('kennesaw', 'Kennesaw State Owls Athletics home games', 'https://ksuowls.com/calendar.ashx/calendar.ics', 'varsity', 'Kennesaw State Owls Athletics', '', '{}'::text[], false, 'Kennesaw State University', ARRAY['Kennesaw', 'KSU Outdoor'], ''),
    ('ualberta', 'UAlberta Athletics home games', 'https://bearsandpandas.ca/calendar.ashx/calendar.ics', 'varsity', 'UAlberta Athletics', 'bearsandpandas', '{}'::text[], false, 'University of Alberta', ARRAY['Edmonton', 'Saville', 'Nisku'], ''),
    ('upenn', 'Penn Quakers home games', 'https://pennathletics.com/calendar.ashx/calendar.ics', 'varsity', 'Penn Quakers', 'pennathletics', '{}'::text[], false, 'University of Pennsylvania', ARRAY['Philadelphia, P', 'Palestra', 'Penn Squash', 'Sheerr', 'Tse Center', 'Franklin Field', 'Kozloff', 'Meiklejohn', 'Hecht Tennis', 'Ott Center'], ''),
    ('uwo', 'Western Mustangs home games', 'https://westernmustangs.ca/calendar.ashx/calendar.ics', 'varsity', 'Western Mustangs', 'westernmustangs', '{}'::text[], false, 'Western University', ARRAY['London, ON'], ''),
    ('mcgill', 'McGill Martlets & Redbirds home games', 'https://mcgillathletics.ca/calendar.ashx/calendar.ics', 'varsity', 'McGill Martlets & Redbirds', 'mcgillathletics', '{}'::text[], false, 'McGill University', ARRAY['Montreal', 'Montréal'], ''),
    ('nyu', 'NYU Athletics home games', 'https://gonyuathletics.com/calendar.ashx/calendar.ics', 'varsity', 'NYU Athletics', '', '{}'::text[], false, 'New York University', ARRAY['New York, NY', 'Bronx, NY', 'Brooklyn, NY'], ''),
    ('queensu', 'Queen''s Gaels home games', 'https://gogaelsgo.com/calendar.ashx/calendar.ics', 'varsity', 'Queen''s Gaels', 'queensgaels', '{}'::text[], false, 'Queens University', ARRAY['Kingston, Ont'], ''),
    ('ubc', 'UBC Thunderbirds home games', 'https://gothunderbirds.ca/calendar.ashx/calendar.ics', 'varsity', 'UBC Thunderbirds', 'ubctbirds', '{}'::text[], false, 'UBC', ARRAY['Vancouver, B.C.'], ''),
    ('utsg', 'U of T Varsity Blues home games', 'https://varsityblues.ca/calendar.ashx/calendar.ics', 'varsity', 'U of T Varsity Blues', 'varsityblues', '{}'::text[], false, 'University of Toronto', ARRAY['Goldring', 'Varsity Arena', 'Varsity Pool', 'Varsity Centre', 'Varsity Stadium', 'Athletic Centre', 'Back Campus'], ''),
    ('wlu', 'Laurier Golden Hawks home games', 'https://laurierathletics.com/calendar.ashx/calendar.ics', 'varsity', 'Laurier Golden Hawks', 'wluathletics', '{}'::text[], false, 'Wilfrid Laurier University - Waterloo', ARRAY['Waterloo', 'Kitchener'], ''),
    ('columbia', 'Columbia Athletics home games', 'https://gocolumbialions.com/calendar.ashx/calendar.ics', 'varsity', 'Columbia Athletics', 'gocolumbialions', '{}'::text[], false, 'Columbia University', ARRAY['New York, N.Y.', 'STREETSQUASH'], ''),
    ('fiu', 'FIU Athletics home games', 'https://fiusports.com/calendar.ashx/calendar.ics', 'varsity', 'FIU Athletics', 'fiuathletics', '{}'::text[], false, 'FIU', ARRAY['Miami'], ''),
    ('mcmaster', 'McMaster Marauders home games', 'https://marauders.ca/calendar.ashx/calendar.ics', 'varsity', 'McMaster Marauders', '', '{}'::text[], false, 'McMaster University', ARRAY['Hamilton'], ''),
    ('sfu', 'Simon Fraser University Red Leafs home games', 'https://athletics.sfu.ca/calendar.ashx/calendar.ics', 'varsity', 'Simon Fraser University Red Leafs', 'sfu_athletics', '{}'::text[], false, 'Simon Fraser University', ARRAY['Burnaby'], ''),
    ('ucalgary', 'University of Calgary Dinos home games', 'https://godinos.com/calendar.ashx/calendar.ics', 'varsity', 'University of Calgary Dinos', 'ucalgarydinos', '{}'::text[], false, 'University of Calgary', ARRAY['Calgary'], ''),
    ('umanitoba', 'University of Manitoba Bisons home games', 'https://gobisons.ca/calendar.ashx/calendar.ics', 'varsity', 'University of Manitoba Bisons', 'umbisons', '{}'::text[], false, 'University of Manitoba', ARRAY['Winnipeg'], ''),
    ('usask', 'Huskie Athletics home games', 'https://huskies.usask.ca/calendar.ashx/calendar.ics', 'varsity', 'Huskie Athletics', 'huskieathletics', '{}'::text[], false, 'University of Saskatchewan', ARRAY['Saskatoon'], ''),
    ('uwaterloo', 'Waterloo Warriors home games', 'https://athletics.uwaterloo.ca/calendar.ashx/calendar.ics', 'varsity', 'Waterloo Warriors', 'wloowarriors', '{}'::text[], false, 'University of Waterloo Warriors', ARRAY['Waterloo'], ''),
    ('yorku', 'York Lions Athletics home games', 'https://yorkulions.ca/calendar.ashx/calendar.ics', 'varsity', 'York Lions Athletics', '', '{}'::text[], false, 'York University', ARRAY['Tait McKenzie', 'Canlan', 'York University', 'Toronto Track', 'York Stadium', 'Alumni Field'], ''),
    ('berkeley', 'Cal Recreation and Wellbeing events', 'https://recwell.berkeley.edu/events/', 'campus', 'Cal Recreational Sports', '', '{}'::text[], false, '', '{}'::text[], 'A few special events a term. Classes, intramural sign-ups and memberships are not events.'),
    ('concordia', 'Concordia Stingers schedule', 'https://www.concordia.ca/stingers/schedule.html', 'campus', 'Concordia Stingers', 'the_stingers', '{}'::text[], false, '', '{}'::text[], 'Varsity schedule: tables under month headings (Team, Date, Time, Opponent). Only home games count: ''vs.'' is at home, ''@'' is away. Title each one ''<Team> vs <Opponent>'', and use this page''s address plus ''#'' and the team, date and opponent as its url.'),
    ('concordia', 'Concordia Faculty of Fine Arts events', 'https://www.concordia.ca/finearts/events.html', 'campus', 'Concordia Faculty of Fine Arts', '', '{}'::text[], false, '', '{}'::text[], 'Concerts, exhibitions, screenings and talks. Advising sessions are not events.'),
    ('guelph', 'Art Gallery of Guelph programs', 'https://artgalleryofguelph.ca/programs/', 'campus', 'Art Gallery of Guelph', '', '{}'::text[], false, '', '{}'::text[], 'Dates read like ''Feb 17.2027''. Ignore the Past section.'),
    ('mit', 'MIT List Visual Arts Center calendar', 'https://listart.mit.edu/calendar', 'campus', 'MIT List Visual Arts Center', '', '{}'::text[], false, '', '{}'::text[], 'Read the Upcoming Events section only.'),
    ('tmu', 'The Image Centre events', 'https://theimagecentre.ca/events/', 'campus', 'The Image Centre', '', '{}'::text[], false, '', '{}'::text[], 'TMU''s photography gallery, free entry. Read the Upcoming section only.'),
    ('ucf', 'Events at UCF', 'https://events.ucf.edu/', 'campus', 'University of Central Florida', '', ARRAY['https://events.ucf.edu/{year}/{month}/feed.json'], false, '', '{}'::text[], 'UCF''s main calendar, one file a month. Support groups, info sessions and trainings are many and are not events here. Keep varsity home games: no other source of ours has them. Use each entry''s url field.'),
    ('ucf', 'Addition Financial Arena events', 'https://www.additionfiarena.com/events/rss', 'campus', 'Addition Financial Arena', '', '{}'::text[], true, '', '{}'::text[], 'UCF''s arena. ev:startdate is the start (already turned into local time), the same moment as ev:enddate, so leave ends empty. Concerts, comedy, family shows and UCF games all count.'),
    ('ucf', 'UCF Knights baseball schedule', 'https://ucfknights.com/sports/baseball/schedule', 'campus', 'UCF Athletics', '', '{}'::text[], false, '', '{}'::text[], 'Varsity schedule. Only home games in Orlando count (''vs'', not ''at''). Title each one ''Baseball vs <Opponent>''.'),
    ('ucf', 'UCF Knights softball schedule', 'https://ucfknights.com/sports/softball/schedule', 'campus', 'UCF Athletics', '', '{}'::text[], false, '', '{}'::text[], 'Varsity schedule. Only home games in Orlando count (''vs'', not ''at''). Title each one ''Softball vs <Opponent>''.'),
    ('umich', 'University Musical Society season', 'https://ums.org/season/', 'campus', 'University Musical Society', '', '{}'::text[], false, '', '{}'::text[], 'The university''s performing arts season. School Day Performances are for schoolchildren: not events.'),
    ('utm', 'UTM events', 'https://www.utm.utoronto.ca/events', 'campus', 'University of Toronto Mississauga', '', '{}'::text[], false, '', '{}'::text[], 'Featured and Upcoming blocks. The staff and faculty open house is not an event.'),
    ('utm', 'UTM Moves events', 'https://www.utm.utoronto.ca/athletics/utm-moves/utm-moves-events', 'campus', 'UTM Recreation, Athletics & Wellness', '', '{}'::text[], false, '', '{}'::text[], 'The listing gives links without dates: open each /utm-moves-events/ page to read its date. Some are undated or past.'),
    ('utm', 'Theatre Erindale season', 'https://www.utm.utoronto.ca/english-drama/2026-2027-theatre-and-drama-studies-season', 'campus', 'Theatre Erindale', '', '{}'::text[], false, '', '{}'::text[], 'The dates of each show are on its own page.'),
    ('cornell', 'Cornell Events', 'https://events.cornell.edu/', 'campus', 'Cornell University', '', ARRAY['https://events.cornell.edu/api/2/events?days=31&pp=100&distinct=true&page={page:1-5}'], false, '', '{}'::text[], 'The main calendar (Localist): each event''s times are in event_instances, its page is localist_url, its host is in filters.departments or group_name. Leave out everything of a department whose name starts with ''CCE'' (Cooperative Extension: county events off campus). Varsity home games are read from the athletics schedule elsewhere: report every game as already_listed or leave it out. '),
    ('kennesaw', 'ArtsKSU box office', 'https://ticketing.artspurchase.kennesaw.edu/kennesawstateuniversity/api/v3/events', 'campus', 'Geer College of the Arts', '', ARRAY['https://ticketing.artspurchase.kennesaw.edu/kennesawstateuniversity/api/v3/events?instanceStart_from={from}'], false, '', '{}'::text[], 'The box office''s own data: firstInstanceDateTime is the start, in local time. It gives no venue: use TBA unless the description names one. Use https://artspurchase.kennesaw.edu/Events plus ''#'' and the entry''s id as the url.'),
    ('mun', 'MUN Gazette events calendar', 'https://gazette.mun.ca/events/', 'campus', 'Memorial University', '', ARRAY['https://gazette.mun.ca/wp-content/themes/memorialgazette/request/events.php?ts={week}'], false, '', '{}'::text[], 'One file a week. Several concerts are listed twice with reworded titles: report each once. Staff webinars are not events.'),
    ('mun', 'MUN School of Music events', 'https://mun.ca/music/events-calendar/', 'campus', 'MUN School of Music', '', ARRAY['https://mun.ca/music/events-calendar/?extraction-id=events'], false, '', '{}'::text[], 'The file goes back to 2019, so look for this window''s dates. startDate ends in Z but is already local time: a 19:30Z concert starts at 19:30.'),
    ('ottawa', 'uOttawa Faculty of Arts events', 'https://www.uottawa.ca/faculty-arts/events-all', 'campus', 'uOttawa Faculty of Arts', '', ARRAY['https://www.uottawa.ca/faculty-arts/events-all?page={page:0-1}'], false, '', '{}'::text[], 'Concerts, theatre and talks.'),
    ('udem', 'Calendrier UdeM', 'https://calendrier.umontreal.ca/activites/', 'campus', 'Université de Montréal', '', ARRAY['https://calendrier.umontreal.ca/activites/export.rss?tx_solr%5Bpage%5D={page:1-5}'], false, '', '{}'::text[], 'The main calendar, in French. pubDate is the event''s start, in local time. Each day of an exhibition is its own item: an exhibition counts once, for its opening. Workshops (''ateliers'') are not events. Varsity home games are read from the athletics schedule elsewhere: report every game as already_listed or leave it out. '),
    ('udem', 'Carabins home games', 'https://carabins.umontreal.ca/calendrier/', 'campus', 'Carabins (Université de Montréal)', 'carabins', ARRAY['https://carabins.umontreal.ca/calendrier/', 'https://carabins.umontreal.ca/calendrier/page/{page:2-3}/'], false, '', '{}'::text[], 'Varsity schedule. Only home games count: table rows with the class calendar-table__row--local; the teams'' names are in the logos'' alt texts. Title each one ''<Sport et équipe> contre <adversaire>'', and use this page''s address plus ''#'' and the sport and date as its url when the row links no page.'),
    ('upenn', 'Penn Today events', 'https://penntoday.upenn.edu/events', 'campus', 'University of Pennsylvania', '', ARRAY['https://penntoday.upenn.edu/events-feed?_format=json'], false, '', '{}'::text[], 'Dates read MM/DD/YYYY. Leave out category 212, the academic calendar.'),
    ('upenn', 'Penn Live Arts season', 'https://pennlivearts.org/events/26-27season.php', 'campus', 'Penn Live Arts', '', '{}'::text[], false, '', '{}'::text[], 'The season''s shows; their times are on each /event/ page.'),
    ('upenn', 'Penn Museum events', 'https://www.penn.museum/calendar', 'campus', 'Penn Museum', '', ARRAY['https://www.penn.museum/calendar?limit=100'], false, '', '{}'::text[], 'The dates have no year: they are the next ones to come.'),
    ('uwo', 'Western Events Calendar', 'https://www.uwo.ca/events/', 'campus', 'Western University', '', ARRAY['https://www.uwo.ca/events/_data/current.rss'], false, '', '{}'::text[], 'ev:startdate is the start. A recurring entry appears once, dated at its first time, with its repeat rule in the description: weekly gatherings are not events. Filter5 names the host.'),
    ('carleton', 'Carleton Events', 'https://events.carleton.ca/', 'campus', 'Carleton University', '', ARRAY['https://events.carleton.ca/wp-json/wp/v2/cu_event?per_page=100'], false, '', '{}'::text[], 'An event''s date is acf.cu_event_start_date and cu_event_end_date, never the entry''s own date, which is when it was published; its page is link.'),
    ('carleton', 'Student Experience Office events', 'https://carleton.ca/seo/events/', 'campus', 'Carleton Student Experience Office', '', ARRAY['https://carleton.ca/seo/wp-json/wp/v2/cu_event?per_page=50'], false, '', '{}'::text[], 'Orientation and Campus Activity Board nights. An event''s date is acf.cu_event_start_date, never the entry''s own date, which is when it was published; its page is link.'),
    ('dalhousie', 'Dalhousie Event Calendar', 'https://events.dal.ca/', 'campus', 'Dalhousie University', '', ARRAY['https://events.dal.ca/live/json/events/start_date/{from}/end_date/{to}/response_fields/location,group_title,summary?page={page:1-2}'], false, '', '{}'::text[], 'date_iso is the start, date2_iso the end. A repeating event is one entry a day: report it once with all its dates.'),
    ('dalhousie', 'Dalhousie Art Gallery', 'https://artgallery.dal.ca/events', 'campus', 'Dalhousie Art Gallery', '', '{}'::text[], false, '', '{}'::text[], 'Upcoming events are at the top of the page; dates read dd/mm/yyyy.'),
    ('nyu', 'NYU Skirball Center', 'https://nyuskirball.org/whats-on/', 'campus', 'NYU Skirball', '', ARRAY['https://nyuskirball.org/wp-json/wp/v2/performance?per_page=50&_fields=title,link,meta'], false, '', '{}'::text[], 'Showtimes are in meta.performance_times (date and time); every show is at NYU Skirball, 566 LaGuardia Place.'),
    ('nyu', 'Grey Art Museum events', 'https://greyartmuseum.nyu.edu/events/', 'campus', 'Grey Art Museum', '', '{}'::text[], false, '', '{}'::text[], 'Exhibitions on view are on the same page: only their openings and one-time events count.'),
    ('queensu', 'Queen''s Events Calendar', 'https://www.queensu.ca/eventscalendar/', 'campus', 'Queen''s University', '', ARRAY['https://www.queensu.ca/eventscalendar/api/events'], false, '', '{}'::text[], 'One file with every event from 2025 to 2027: look for this window''s startDatetime. An event''s url is https://www.queensu.ca/eventscalendar/api/events/<its slug>, which also has its details, cost and contact. Holidays and closures are not events.'),
    ('queensu', 'Isabel Bader Centre for the Performing Arts', 'https://www.queensu.ca/theisabel/whats-on', 'campus', 'Isabel Bader Centre for the Performing Arts', '', ARRAY['https://www.queensu.ca/theisabel/whats-on?page={page:0-1}'], false, '', '{}'::text[], 'Concerts and film at the Isabel, 390 King Street West.'),
    ('ubc', 'UBC Events', 'https://events.ubc.ca/', 'campus', 'University of British Columbia', '', ARRAY['https://events.ubc.ca/wp-json/tribe/events/v1/events?per_page=50&start_date={from}&end_date={to}&page={page:1-5}'], false, '', '{}'::text[], 'Mostly academic, staff and wellness sessions, which are not events here. start_date is local time. Varsity home games are read from the athletics schedule elsewhere: report every game as already_listed or leave it out. '),
    ('ubc', 'Chan Centre for the Performing Arts', 'https://chancentre.com/events/', 'campus', 'Chan Centre for the Performing Arts', '', ARRAY['https://chancentre.com/events/', 'https://chancentre.com/events/page/{page:2-2}/'], false, '', '{}'::text[], 'Dates read ''Sat Jan 16 / 2027 / 7:30pm''.'),
    ('ubc', 'Museum of Anthropology events', 'https://moa.ubc.ca/events/', 'campus', 'Museum of Anthropology at UBC', '', '{}'::text[], false, '', '{}'::text[], 'Dates are free text (''January 7 + 16''). Exhibitions on view are on the same page and are not events.'),
    ('ulaval', 'Calendrier ULaval', 'https://www.ulaval.ca/calendrier-ulaval', 'campus', 'Université Laval', '', ARRAY['https://www.ulaval.ca/calendrier-ulaval?page={page:0-6}'], false, '', '{}'::text[], 'The main calendar, in French, day by day, so an event over several days is there once a day: report it once. Study dates and deadlines are not events.'),
    ('ulaval', 'Rouge et Or', 'https://rougeetor.ulaval.ca/calendrier/', 'campus', 'Rouge et Or', 'rougeetor', ARRAY['https://rougeetor.ulaval.ca/calendrier/?la-page={page:1-3}'], false, '', '{}'::text[], 'Varsity schedule, in French. ''A visite B'' is written for every game: only games whose place is the PEPS or another Québec City venue are at home. Title each one ''<Sport et équipe> contre <adversaire>'', and use this page''s address plus ''#'' and the sport and date as its url when a game links no page.'),
    ('uqam', 'Citadins de l''UQAM', 'https://citadins.uqam.ca/calendrier/', 'campus', 'Citadins de l''UQAM', 'citadinsuqam', ARRAY['https://citadins.uqam.ca/calendrier/basketball/', 'https://citadins.uqam.ca/calendrier/volleyball/', 'https://citadins.uqam.ca/calendrier/soccer/', 'https://citadins.uqam.ca/calendrier/badminton/', 'https://citadins.uqam.ca/calendrier/cheerleading/'], false, '', '{}'::text[], 'Varsity schedule, in French, without years: the dates are the next ones to come. ''A @ B'' means A visits B: only games at the CS UQAM are at home. Title each one ''<Sport et équipe> contre <adversaire>'', and use the sport''s calendar address plus ''#'' and the date and opponent as its url.'),
    ('uqam', 'Coeur des sciences', 'https://coeurdessciences.uqam.ca/evenements/', 'campus', 'Coeur des sciences de l''UQAM', '', '{}'::text[], false, '', '{}'::text[], 'Evenings, outings and big public talks on science, in French. The ''Joyeuses fêtes'' card is not an event.'),
    ('uqam', 'Galerie de l''UQAM', 'https://galerie.uqam.ca/activites/', 'campus', 'Galerie de l''UQAM', '', '{}'::text[], false, '', '{}'::text[], 'Openings, tours and performances, in French.'),
    ('utsg', 'U of T Faculty of Music events', 'https://music.utoronto.ca/events', 'campus', 'University of Toronto Faculty of Music', '', ARRAY['https://music.utoronto.ca/events?page={page:0-4}'], false, '', '{}'::text[], 'Concerts, many free. One featured card repeats on every page. Master classes for enrolled players and lectures on research are not events.'),
    ('columbia', 'Miller Theatre', 'https://www.millertheatre.com/events', 'campus', 'Miller Theatre', '', '{}'::text[], false, '', '{}'::text[], 'The events are JSON in the page''s <events :events=...> attribute: title, date.formatted, date.unix, price, url.'),
    ('fiu', 'FIU Career and Talent Development events', 'https://career.fiu.edu/events/', 'campus', 'FIU Career and Talent Development', '', ARRAY['https://career.fiu.edu/events/', 'https://career.fiu.edu/events/page/{page:2-4}/'], false, '', '{}'::text[], 'The date is in each address (/events/YYYY/MM/DD/). Only the career fairs count: workshops, coaching and employer info sessions are not events.'),
    ('fiu', 'The Wolfsonian-FIU', 'https://wolfsonian.org/', 'campus', 'The Wolfsonian-FIU', '', ARRAY['https://wolfsonian.org/data/get-events.php?month={month0}&year={year}'], false, '', '{}'::text[], 'One file a month. The museum is in Miami Beach: 1001 Washington Avenue. Addresses in the file are relative to https://wolfsonian.org.'),
    ('sfu', 'Gibson Art Museum', 'https://gibson.sfu.ca/whats-on?status=upcoming', 'campus', 'Gibson Art Museum', '', '{}'::text[], false, '', '{}'::text[], 'Openings, tours and workshops for everyone. A residency is not an event.'),
    ('umanitoba', 'University of Manitoba Events Calendar', 'https://eventscalendar.umanitoba.ca/', 'campus', 'University of Manitoba', '', ARRAY['https://eventscalendar.umanitoba.ca/page/ical/?duration=2months'], false, '', '{}'::text[], 'Each event''s page address is inside its DESCRIPTION. Wellness sessions, training and department meetings are many and are not events here. Varsity home games are read from the athletics schedule elsewhere: report every game as already_listed or leave it out. '),
    ('usask', 'USask College of Arts and Science events', 'https://artsandscience.usask.ca/events/', 'campus', 'USask College of Arts and Science', '', ARRAY['https://artsandscience.usask.ca/artsapi/v1/news/month/ARTSCI/{year}/{month}'], false, '', '{}'::text[], 'One file a month. Only entries with isevent true; the same itemid repeats once a category. Concerts and Greystone Theatre plays count; seminars do not.'),
    ('uwaterloo', 'Waterloo central events', 'https://uwaterloo.ca/events/', 'campus', 'University of Waterloo', '', ARRAY['https://uwaterloo.ca/events/events/ical'], false, '', '{}'::text[], 'A few repeating series and one-time events.'),
    ('uwaterloo', 'Waterloo career development events', 'https://uwaterloo.ca/career-development/', 'campus', 'Centre for Career Development', '', ARRAY['https://uwaterloo.ca/career-development/events/ical'], false, '', '{}'::text[], 'Only the career and job fairs count: the rest are advising drop-ins and workshops.'),
    ('uwindsor', 'UWindsor event calendar', 'https://www.uwindsor.ca/event-calendar', 'campus', 'University of Windsor', '', ARRAY['https://www.uwindsor.ca/event-calendar/month/{year}-{mm}'], false, '', '{}'::text[], 'The main calendar, one page a month. Varsity home games are read from the athletics schedule elsewhere: report every game as already_listed or leave it out. ')
) AS v (school, name, url, reads, default_club, handle, pages, utc_times, feed_name, home_places, notes)
JOIN public.schools AS school ON school.slug = v.school
LEFT JOIN LATERAL (
    SELECT club.id FROM public.clubs AS club
    WHERE club.school_id = school.id AND club.organizer_kind = 'campus'
      AND CASE WHEN v.handle = '' THEN lower(club.club_name) = lower(v.default_club) ELSE lower(club.ig::text) = v.handle END
    ORDER BY club.id LIMIT 1
) AS host ON true
WHERE NOT EXISTS (
    SELECT 1 FROM public.directory_sources AS source
    WHERE source.school_id = school.id AND source.url::text = v.url
);

-- The main calendars read for clubs so far.
UPDATE public.directory_sources AS source
SET reads = 'campus', default_club = v.default_club, default_club_id = host.id, notes = v.notes
FROM (VALUES
    ('mcmaster', 'https://news.mcmaster.ca/events/', 'McMaster University', 'mcmasterhum', 'The main calendar.'),
    ('wlu', 'https://events.wlu.ca/_data/current-live.json', 'Wilfrid Laurier University', '', 'The main calendar.'),
    ('yorku', 'https://events.yorku.ca/wp-json/wp/v2/mec-events?per_page=50', 'York University', '', 'The main calendar. date is when an entry was posted, not when it takes place: open the event''s page for that.'),
    ('tmu', 'https://www.torontomu.ca/news-events/events/', 'Toronto Metropolitan University', '', 'The main calendar.'),
    ('ottawa', 'https://www.uottawa.ca/campus-life/events-all/all', 'University of Ottawa', '', 'The main calendar of campus life.'),
    ('sfu', 'https://events.sfu.ca/live/json/events', 'Simon Fraser University', '', 'The main calendar. date_iso is the start, date2_iso the end.'),
    ('concordia', 'https://www.concordia.ca/events.html', 'Concordia University', '', 'The main calendar.'),
    ('guelph', 'https://news.uoguelph.ca/wp-json/tribe/events/v1/events?per_page=50', 'University of Guelph', '', 'The main calendar. start_date is local time.'),
    ('uqam', 'https://evenements.uqam.ca/', 'UQAM', '', 'The main calendar, in French.'),
    ('nyu', 'https://events.nyu.edu/live/json/events', 'New York University', '', 'The main calendar. date_iso is the start, date2_iso the end; group_title is who posted it, ''NYU Engage'' being the site where student groups post theirs. Varsity home games are read from the athletics schedule elsewhere: report every game as already_listed or leave it out.'),
    ('berkeley', 'https://events.berkeley.edu/live/json/events', 'UC Berkeley', '', 'The main calendar. date_iso is the start, date2_iso the end; group_title is who posted it. Varsity home games are read from the athletics schedule elsewhere: report every game as already_listed or leave it out.')
) AS v (school, url, default_club, handle, notes)
JOIN public.schools AS school ON school.slug = v.school
LEFT JOIN LATERAL (
    SELECT club.id FROM public.clubs AS club
    WHERE club.school_id = school.id AND club.organizer_kind = 'campus'
      AND CASE WHEN v.handle = '' THEN lower(club.club_name) = lower(v.default_club) ELSE lower(club.ig::text) = v.handle END
    ORDER BY club.id LIMIT 1
) AS host ON true
WHERE source.school_id = school.id AND source.url::text = v.url;

-- What they left out under the clubs' rules is judged again under the campus's. An
-- event is reported at most 30 days ahead, so what was left out before that is over.
DELETE FROM public.ingestion_items AS item
USING public.directory_sources AS source
WHERE item.directory_source_id = source.id AND source.reads = 'campus'
  AND item.status = 'not_event' AND item.created_at >= now() - interval '31 days';

-- Calendars that brought nothing, read at an address that says more.
UPDATE public.directory_sources AS source
SET url = v.url, pages = v.pages
FROM (VALUES
    ('https://sop.utoronto.ca/events/', 'https://sop.utoronto.ca/wp-json/tribe/events/v1/events?per_page=50', '{}'::text[]),
    ('https://www.myams.org/events/', 'https://www.myams.org/wp-json/tribe/events/v1/events?per_page=50', '{}'),
    ('https://pennclubs.com/events/', 'https://pennclubs.com/events/', ARRAY['https://pennclubs.com/api/events/?format=json&latest_start_time__gte={from}T00:00:00Z'])
) AS v (was, url, pages)
WHERE source.url::text = v.was;

-- Calendars whose address gives only the first part of the 30 days, read to the end.
-- York's newest entries come first, whatever day they are for. Berkeley's recreation
-- department posts its opening hours as events and has a calendar of its own.
UPDATE public.directory_sources AS source
SET pages = ARRAY[v.page]
FROM (VALUES
    ('https://events.nyu.edu/live/json/events', 'https://events.nyu.edu/live/json/events/start_date/{from}/end_date/{to}/response_fields/location,group_title,summary?page={page:1-5}'),
    ('https://events.berkeley.edu/live/json/events', 'https://events.berkeley.edu/live/json/events/start_date/{from}/end_date/{to}/exclude_group/Recreational%20Sports/response_fields/location,group_title,summary?page={page:1-5}'),
    ('https://www.uottawa.ca/campus-life/events-all/all', 'https://www.uottawa.ca/campus-life/events-all/all?page={page:0-7}'),
    ('https://evenements.uqam.ca/', 'https://evenements.uqam.ca/?page={page:1-7}'),
    ('https://events.yorku.ca/wp-json/wp/v2/mec-events?per_page=50', 'https://events.yorku.ca/wp-json/wp/v2/mec-events?per_page=100&_fields=link,date,title,excerpt&page={page:1-2}'),
    ('https://wusa.ca/events/', 'https://wusa.ca/wp-json/tribe/events/v1/events?per_page=50&start_date={from}&end_date={to}'),
    ('https://su.ucalgary.ca/calendar/', 'https://su.ucalgary.ca/wp-json/tribe/events/v1/events?per_page=50&start_date={from}&end_date={to}'),
    ('https://ussu.ca/events/', 'https://ussu.ca/wp-json/tribe/events/v1/events?per_page=50&start_date={from}&end_date={to}'),
    ('https://www.ams.ubc.ca/events/', 'https://www.ams.ubc.ca/wp-json/tribe/events/v1/events?per_page=50&start_date={from}&end_date={to}')
) AS v (url, page)
WHERE source.url::text = v.url;

-- Calendars that cannot be read: CUSA's is a Google calendar whose robots.txt
-- refuses readers, UWSA's page is gone (the University of Windsor's calendar is read
-- instead), MIT's answers readers with a bot check since 2026-12-15 (MIT Athletics and
-- the List Center are read instead), and Kennesaw's Engage site is closed.
DELETE FROM public.directory_sources
WHERE url::text IN (
    'https://www.cusaonline.ca/events/',
    'https://www.uwsa.ca/events/',
    'https://calendar.mit.edu/',
    'https://kennesaw.campuslabs.com/engage/events.ics'
);
