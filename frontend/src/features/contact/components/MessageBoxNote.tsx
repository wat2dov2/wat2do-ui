import { useTranslation } from "react-i18next";

import { controlBox } from "@/shared/config/controlBox";

/** How much of a message's room is left when its length begins to show. */
const COUNTED_FROM = 0.9;

/**
 * One small line under the message box: that the last message is still being
 * answered, or how much more this one can hold.
 */
export function MessageBoxNote({ length, isHeld }: { length: number; isHeld: boolean }) {
  const { t, i18n } = useTranslation();
  const maximum = controlBox.siteMessages.maximumBodyLength;
  const number = new Intl.NumberFormat(i18n.language);
  const isCounted = length >= maximum * COUNTED_FROM;
  const full = length >= maximum ? t("siteMessage.full") : null;
  const words = isHeld ? t("siteMessage.held") : full;

  return (
    <div className="flex justify-between gap-3 px-3 text-xs text-muted-foreground">
      {/* There before its words, which a screen reader then says. */}
      <p role="status">{words ? <span className="block pt-2">{words}</span> : null}</p>
      {isCounted ? <p dir="ltr" className="shrink-0 pt-2 tabular-nums">{`${number.format(length)} / ${number.format(maximum)}`}</p> : null}
    </div>
  );
}
