-- The winter or spring 2027 semester of the 35 schools below, whose rows still hold fall
-- 2026's: the first day of classes and the last day of final exams, from each school's own
-- academic calendar (read 2026-12-30 and 2027-01-01; Waterloo's checked against a class
-- schedule in Quest). The ingestion prompt ends weekly events with these dates.
--
-- A row that no longer holds its fall dates has been set since, and keeps what it has.
-- Brock and Alberta keep fall 2026 for now: their calendars could not be opened, and no
-- second official page confirmed the dates.
WITH semester (slug, fall_start, fall_end, semester_start, semester_end) AS (
    VALUES
        ('berkeley', DATE '2026-08-26', DATE '2026-12-18', DATE '2027-01-19', DATE '2027-05-14'),
        ('carleton', DATE '2026-09-09', DATE '2026-12-23', DATE '2027-01-06', DATE '2027-04-23'),
        ('columbia', DATE '2026-09-08', DATE '2026-12-23', DATE '2027-01-19', DATE '2027-05-14'),
        ('concordia', DATE '2026-09-08', DATE '2026-12-22', DATE '2027-01-11', DATE '2027-05-02'),
        ('cornell', DATE '2026-08-24', DATE '2026-12-19', DATE '2027-01-25', DATE '2027-05-22'),
        ('dalhousie', DATE '2026-09-08', DATE '2026-12-20', DATE '2027-01-11', DATE '2027-04-29'),
        ('guelph', DATE '2026-09-10', DATE '2026-12-22', DATE '2027-01-11', DATE '2027-04-30'),
        ('mcgill', DATE '2026-08-31', DATE '2026-12-22', DATE '2027-01-05', DATE '2027-04-30'),
        ('mcmaster', DATE '2026-09-08', DATE '2026-12-23', DATE '2027-01-04', DATE '2027-04-22'),
        ('mit', DATE '2026-09-09', DATE '2026-12-18', DATE '2027-02-01', DATE '2027-05-19'),
        ('mun', DATE '2026-09-09', DATE '2026-12-18', DATE '2027-01-07', DATE '2027-04-23'),
        ('nyu', DATE '2026-09-02', DATE '2026-12-22', DATE '2027-01-19', DATE '2027-05-12'),
        ('ocadu', DATE '2026-09-09', DATE '2026-12-20', DATE '2027-01-11', DATE '2027-04-23'),
        ('ontariotech', DATE '2026-09-08', DATE '2026-12-19', DATE '2027-01-11', DATE '2027-04-24'),
        ('ottawa', DATE '2026-09-09', DATE '2026-12-22', DATE '2027-01-11', DATE '2027-04-29'),
        ('queensu', DATE '2026-09-08', DATE '2026-12-23', DATE '2027-01-04', DATE '2027-04-23'),
        ('sfu', DATE '2026-09-09', DATE '2026-12-20', DATE '2027-01-05', DATE '2027-04-26'),
        ('tmu', DATE '2026-09-08', DATE '2026-12-20', DATE '2027-01-15', DATE '2027-05-01'),
        ('ubc', DATE '2026-09-08', DATE '2026-12-22', DATE '2027-01-05', DATE '2027-04-27'),
        ('ucalgary', DATE '2026-09-01', DATE '2026-12-18', DATE '2027-01-11', DATE '2027-04-27'),
        ('udem', DATE '2026-09-01', DATE '2026-12-23', DATE '2027-01-07', DATE '2027-04-30'),
        ('ulaval', DATE '2026-08-31', DATE '2026-12-20', DATE '2027-01-11', DATE '2027-04-23'),
        ('umanitoba', DATE '2026-09-09', DATE '2026-12-23', DATE '2027-01-07', DATE '2027-04-25'),
        ('umich', DATE '2026-08-31', DATE '2026-12-21', DATE '2027-01-13', DATE '2027-05-06'),
        ('upenn', DATE '2026-08-25', DATE '2026-12-17', DATE '2027-01-20', DATE '2027-05-17'),
        ('uqam', DATE '2026-09-08', DATE '2026-12-23', DATE '2027-01-11', DATE '2027-05-02'),
        ('usask', DATE '2026-09-02', DATE '2026-12-23', DATE '2027-01-06', DATE '2027-04-30'),
        ('utm', DATE '2026-09-08', DATE '2026-12-22', DATE '2027-01-11', DATE '2027-04-29'),
        ('utsc', DATE '2026-09-08', DATE '2026-12-22', DATE '2027-01-11', DATE '2027-04-28'),
        ('utsg', DATE '2026-09-08', DATE '2026-12-22', DATE '2027-01-11', DATE '2027-04-29'),
        ('uwaterloo', DATE '2026-09-09', DATE '2026-12-22', DATE '2027-01-11', DATE '2027-04-30'),
        ('uwindsor', DATE '2026-09-10', DATE '2026-12-22', DATE '2027-01-04', DATE '2027-04-19'),
        ('uwo', DATE '2026-09-09', DATE '2026-12-22', DATE '2027-01-04', DATE '2027-04-30'),
        ('wlu', DATE '2026-09-10', DATE '2026-12-23', DATE '2027-01-11', DATE '2027-04-30'),
        ('yorku', DATE '2026-09-09', DATE '2026-12-23', DATE '2027-01-04', DATE '2027-04-24')
)
UPDATE public.schools AS school
SET semester_start = semester.semester_start,
    semester_end = semester.semester_end
FROM semester
WHERE school.slug = semester.slug
    AND school.semester_start = semester.fall_start
    AND school.semester_end = semester.fall_end;
