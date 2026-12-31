import { useState } from "react";
import { Briefcase } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { SiteMessageAnswer } from "@/features/contact/lib/siteMessage";
import { eventPagePath } from "@/features/events/lib/eventUrls";
import { NO_POSITION_FILTERS, usePositionFiltersStore } from "@/features/positions/store/positionFilters.store";
import { ROUTES } from "@/shared/constants/routes";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { Stack } from "@/shared/layout";
import { cn } from "@/shared/lib/utils";
import { ItemRow } from "@/shared/ui/item";
import { DateLeaf, IconTile, ImageTile } from "@/shared/ui/tile";
import { TypingDots } from "@/shared/ui/typing-dots";
import { formatOccurrence, getPrimaryOccurrence } from "@/shared/utils/date";
import { tileImage } from "@/shared/utils/media";

/** An event the answer names: its picture (a calendar leaf without one), name, time and place. The row opens its page. */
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
      facts={[occurrence && formatOccurrence(occurrence, timeZone, i18n.language), event.location].filter(Boolean)}
      target={{ href: eventPagePath(event.id), onFollow }}
    />
  );
}

/** An open role the answer names. A role has no page of its own, so the row opens the positions page searched for it, as "Latest" does there. */
function AnswerPositionRow({ position, onFollow }: { position: SiteMessageAnswer["positions"][number]; onFollow: () => void }) {
  const searchFor = usePositionFiltersStore((state) => state.searchFor);
  return (
    <ItemRow
      variant="card"
      size="xs"
      media={<IconTile icon={Briefcase} />}
      title={position.title}
      description={<span dir="auto">{position.club}</span>}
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

interface MessageAnswerProps {
  /** Null while it is on its way. */
  answer: SiteMessageAnswer | null;
  /** Says that an AI writes it: only the conversation's first answer does. */
  labelled: boolean;
  /** Runs as the visitor follows a link in it. */
  onFollow: () => void;
}

/**
 * What follows a visitor's message: dots while the answer is on its way, then
 * the AI's words with the events and open roles they name, or the one line that
 * says a person will answer.
 */
export function MessageAnswer({ answer, labelled, onFollow }: MessageAnswerProps) {
  const { t } = useTranslation();
  // An answer that was there before the panel opened comes with the panel.
  const [wasAwaited] = useState(answer === null);
  const byPerson = answer?.reply === null;

  return (
    <Stack gap={1}>
      {labelled && !byPerson ? <span className="text-xs text-muted-foreground">{t("siteMessage.aiHelper")}</span> : null}
      {answer === null ? (
        <TypingDots label={t("siteMessage.writing")} />
      ) : (
        <Stack gap={3} className={cn(wasAwaited && "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200")}>
          {byPerson ? (
            <p>
              <span className="block">{t("siteMessage.received")}</span>
              {answer.can_write_back ? null : <span className="block">{t("siteMessage.leaveEmail")}</span>}
            </p>
          ) : (
            <p dir="auto" className="text-start whitespace-pre-wrap wrap-anywhere">{answer.reply}</p>
          )}
          {answer.events.length + answer.positions.length > 0 ? (
            <Stack gap={2}>
              {answer.events.map((event) => <AnswerEventRow key={`event-${event.id}`} event={event} onFollow={onFollow} />)}
              {answer.positions.map((position) => <AnswerPositionRow key={`position-${position.id}`} position={position} onFollow={onFollow} />)}
            </Stack>
          ) : null}
        </Stack>
      )}
    </Stack>
  );
}
