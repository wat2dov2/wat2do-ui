-- Whether a club in instagram_excluded_clubs asked to be left out itself (a DM opt-out),
-- or is only kept out of carousels by our own rule (the Hillel accounts).
-- The post sweep never reads a club that asked (Tony, 2026-11-30): it reads every
-- followed account, so muting a club's notifications no longer keeps its posts out.

begin;

alter table public.instagram_excluded_clubs
  add column if not exists asked_by_club boolean not null default true;

update public.instagram_excluded_clubs
set asked_by_club = false
where reason ilike 'Hillel%';

notify pgrst, 'reload schema';

commit;
