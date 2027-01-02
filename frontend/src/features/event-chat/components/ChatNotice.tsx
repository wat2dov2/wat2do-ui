import { CalendarClock, CalendarX, Hourglass, MapPin, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { ApiEventChatRoom } from "@/shared/generated";

/** What the event itself went through since people began to talk about it, over what they say. */
export function ChatNotice({ room, ended, formatMoment, formatDay }: {
  room: ApiEventChatRoom;
  /** All of its dates are over. */
  ended: boolean;
  formatMoment: (at: string) => string;
  formatDay: (at: string) => string;
}) {
  const { t } = useTranslation();
  const { cancelled, moved, over, closes_at: closesAt } = room;
  const lines: { icon: LucideIcon; words: string }[] = [];
  if (cancelled) lines.push({ icon: CalendarX, words: t("eventChat.notice.cancelled") });
  if (!cancelled && moved?.starts_at) lines.push({ icon: CalendarClock, words: t("eventChat.notice.movedTime", { time: formatMoment(moved.starts_at) }) });
  if (!cancelled && moved?.location) lines.push({ icon: MapPin, words: t("eventChat.notice.movedPlace", { place: moved.location }) });
  if (ended && !over && !cancelled) lines.push({ icon: Hourglass, words: t("eventChat.notice.ended", { date: formatDay(closesAt) }) });
  if (lines.length === 0) return null;
  return (
    <ul className="shrink-0 space-y-1 border-b border-border bg-secondary px-4 py-2.5 text-sm text-secondary-foreground">
      {lines.map(({ icon: Icon, words }) => (
        <li key={words} className="flex items-start gap-2">
          <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
          <span>{words}</span>
        </li>
      ))}
    </ul>
  );
}
