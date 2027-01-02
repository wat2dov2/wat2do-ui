import { useState } from "react";
import { useTranslation } from "react-i18next";

import { AnswerActions } from "@/features/contact/components/AnswerActions";
import { AnswerCards } from "@/features/contact/components/AnswerCards";
import { HelpCard } from "@/features/contact/components/HelpCard";
import { QuestionButtons } from "@/features/contact/components/QuestionButtons";
import { Unbroken } from "@/features/contact/components/Unbroken";
import type { SiteMessageAnswer, SiteMessageRating } from "@/features/contact/lib/siteMessage";
import { describeStep, type SiteMessageStep } from "@/features/contact/lib/steps";
import { noAnswer } from "@/features/contact/lib/unanswered";
import { eventPagePath } from "@/features/events/lib/eventUrls";
import { positionDeadlineLabel } from "@/features/positions/lib/positionDates";
import { NO_POSITION_FILTERS, usePositionFiltersStore } from "@/features/positions/store/positionFilters.store";
import { ROUTES } from "@/shared/constants/routes";
import { usePageClock } from "@/shared/hooks/usePageClock";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { Stack } from "@/shared/layout";
import { useQuickUi } from "@/shared/store/quickUi.store";
import { cn } from "@/shared/lib/utils";
import { ItemRow } from "@/shared/ui/item";
import { StepLine } from "@/shared/ui/step";
import { DateLeaf, ImageTile } from "@/shared/ui/tile";
import { formatOccurrence, getPrimaryOccurrence } from "@/shared/utils/date";
import { tileImage } from "@/shared/utils/media";
import { nameInitial } from "@/shared/utils/string";

/**
 * An event the answer names: its picture (a calendar leaf without one), name,
 * club, start and place. The row opens its page, which has the end and the
 * full address: here they made a card seven lines long on a phone.
 */
function AnswerEventRow({ event, onFollow }: { event: SiteMessageAnswer["events"][number]; onFollow: () => void }) {
  const { i18n } = useTranslation();
  const { getSchoolTimezone } = useSchoolDirectory();
  const timeZone = getSchoolTimezone(event.school);
  const image = tileImage(event.source_image_url, event.club_logo_url);
  const occurrence = getPrimaryOccurrence(event);
  return (
    <ItemRow
      variant="card"
      size="xs"
      media={
        <ImageTile
          size="lg"
          src={image?.src ?? null}
          kind={image?.kind ?? "poster"}
          fallback={occurrence ? <DateLeaf dtstartUtc={occurrence.dtstart_utc} locale={i18n.language} timeZone={timeZone} /> : null}
        />
      }
      title={<span className="line-clamp-2">{event.title}</span>}
      facts={[
        event.club,
        occurrence && formatOccurrence({ dtstart_utc: occurrence.dtstart_utc }, timeZone, i18n.language),
        event.location && <span className="block truncate">{event.location}</span>,
      ].filter(Boolean)}
      target={{ href: eventPagePath(event.id), onFollow }}
    />
  );
}

/**
 * A role the answer names: its club's picture (the club's initial without one),
 * its name, club and deadline. A role has no page of its own, so the row opens
 * the positions page searched for it, as "Latest" does there.
 */
function AnswerPositionRow({ position, onFollow }: { position: SiteMessageAnswer["positions"][number]; onFollow: () => void }) {
  const { t, i18n } = useTranslation();
  const { getSchoolTimezone } = useSchoolDirectory();
  const pageClock = usePageClock();
  const quickUi = useQuickUi();
  const searchFor = usePositionFiltersStore((state) => state.searchFor);
  const deadline = positionDeadlineLabel(position, { t, locale: i18n.language, timeZone: getSchoolTimezone(position.school), now: pageClock(), inWords: quickUi });
  return (
    <ItemRow
      variant="card"
      size="xs"
      media={
        <ImageTile
          size="lg"
          src={position.club_logo_url ?? null}
          kind="logo"
          fallback={<span className="text-lg font-medium text-muted-foreground">{nameInitial(position.club_name)}</span>}
        />
      }
      title={<span className="line-clamp-2">{position.title}</span>}
      facts={[position.club_name, deadline].filter(Boolean)}
      target={{
        href: ROUTES.POSITIONS,
        onFollow: () => {
          searchFor(position.title, NO_POSITION_FILTERS);
          onFollow();
        },
      }}
    />
  );
}

