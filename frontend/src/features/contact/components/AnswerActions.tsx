import type { ComponentProps } from "react";
import { useMutation } from "@tanstack/react-query";
import { Check, Copy, ThumbsDown, ThumbsUp } from "lucide-react";
import { useTranslation } from "react-i18next";

import { usePlaceReader } from "@/features/contact/hooks/usePlaceReader";
import { answerText } from "@/features/contact/lib/answerText";
import type { SiteMessageAnswer, SiteMessageRating } from "@/features/contact/lib/siteMessage";
import { useTurnOnPop } from "@/shared/hooks";
import { toast } from "@/shared/hooks/use-toast";
import { useCopyText } from "@/shared/hooks/useCopyText";
import { usePageClock } from "@/shared/hooks/usePageClock";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { IconSwap } from "@/shared/ui/icon-swap";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";

/** One icon of the row, which its tooltip names. */
function ActionButton({ label, ...button }: { label: string } & Pick<ComponentProps<typeof Button>, "aria-pressed" | "onClick" | "children">) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={label} {...button} />
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

/** A thumb, filled while it is what the visitor thinks. */
function RatingButton({ icon: Icon, label, selected, onPress }: { icon: typeof ThumbsUp; label: string; selected: boolean; onPress: () => void }) {
  const pop = useTurnOnPop(selected);
  return (
    <ActionButton
      label={label}
      aria-pressed={selected}
      onClick={() => {
        pop.press();
        onPress();
      }}
    >
      <Icon className={cn(selected && "fill-current", pop.pop && "animate-success-pulse")} />
    </ActionButton>
  );
}

interface AnswerActionsProps {
  answer: SiteMessageAnswer;
  rating: SiteMessageRating | null;
  onRate: (messageId: string, rating: SiteMessageRating | null) => Promise<void>;
}

/**
 * What a visitor can do with an answer: copy it with its cards, and say
 * whether it was good. A thumb shows at once and goes back if it could not be
 * kept; pressing it again takes it back.
 */
export function AnswerActions({ answer, rating, onRate }: AnswerActionsProps) {
  const { t, i18n } = useTranslation();
  const { copied, copy } = useCopyText();
  const reader = usePlaceReader();
  const pageClock = usePageClock();
  const { getSchoolTimezone } = useSchoolDirectory();
  const { message_id: messageId } = answer;
  const change = useMutation({
    mutationFn: ({ id, to }: { id: string; to: SiteMessageRating | null }) => onRate(id, to),
    // One after the other, so the last press is the one that is kept.
    scope: { id: "site-message-rating" },
    onError: () => toast({
      description: t("siteMessage.ratingFailed"),
      variant: "destructive",
      id: "site-message-rating",
      // The panel holds the bottom corner.
      position: "top-center",
    }),
  });
  const shown = change.isPending ? change.variables.to : rating;
  const thumb = (id: string, value: SiteMessageRating) => ({
    selected: shown === value,
    onPress: () => change.mutate({ id, to: shown === value ? null : value }),
  });

  return (
    // The first icon stands under the first letter, and no two presses overlap on a touch screen.
    <div className="-ms-2 -mt-1 flex gap-0.5 pointer-coarse:gap-3">
      <ActionButton
        label={copied ? t("common.copied") : t("common.copy")}
        onClick={() => void copy(
          answerText(answer, { reader, getSchoolTimezone, t, language: i18n.language, now: pageClock() }),
          { failed: t("common.copyFailed") },
        )}
      >
        <IconSwap showAlternate={copied} icon={<Copy />} alternate={<Check />} />
      </ActionButton>
      {messageId === null ? null : (
        <>
          <RatingButton icon={ThumbsUp} label={t("siteMessage.goodResponse")} {...thumb(messageId, "good")} />
          <RatingButton icon={ThumbsDown} label={t("siteMessage.badResponse")} {...thumb(messageId, "bad")} />
        </>
      )}
    </div>
  );
}
