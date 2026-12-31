-- The links the career tier is advertised with, how often each is followed, and which one
-- a member came by. A code counts only once it has a row here.
CREATE TABLE public.premium_links (
    code text PRIMARY KEY CHECK (code ~ '^[a-z0-9-]{2,32}$'),
    -- Where it is posted, for whoever reads the numbers.
    label text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- Visits by each link on each UTC day. Nothing about the visitors is kept.
CREATE TABLE public.premium_link_days (
    code text NOT NULL REFERENCES public.premium_links(code) ON DELETE CASCADE,
    day date NOT NULL,
    visits integer NOT NULL,
    PRIMARY KEY (code, day)
);

ALTER TABLE public.premium_memberships
    ADD COLUMN link_code text REFERENCES public.premium_links(code),
    -- Since when a past-due one is unpaid: Stripe starts the next period, which moves
    -- current_period_end, before it takes the payment for it.
    ADD COLUMN late_since timestamptz;

ALTER TABLE public.premium_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.premium_link_days ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.premium_links, public.premium_link_days FROM PUBLIC;
GRANT ALL ON public.premium_links, public.premium_link_days TO service_role;
