-- What visitors send from the message bubble, on any page and with or without an account.
-- A person reads it in the table; nothing on the site shows it. An account says who wrote it,
-- so only a visitor without one can leave an email address for an answer.
BEGIN;

CREATE TABLE public.site_messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Null on wat2do.io itself, which is no school's site.
    school_id integer REFERENCES public.schools(id) ON DELETE SET NULL,
    page_path text NOT NULL,
    body text NOT NULL CHECK (length(btrim(body)) > 0),
    email text,
    user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX site_messages_created_at_idx ON public.site_messages (created_at DESC);
ALTER TABLE public.site_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.site_messages FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.site_messages TO service_role;

COMMIT;
