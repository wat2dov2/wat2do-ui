-- The message bubble answers with AI. Each message says which conversation it belongs to and
-- keeps the answer the visitor saw, so a person reads both side by side.
ALTER TABLE public.site_messages
    -- The browser names the conversation. The default serves messages sent before it did.
    ADD COLUMN conversation_id uuid NOT NULL DEFAULT gen_random_uuid(),
    -- The solved challenge the message was sent with (`site_messages/proof.rs`): each counts once.
    ADD COLUMN proof_nonce text UNIQUE,
    -- The checked answer: {"reply", "kind", "event": {"name", "date", "time", "place"}, "spam"}.
    -- Null when the visitor was only told that a person will look.
    ADD COLUMN ai_answer jsonb;
CREATE INDEX site_messages_conversation_id_idx
    ON public.site_messages (conversation_id, created_at);

-- How many messages were sent to the AI on each UTC day, for the daily cap.
CREATE TABLE public.site_message_ai_days (
    day date PRIMARY KEY,
    requests integer NOT NULL CHECK (requests > 0)
);
ALTER TABLE public.site_message_ai_days ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.site_message_ai_days FROM PUBLIC;
GRANT ALL ON public.site_message_ai_days TO service_role;
