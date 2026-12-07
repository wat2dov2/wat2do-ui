-- The events page filters each signed-in user saved ("My filters"), one set
-- per school, so they come back on every device. The site normalizes the
-- set when it reads it, so the column holds the filter object as the site
-- sent it. Only the API reads and writes them (`/users/me/event-filters`),
-- so the data API's anonymous and signed-in roles get no access.

CREATE TABLE IF NOT EXISTS public.user_saved_event_filters (
    user_id uuid NOT NULL
        CONSTRAINT fk_user_saved_event_filters_user_id
        REFERENCES public.users(id) ON DELETE CASCADE,
    school_id integer NOT NULL
        CONSTRAINT fk_user_saved_event_filters_school_id
        REFERENCES public.schools(id) ON DELETE CASCADE,
    filters jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT user_saved_event_filters_pkey PRIMARY KEY (user_id, school_id),
    CONSTRAINT user_saved_event_filters_object
        CHECK (jsonb_typeof(filters) = 'object'),
    CONSTRAINT user_saved_event_filters_size
        CHECK (octet_length(filters::text) <= 8192)
);

ALTER TABLE public.user_saved_event_filters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_saved_event_filters FROM PUBLIC;
GRANT ALL ON public.user_saved_event_filters TO service_role;

COMMENT ON TABLE public.user_saved_event_filters IS
    'One row per user and school: the events page filters the user saved as "My filters", read back by /users/me/event-filters.';
