import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle } from "lucide-react";
import type { ImageParse, ImageParseState } from "@/shared/hooks/useImageParse";
import { StepMark } from "@/shared/ui/step";
import type { PosterDetail } from "@/shared/utils/posterDetails";

const DETAIL_LABELS = {
  date: "forms.poster.date",
  startTime: "forms.startDateTime",
  place: "forms.poster.place",
} as const satisfies Record<PosterDetail["field"], string>;

/** What the reading of a poster is doing now, above the form it fills in, and then what to look at there. */
export function ImageParseReport({ imageParse: { state } }: { imageParse: ImageParse }) {
  const box = useRef<HTMLDivElement>(null);
  const isShown = state != null;
  // The upload button had the focus and is gone: reading goes on from here.
  useEffect(() => {
    if (isShown && document.activeElement === document.body) box.current?.focus();
  }, [isShown]);
  if (!state) return null;

  return (
    <div ref={box} tabIndex={-1} className="flex flex-col gap-2 text-sm outline-none">
      <ParseLine state={state} />
      {state.step === "read" && state.toCheck.length ? <DetailsToCheck details={state.toCheck} /> : null}
    </div>
  );
}

function ParseLine({ state }: { state: ImageParseState }) {
  const { t, i18n } = useTranslation();
  const isOver = state.step === "read" || state.step === "failed";
  const label = {
    sending: t("forms.poster.uploading"),
    reading: t("forms.poster.reading"),
    read: t("forms.poster.filled"),
    failed: state.step === "failed" ? state.message : "",
  }[state.step];

  return (
    <div className="flex items-start gap-2">
      {state.step === "failed" ? (
        <AlertTriangle aria-hidden className="size-5 shrink-0 text-warning" />
      ) : (
        <StepMark state={isOver ? "done" : "now"} className="shrink-0" />
      )}
      <p role="status" className="min-w-0 text-foreground">{label}</p>
      {state.step === "sending" ? (
        <span className="ms-auto tabular-nums text-muted-foreground">
          {new Intl.NumberFormat(i18n.language, { style: "percent" }).format(state.sent)}
        </span>
      ) : null}
    </div>
  );
}

function DetailsToCheck({ details }: { details: PosterDetail[] }) {
  const { t } = useTranslation();
  return (
    <dl className="grid gap-1">
      {details.map(({ field, value }) => (
        <div key={field} className="flex items-start gap-2">
          <AlertTriangle aria-hidden className="size-5 shrink-0 text-warning" />
          <dt className="shrink-0 font-medium text-foreground">{t(DETAIL_LABELS[field])}</dt>
          <dd className="min-w-0 break-words text-muted-foreground">
            {value ? t("forms.poster.unsure", { value }) : t("forms.poster.missing")}
          </dd>
        </div>
      ))}
    </dl>
  );
}