/** What a visitor reads when only a person will answer: why, and what they can do. */
function NoAnswerText({ answer, onAskAgain }: { answer: SiteMessageAnswer; onAskAgain?: () => void }) {
  const { t, i18n } = useTranslation();
  const { text, canAskAgain, needsEmail } = noAnswer(answer, t, i18n.language);
  return (
    <>
      <p>
        <span className="block">{text}</span>
        {needsEmail ? <span className="block">{t("siteMessage.leaveEmail")}</span> : null}
      </p>
      {canAskAgain && onAskAgain ? <QuestionButtons questions={[t("siteMessage.askAgain")]} onAsk={onAskAgain} /> : null}
    </>
  );
}

interface MessageAnswerProps {
  /** Null while it is on its way. */
  answer: SiteMessageAnswer | null;
  /** What is being done about it now, or was last. */
  step: SiteMessageStep | null;
  /** Says that an AI writes it: only the conversation's first answer does. */
  labelled: boolean;
  /** What the visitor thinks of it. */
  rating: SiteMessageRating | null;
  onRate: (messageId: string, rating: SiteMessageRating | null) => Promise<void>;
  /** Runs as the visitor follows a link in it. */
  onFollow: () => void;
  /** Whether the chat has shown this answer's card of help before. */
  helpRepeated: boolean;
  /** Sends a question to ask next; only the newest answer offers any. */
  onAsk?: (question: string) => void;
  /** Sends the message once more, in the newest answer alone. */
  onAskAgain?: () => void;
}

/**
 * What follows a visitor's message: what is being done about it while the
 * answer is on its way, then Minnie's words with a card for everything they
 * name that opens and what to do with it all, or why only a person will answer.
 */
export function MessageAnswer({ answer, step, labelled, rating, onRate, onFollow, helpRepeated, onAsk, onAskAgain }: MessageAnswerProps) {
  const { t, i18n } = useTranslation();
  // An answer that was there before the panel opened comes with the panel.
  const [wasAwaited] = useState(answer === null);
  const byPerson = answer?.reply === null;
  const stepLine = step && wasAwaited ? <StepLine {...describeStep(step, t, i18n.language)} leaving={answer !== null} /> : null;

  return (
    <Stack gap={1}>
      {labelled && !byPerson ? <span className="text-xs text-muted-foreground">{t("siteMessage.name")}</span> : null}
      {/* The steps and the answer that takes their place share one spot, so neither moves the other. */}
      <div className="grid *:col-start-1 *:row-start-1 *:min-w-0">
        {answer === null ? <span className="sr-only">{t("siteMessage.writing")}</span> : null}
        {stepLine ?? (answer === null ? <div className="h-[1lh]" /> : null)}
        {answer === null ? null : (
          <Stack gap={3} className={cn(wasAwaited && "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-(--motion-base)")}>
            {byPerson ? (
              <NoAnswerText answer={answer} onAskAgain={onAskAgain} />
            ) : (
              <p dir="auto" className="text-start whitespace-pre-wrap wrap-anywhere"><Unbroken text={answer.reply ?? ""} /></p>
            )}
            <Stack gap={2} className="empty:hidden">
              <HelpCard cards={answer.cards} repeated={helpRepeated} />
              {answer.events.map((event) => <AnswerEventRow key={`event-${event.id}`} event={event} onFollow={onFollow} />)}
              {answer.positions.map((position) => <AnswerPositionRow key={`position-${position.id}`} position={position} onFollow={onFollow} />)}
              <AnswerCards answer={answer} onFollow={onFollow} />
            </Stack>
            {byPerson ? null : <AnswerActions answer={answer} rating={rating} onRate={onRate} />}
            {onAsk && answer.cards.questions.length > 0 ? <QuestionButtons questions={answer.cards.questions} onAsk={onAsk} /> : null}
          </Stack>
        )}
      </div>
    </Stack>
  );
}
