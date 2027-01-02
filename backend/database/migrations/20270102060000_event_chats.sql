-- A chat on every event (rust/src/api/event_chats). Only the accounts trying it out can
-- tell it exists until `open` in backend/controlbox/event_chats.json.

-- The name and picture an account shows in chats: a name its owner typed for it, never
-- the account's own name or email. Its id stands for the person in everything that is
-- sent to others, so the account's id never leaves the server.
CREATE TABLE public.event_chat_people (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
    name text NOT NULL CHECK (length(btrim(name)) > 0),
    shows_photo boolean NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- An event's chat, made by its first message.
CREATE TABLE public.event_chats (
    event_id integer PRIMARY KEY REFERENCES public.all_events(id) ON DELETE CASCADE,
    -- The number of its latest change. Whoever changes the chat takes the next one while
    -- holding this row, so changes become visible in the order of their numbers, and a
    -- reader who knows one number has missed exactly what has a higher one.
    revision bigint NOT NULL DEFAULT 0,
    slow_seconds integer NOT NULL DEFAULT 0 CHECK (slow_seconds >= 0),
    hosts_only boolean NOT NULL DEFAULT false,
    -- When and where the event was when the chat began, to say that it moved. The time is
    -- null for an event on several dates.
    began_starts_at timestamptz,
    began_location text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.event_chat_messages (
    -- Made by the sender, so that sending it again changes nothing.
    id uuid PRIMARY KEY,
    event_id integer NOT NULL REFERENCES public.event_chats(event_id) ON DELETE CASCADE,
    person_id uuid NOT NULL REFERENCES public.event_chat_people(id) ON DELETE CASCADE,
    -- Whom its writer spoke for: themselves, the event's clubs, or us.
    role text NOT NULL CHECK (role IN ('person', 'host', 'team')),
    -- The chat's revision when it was sent, which is its place, and at its latest change.
    position bigint NOT NULL,
    revision bigint NOT NULL,
    -- 'held' is hidden from everyone until we have looked at its reports.
    state text NOT NULL DEFAULT 'shown' CHECK (state IN ('shown', 'held', 'deleted', 'removed')),
    body text,
    reply_to uuid REFERENCES public.event_chat_messages(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    edited_at timestamptz,
    UNIQUE (event_id, position),
    -- The words of a deleted message are gone at once.
    CONSTRAINT event_chat_messages_deleted_have_no_body
        CHECK ((body IS NULL) = (state IN ('deleted', 'removed')))
);
CREATE INDEX event_chat_messages_revision_idx ON public.event_chat_messages (event_id, revision);
CREATE INDEX event_chat_messages_person_idx ON public.event_chat_messages (person_id, created_at DESC);
CREATE INDEX event_chat_messages_reply_idx ON public.event_chat_messages (reply_to)
    WHERE reply_to IS NOT NULL;

-- One reaction per account and message. Others only see how many there are, so it takes no
-- name to react.
CREATE TABLE public.event_chat_reactions (
    message_id uuid NOT NULL REFERENCES public.event_chat_messages(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    emoji text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (message_id, user_id)
);
CREATE INDEX event_chat_reactions_user_idx ON public.event_chat_reactions (user_id);

-- How far an account has read a chat, and whether its hosts stopped it from writing there.
CREATE TABLE public.event_chat_members (
    event_id integer NOT NULL REFERENCES public.event_chats(event_id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    read_position bigint NOT NULL DEFAULT 0,
    muted_at timestamptz,
    PRIMARY KEY (event_id, user_id)
);
CREATE INDEX event_chat_members_user_idx ON public.event_chat_members (user_id);

-- Whose messages an account no longer sees, in every chat.
CREATE TABLE public.event_chat_blocks (
    user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    blocked_person_id uuid NOT NULL REFERENCES public.event_chat_people(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, blocked_person_id)
);
CREATE INDEX event_chat_blocks_person_idx ON public.event_chat_blocks (blocked_person_id);

-- Messages somebody asked us to look at, with their words as they were then: deleting the
-- message does not take them away from us. `reporter_id` is null for one that our own list
-- of words for somebody in danger found.
CREATE TABLE public.event_chat_reports (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    message_id uuid REFERENCES public.event_chat_messages(id) ON DELETE SET NULL,
    event_id integer REFERENCES public.all_events(id) ON DELETE SET NULL,
    author_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
    reporter_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
    reason text NOT NULL CHECK (reason IN ('harassment', 'sexual', 'spam', 'danger', 'other')),
    body text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    resolved_at timestamptz,
    UNIQUE (message_id, reporter_id)
);
CREATE INDEX event_chat_reports_open_idx ON public.event_chat_reports (created_at)
    WHERE resolved_at IS NULL;
CREATE INDEX event_chat_reports_event_idx ON public.event_chat_reports (event_id);
CREATE INDEX event_chat_reports_author_idx ON public.event_chat_reports (author_id);
CREATE INDEX event_chat_reports_reporter_idx ON public.event_chat_reports (reporter_id);

-- A message whose row goes (its author's account, its event) leaves no revision behind, so
-- whoever has the chat open is told to read it afresh. Everything else the API tells itself.
CREATE FUNCTION public.notify_event_chat_rows_gone() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
AS $$
BEGIN
    PERFORM pg_notify('event_chats', gone.event_id || ' reset')
    FROM (SELECT DISTINCT event_id FROM old_messages) AS gone;
    RETURN NULL;
END;
$$;
CREATE TRIGGER event_chat_messages_gone
    AFTER DELETE ON public.event_chat_messages
    REFERENCING OLD TABLE AS old_messages
    FOR EACH STATEMENT EXECUTE FUNCTION public.notify_event_chat_rows_gone();

ALTER TABLE public.event_chat_people ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_chats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_chat_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_chat_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_chat_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_chat_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_chat_people, public.event_chats, public.event_chat_messages,
    public.event_chat_reactions, public.event_chat_members, public.event_chat_blocks,
    public.event_chat_reports FROM PUBLIC;
GRANT ALL ON public.event_chat_people, public.event_chats, public.event_chat_messages,
    public.event_chat_reactions, public.event_chat_members, public.event_chat_blocks,
    public.event_chat_reports TO service_role;
