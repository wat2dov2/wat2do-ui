-- What each school Instagram account's Account Status screen (Settings and activity >
-- Account Status) showed at the end of its daily sitting, one row per account per day,
-- so a restricted ("shadowbanned") account is seen the day it happens (Tony, 2026-12-03).
-- The sitting's `ig account-status` move reads the screen on the emulator and writes the
-- row (backend/services/instagram_emulator/account_status.py); the admin's social
-- dashboard and the maintenance watchdog read the newest row of each account.

CREATE TABLE IF NOT EXISTS public.instagram_account_status (
    school_id integer NOT NULL REFERENCES public.schools (id) ON DELETE CASCADE,
    checked_on date NOT NULL,
    account varchar(100) NOT NULL,
    checked_at timestamptz NOT NULL,
    status text NOT NULL CHECK (status IN ('clear', 'restricted', 'unknown')),
    headline text NOT NULL DEFAULT '',
    summary text NOT NULL DEFAULT '',
    items jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(items) = 'array'),
    PRIMARY KEY (school_id, checked_on)
);

COMMENT ON COLUMN public.instagram_account_status.checked_on IS
    'The Toronto day of the check; a second check that day replaces the row.';
COMMENT ON COLUMN public.instagram_account_status.status IS
    'restricted when any area shows a warning, clear when every area shows its green check, unknown when an icon could not be read.';
COMMENT ON COLUMN public.instagram_account_status.headline IS
    'The screen''s headline, such as "Your profile meets all our guidelines".';
COMMENT ON COLUMN public.instagram_account_status.items IS
    'Each area the screen lists, in order: [{"name": "Features", "state": "ok" | "warning" | "unknown"}].';

CREATE INDEX IF NOT EXISTS instagram_account_status_checked_idx
    ON public.instagram_account_status (school_id, checked_at DESC);

ALTER TABLE public.instagram_account_status ENABLE ROW LEVEL SECURITY;

GRANT ALL ON public.instagram_account_status TO service_role;
