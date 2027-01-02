-- The AI of the message bubble stops by what it cost, not by how many messages it answered
-- (`site_messages/credit.rs`). `answers` stays as a count.
ALTER TABLE public.site_message_ai_days
    -- Millionths of a dollar: the price of each request to the Claude API that day, or the most it
    -- could have cost while it runs and when it never said what it used.
    ADD COLUMN spent_micro_dollars bigint NOT NULL DEFAULT 0 CHECK (spent_micro_dollars >= 0);
