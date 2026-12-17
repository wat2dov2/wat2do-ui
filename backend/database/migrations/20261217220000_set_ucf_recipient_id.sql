-- wat2do.ucf's Instagram user ID, the recipient every one of its notifications names,
-- so they route to UCF. Read 2026-12-17 from the Instagram app on emulator Android
-- user 12 right after the account was added there: its pk in the app's
-- user_access_map and current_user_id while it was the active account (for each of
-- the nine other accounts on that user, the same pk is its recipient_id here).
UPDATE public.schools SET recipient_id = '9057484234' WHERE slug = 'ucf';
