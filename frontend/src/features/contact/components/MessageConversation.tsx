import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { MessageAnswer } from "@/features/contact/components/MessageAnswer";
import { QuestionButtons } from "@/features/contact/components/QuestionButtons";
import type { SiteMessageExchange } from "@/features/contact/hooks/useSiteMessages";
import { firstQuestions } from "@/features/contact/lib/firstQuestions";
import { isHelpPlace } from "@/features/contact/lib/help";
import type { SiteMessageRating } from "@/features/contact/lib/siteMessage";
import { eventFeedQueryOptions } from "@/features/events/api/events.api";
import { getCurrentSchool } from "@/shared/constants/schools";
import { usePageClock } from "@/shared/hooks/usePageClock";
import { Stack } from "@/shared/layout";
import { getQueryClient } from "@/shared/lib/queryClient";
import { cn } from "@/shared/lib/utils";

/** The room between the conversation and the panel's edges (`p-4`). */
const EDGE_PX = 16;
/** What has to show of an answer: its label and first line. */
const ANSWER_START_PX = 56;

/** The questions of a conversation that has not begun, chosen once as it opens, so none comes or goes under a finger. */
function FirstQuestions({ onAsk }: { onAsk: (question: string) => void }) {
  const { t } = useTranslation();
  const pageClock = usePageClock();
  const [feed] = useState(() => getQueryClient().getQueryData(eventFeedQueryOptions(getCurrentSchool()).queryKey));
  const [nowMs] = useState(pageClock);
  return <QuestionButtons questions={firstQuestions(feed?.items, nowMs, t)} onAsk={onAsk} />;
}

interface MessageConversationProps {
  exchanges: SiteMessageExchange[];
  onFollow: () => void;
  /** Sends a tapped question. */
  onAsk: (question: string) => void;
  /** Keeps what the visitor thinks of an answer. */
  onRate: (messageId: string, rating: SiteMessageRating | null) => Promise<void>;
}

/**
 * The conversation, scrolling on its own. A new message goes to the top and
 * its answer comes into the room under it, so what the visitor is reading
 * never moves, however long the answer is.
 */
export function MessageConversation({ exchanges, onFollow, onAsk, onRate }: MessageConversationProps) {
  const { t } = useTranslation();
  const scroller = useRef<HTMLDivElement>(null);
  const newestMessage = useRef<HTMLDivElement>(null);
  const newestAnswer = useRef<HTMLDivElement>(null);
  const opened = useRef(false);

  useLayoutEffect(() => {
    const smooth = opened.current && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    opened.current = true;
    if (!scroller.current || !newestMessage.current || !newestAnswer.current) return;
    scroller.current.scrollTo({
      // A message longer than the panel leaves its start behind: the answer has to show.
      top: Math.max(
        newestMessage.current.offsetTop - EDGE_PX,
        newestAnswer.current.offsetTop + ANSWER_START_PX - scroller.current.clientHeight,
      ),
      behavior: smooth ? "smooth" : "instant",
    });
  }, [exchanges.length]);

  const firstByAi = exchanges.findIndex(({ answer }) => answer?.reply !== null);
  const helpShown = exchanges.map(({ answer }) => answer?.cards.places.find(isHelpPlace));

  return (
    <div
      ref={scroller}
      role="log"
      className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain text-sm/relaxed text-pretty"
    >
      <Stack gap={6} className="p-4">
        <Stack>
          <p>{t("siteMessage.prompt")}</p>
          {exchanges.length === 0 ? <FirstQuestions onAsk={onAsk} /> : null}
        </Stack>
        {exchanges.map(({ body, step, answer, rating }, index) => {
          const newest = index === exchanges.length - 1;
          return (
            // The newest message keeps the panel's whole height (what is left of `chat`'s 36rem) for its
            // answer, also while a keyboard makes the panel shorter; the first one has it under the greeting.
            <div key={index} ref={newest ? newestMessage : undefined} className={cn(newest && index > 0 && "min-h-108")}>
              <Stack>
                <p dir="auto" className="max-w-[85%] text-start self-end rounded-2xl bg-secondary px-3.5 py-2 whitespace-pre-wrap wrap-anywhere text-secondary-foreground">{body}</p>
                <div ref={newest ? newestAnswer : undefined}>
                  <MessageAnswer
                    answer={answer}
                    step={step}
                    labelled={index === firstByAi}
                    rating={rating}
                    onRate={onRate}
                    onFollow={onFollow}
                    helpRepeated={helpShown.indexOf(helpShown[index]) < index}
                    onAsk={newest ? onAsk : undefined}
                    onAskAgain={newest ? () => onAsk(body) : undefined}
                  />
                </div>
              </Stack>
            </div>
          );
        })}
      </Stack>
    </div>
  );
}
