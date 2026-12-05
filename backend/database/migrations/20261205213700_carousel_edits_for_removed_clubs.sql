-- A club removed as added by mistake also leaves the carousels we already posted
-- (Chewtle, 2026-12-05: "remove 1 item from a carousel and from the description").
--
-- POST /clubs/{id}/remove (rust/src/api/routes/clubs/removal.rs) records, before it
-- deletes the club's events, one row here for each slide of theirs on a carousel the
-- school posted in the last 60 days. The Instagram API can neither delete a slide nor
-- edit a caption, so the emulator worker (backend/services/instagram_publishing/
-- carousel_edits.py) takes each pending row in the Instagram app between visits: Edit,
-- the slide's trash icon, the caption without the event's entry, Done; then
-- finish_carousel_edit drops the slide from the batch so the database matches the post.
--
-- A post that would keep no event slide (only the cover and the outro) is never edited:
-- the row waits as needs_decision for a person.

CREATE TABLE IF NOT EXISTS public.instagram_carousel_edits (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    batch_id uuid NOT NULL REFERENCES public.instagram_publish_batches (id) ON DELETE CASCADE,
    item_id uuid REFERENCES public.instagram_publish_items (id) ON DELETE SET NULL,
    school_id integer NOT NULL REFERENCES public.schools (id) ON DELETE CASCADE,
    handle text NOT NULL,
    event_id integer,
    event_title text NOT NULL DEFAULT '',
    slide_url text,
    caption_entry text,
    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'done', 'failed', 'needs_decision')),
    error text,
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    not_before timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    done_at timestamptz
);

COMMENT ON TABLE public.instagram_carousel_edits IS
    'Slides of removed clubs to take off posted carousels in the Instagram app, with their caption entries.';
COMMENT ON COLUMN public.instagram_carousel_edits.item_id IS
    'The slide (instagram_publish_items row); set null once the edit drops it from the batch.';
COMMENT ON COLUMN public.instagram_carousel_edits.handle IS
    'The removed club''s Instagram handle, lower case, without @.';
COMMENT ON COLUMN public.instagram_carousel_edits.slide_url IS
    'The slide image as posted, compared with the slide on screen before its trash icon is tapped.';
COMMENT ON COLUMN public.instagram_carousel_edits.caption_entry IS
    'The caption entry''s first line as posted ("2. Title - @club"); null when the caption did not list it.';
COMMENT ON COLUMN public.instagram_carousel_edits.not_before IS
    'The emulator leaves the row until then: the next try after a failed one.';
COMMENT ON COLUMN public.instagram_carousel_edits.status IS
    'pending until the emulator edits the post; done, failed after the last try, or needs_decision when the post would keep no event slide.';

CREATE UNIQUE INDEX IF NOT EXISTS instagram_carousel_edits_item_key
    ON public.instagram_carousel_edits (item_id);
CREATE INDEX IF NOT EXISTS instagram_carousel_edits_pending_idx
    ON public.instagram_carousel_edits (school_id, not_before) WHERE status = 'pending';

ALTER TABLE public.instagram_carousel_edits ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.instagram_carousel_edits TO service_role;

-- The edit went through in the app: the slides leave the batch, the later slides move
-- up, the batch keeps the caption now on the post, and the rows are done.
CREATE OR REPLACE FUNCTION public.finish_carousel_edit(
    p_batch_id uuid,
    p_edit_ids bigint[],
    p_caption text
)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
    removed uuid[];
BEGIN
    PERFORM 1 FROM public.instagram_publish_batches WHERE id = p_batch_id FOR UPDATE;
    SELECT coalesce(array_agg(item_id), '{}') INTO removed
    FROM public.instagram_carousel_edits
    WHERE id = ANY (p_edit_ids) AND batch_id = p_batch_id AND item_id IS NOT NULL;
    UPDATE public.instagram_carousel_edits
    SET status = 'done', error = NULL, done_at = now(), updated_at = now(), item_id = NULL
    WHERE id = ANY (p_edit_ids) AND batch_id = p_batch_id;
    DELETE FROM public.instagram_publish_items WHERE id = ANY (removed);
    -- Positions stay unique while they move: up out of the way first, then into place.
    UPDATE public.instagram_publish_items SET position = position + 100000
    WHERE batch_id = p_batch_id;
    UPDATE public.instagram_publish_items AS i SET position = ranked.position
    FROM (
        SELECT id, row_number() OVER (ORDER BY position) AS position
        FROM public.instagram_publish_items WHERE batch_id = p_batch_id
    ) AS ranked
    WHERE i.id = ranked.id;
    UPDATE public.instagram_publish_batches
    SET caption = p_caption, updated_at = now()
    WHERE id = p_batch_id AND p_caption IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.finish_carousel_edit(uuid, bigint[], text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.finish_carousel_edit(uuid, bigint[], text) TO service_role;

-- The clubs removed before this existed (aeesg and aebcc.esg at uqam on 2026-12-05,
-- streetdancerkw and asmeuw at uwaterloo): their events are gone and their slides' event
-- ids are null, so a slide is theirs when its caption entry (numbered by the slide's
-- place among the event slides) names the club's handle. They wait until the afternoon
-- of 2026-12-06: on 2026-12-05 wat2do.uwaterloo and four other accounts were told "Try
-- Again Later" when saving post edits.
INSERT INTO public.instagram_carousel_edits
    (batch_id, item_id, school_id, handle, event_title, slide_url, caption_entry, created_at,
     not_before)
SELECT slide.batch_id, slide.id, removed.school_id, removed.handle,
       substring(entry.line FROM '^\d+\. (.*) - @'), slide.published_asset_url, entry.line,
       removed.removed_at, timestamptz '2026-12-06 14:00:00-05'
FROM public.instagram_follow_candidates AS removed
JOIN public.instagram_publish_batches AS batch
    ON batch.school_id = removed.school_id
JOIN LATERAL (
    SELECT i.id, i.batch_id, i.event_id, i.published_asset_url,
           row_number() OVER (ORDER BY i.position) AS number
    FROM public.instagram_publish_items AS i
    WHERE i.batch_id = batch.id
) AS slide ON slide.event_id IS NULL
JOIN LATERAL (
    SELECT line
    FROM regexp_split_to_table(batch.caption, E'\n') AS line
    WHERE line LIKE slide.number || '. %'
      AND lower(rtrim(line)) LIKE '% - @' || replace(replace(removed.handle, '_', '\_'), '%', '\%')
    LIMIT 1
) AS entry ON true
WHERE removed.removed_at IS NOT NULL
  AND batch.status = 'published'
  AND batch.batch_kind = 'events'
  AND batch.permalink LIKE 'https://www.instagram.com/p/%'
  AND batch.published_at >= now() - interval '60 days'
  AND batch.published_at < removed.removed_at
ON CONFLICT (item_id) DO NOTHING;
