-- Campus partners (Tony, 2026-12-17, after Ramp's accounting-firm partners): the
-- office that touches every club at a school (the student union's clubs office,
-- residence life or orientation leaders) gets a co-branded page on the school's
-- site (/partners/<slug>) to share with every club, and a monthly report behind
-- its own link (/partner-reports/<report_token>). An admin creates each partner.
--
-- A club claimed from a partner's page records the partner on its claim, through
-- the one claim flow, so "clubs onboarded per partner" counts the clubs with an
-- approved claim from that partner's page.

BEGIN;

CREATE TABLE public.campus_partners (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    school_id integer NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
    -- The page's address on its school's site.
    slug text NOT NULL
        CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) <= 60),
    name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 80),
    kind text NOT NULL CHECK (kind IN ('clubs_office', 'residence_life', 'orientation')),
    -- Whoever holds it reads the partner's monthly report.
    report_token uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
    created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT campus_partners_school_slug_key UNIQUE (school_id, slug)
);

ALTER TABLE public.campus_partners ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.campus_partners FROM PUBLIC;
GRANT ALL ON public.campus_partners TO service_role;

COMMENT ON TABLE public.campus_partners IS
    'A school office that shares its co-branded Wat2Do page with every club and gets a monthly report.';

-- The partner whose page the claim was sent from.
ALTER TABLE public.club_claims
    ADD COLUMN partner_id uuid REFERENCES public.campus_partners(id) ON DELETE SET NULL;
CREATE INDEX club_claims_partner_idx
    ON public.club_claims (partner_id, status) WHERE partner_id IS NOT NULL;

COMMENT ON COLUMN public.club_claims.partner_id IS
    'The campus partner whose page the claim was sent from; its approved claims are the clubs it onboarded.';

COMMIT;
