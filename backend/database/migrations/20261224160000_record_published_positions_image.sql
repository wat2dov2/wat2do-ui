-- Keep the positions image a carousel published.
--
-- When clubs posted open positions in a carousel's window, its very last slide
-- lists them, after the outro. Like the cover and the outro, it is rendered at
-- publish time, and this column holds the image URL that was handed to Meta. It
-- is null for a carousel posted without one.

begin;

alter table public.instagram_publish_batches
  add column if not exists published_positions_url text;

notify pgrst, 'reload schema';

commit;
