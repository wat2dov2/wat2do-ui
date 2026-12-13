-- Who runs a club's page (Tony, 2026-12-12): a student club, a student
-- government (a students' union, a faculty society or course union, a
-- graduate or residence council) or the campus itself (a university office,
-- varsity athletics, the career centre, residence, student life). Every club
-- starts as a student club; a person sets the other two kinds.
--
-- While campus events are tried out, only the accounts the API's
-- CAMPUS_EVENTS_USER_IDS setting lists see a kind (GET /clubs/campus): to
-- everyone else every club reads as it did before this column.

ALTER TABLE public.clubs
    ADD COLUMN IF NOT EXISTS organizer_kind text NOT NULL DEFAULT 'student_club'
        CONSTRAINT clubs_organizer_kind_check
        CHECK (organizer_kind IN ('student_club', 'student_gov', 'campus'));

COMMENT ON COLUMN public.clubs.organizer_kind IS
    'Who runs the club''s page: student_club, student_gov (a union, society or council) or campus (a university office or varsity athletics).';
