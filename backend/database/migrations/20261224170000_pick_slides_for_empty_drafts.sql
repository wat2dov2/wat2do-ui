-- An empty draft (curation picked nothing) can be given slides on the admin's
-- Instagram page, which makes it ready for review: a person now looks through
-- each school's new events and picks the ones worth featuring (Tony, 2026-12-24).
CREATE OR REPLACE FUNCTION public.update_instagram_publish_batch_draft(p_batch_id uuid, p_expected_version integer, p_caption text, p_caption_intro text, p_cover_body text, p_event_ids integer[])
 RETURNS SETOF instagram_publish_batches
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  batch_row public.instagram_publish_batches%rowtype;
  selected_count integer;
begin
  select *
  into batch_row
  from public.instagram_publish_batches
  where id = p_batch_id
  for update;

  if batch_row.id is null then
    raise exception 'instagram publishing batch not found';
  end if;

  if batch_row.version <> p_expected_version then
    raise exception 'instagram publishing batch version conflict';
  end if;

  if batch_row.status not in ('ready_for_review', 'failed', 'empty') then
    raise exception 'instagram publishing batch is not editable';
  end if;

  selected_count := coalesce(array_length(p_event_ids, 1), 0);
  if selected_count < 1 then
    raise exception 'instagram publishing batch must contain at least one event item';
  end if;

  if (
    select count(distinct event_id)
    from unnest(p_event_ids) as event_id
  ) <> selected_count then
    raise exception 'instagram publishing event ids must be unique';
  end if;

  -- An item carries nothing but its event and its place in the order, so the
  -- saved carousel simply replaces the stored one. Items only ever gain a
  -- published_at once the whole batch publishes, which also makes it
  -- uneditable, so this never discards publish history.
  delete from public.instagram_publish_items where batch_id = p_batch_id;

  insert into public.instagram_publish_items (
    batch_id,
    account_key,
    event_id,
    position
  )
  select
    p_batch_id,
    batch_row.account_key,
    ordered.event_id,
    ordered.ordinality::integer
  from unnest(p_event_ids) with ordinality as ordered(event_id, ordinality);

  return query
  update public.instagram_publish_batches
  set
    caption = p_caption,
    caption_intro = p_caption_intro,
    cover_body = p_cover_body,
    status = 'ready_for_review',
    error_message = null,
    meta_media_id = null,
    version = version + 1,
    updated_at = now()
  where id = p_batch_id
  returning *;
end;
$function$;

