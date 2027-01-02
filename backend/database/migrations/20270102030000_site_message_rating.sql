-- What a visitor thought of the AI's answer to their message, from the thumbs under it. Null until
-- they press one, and again once they take it back.
ALTER TABLE public.site_messages
    ADD COLUMN ai_answer_rating text CHECK (ai_answer_rating IN ('good', 'bad'));
