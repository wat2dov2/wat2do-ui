-- Wat's Next, the career tier: what makes an event or a position a career one, and who
-- pays to see them all. Payments are Stripe subscriptions; what is kept of them here is a
-- copy, always read back from Stripe.

-- What the career label pass (rust/src/ingestion/career_labels.rs) read in an event or a
-- position. `source_hash` is of the text it read, so a row whose text changed is read again.
CREATE TABLE public.career_labels (
    kind text NOT NULL CHECK (kind IN ('event', 'position')),
    item_id bigint NOT NULL,
    is_career boolean NOT NULL,
    topics text[] NOT NULL CHECK (topics <@ ARRAY[
        'tech', 'consulting', 'finance', 'quant', 'medicine', 'law', 'engineering',
        'networking', 'resume_interview', 'hackathon', 'general_career'
    ]),
    exam text CHECK (exam IN ('mcat', 'lsat')),
    online boolean NOT NULL,
    -- 'unknown' unless the text says so.
    open_to text NOT NULL
        CHECK (open_to IN ('everyone', 'any_student', 'own_school', 'members', 'unknown')),
    -- Companies the text names as hosting, sponsoring or attending.
    companies text[] NOT NULL,
    company_role text CHECK (company_role IN ('hosts', 'sponsors', 'attends')),
    -- The deadline a position's text states, which positions.deadline_date often lacks.
    closes_on date,
    source_hash text NOT NULL,
    labelled_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (kind, item_id),
    CONSTRAINT career_labels_topics_only_for_career CHECK (is_career = (cardinality(topics) > 0)),
    CONSTRAINT career_labels_details_only_for_career
        CHECK (is_career OR (exam IS NULL AND cardinality(companies) = 0)),
    CONSTRAINT career_labels_only_positions_close
        CHECK (closes_on IS NULL OR (is_career AND kind = 'position')),
    CONSTRAINT career_labels_companies_have_a_role
        CHECK ((cardinality(companies) > 0) = (company_role IS NOT NULL))
);
CREATE INDEX career_labels_career_idx ON public.career_labels (kind, item_id) WHERE is_career;

-- Each person's customer at Stripe, made at their first checkout.
CREATE TABLE public.premium_customers (
    user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
    stripe_customer_id text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- Each subscription as Stripe last said it stands. `month` and `term` are the student
-- membership, `company` the company data. A person can't be deleted while a row is here;
-- the API takes ended ones along (routes/users.rs).
CREATE TABLE public.premium_memberships (
    stripe_subscription_id text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
    plan text NOT NULL CHECK (plan IN ('month', 'term', 'company')),
    -- Stripe's word for it, such as 'active', 'past_due' or 'canceled'.
    status text NOT NULL,
    price_cents integer NOT NULL,
    currency text NOT NULL,
    current_period_end timestamptz NOT NULL,
    -- When it stops, or stopped; null while it renews.
    ends_at timestamptz,
    -- When Stripe was asked: an answer to an earlier question never replaces a later one's.
    read_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX premium_memberships_user_idx ON public.premium_memberships (user_id);

-- Keys to the company data (/data/v1). The key itself is shown once and never kept.
CREATE TABLE public.premium_api_keys (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    key_sha256 text NOT NULL UNIQUE,
    last4 text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz
);
CREATE INDEX premium_api_keys_user_idx ON public.premium_api_keys (user_id);

-- Requests of each key on each UTC day.
CREATE TABLE public.premium_api_usage (
    key_id uuid NOT NULL REFERENCES public.premium_api_keys(id) ON DELETE CASCADE,
    day date NOT NULL,
    requests integer NOT NULL,
    PRIMARY KEY (key_id, day)
);

ALTER TABLE public.career_labels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.premium_customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.premium_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.premium_api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.premium_api_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.career_labels, public.premium_customers, public.premium_memberships,
    public.premium_api_keys, public.premium_api_usage FROM PUBLIC;
GRANT ALL ON public.career_labels, public.premium_customers, public.premium_memberships,
    public.premium_api_keys, public.premium_api_usage TO service_role;
