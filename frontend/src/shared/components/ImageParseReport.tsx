import { useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Check, CheckCircle2, Circle } from "lucide-react";
import type { ImageParse, ImageParseProgress } from "@/shared/hooks/useImageParse";
import { Stack } from "@/shared/layout";
import { Alert, AlertDescription, AlertTitle } from "@/shared/ui/alert";
import { Item, ItemActions, ItemContent, ItemGroup, ItemMedia, ItemTitle } from "@/shared/ui/item";
import { Spinner } from "@/shared/ui/spinner";
import type { PosterDetail } from "@/shared/utils/posterDetails";

/**
 * What reading a poster is doing now, and once it was read, what it said.
 * Nothing before the first poster, and nothing after one that could not be read.
 */
export function ImageParseReport({ imageParse: { progress, details } }: { imageParse: ImageParse }) {
  if (progress) return <ParseSteps progress={progress} />;
  return details ? <PosterDetails details={details} /> : null;
}

type StepState = "done" | "now" | "next";

/** The poster, and the two steps a visitor waits for: it is sent, then it is read. */
function ParseSteps({ progress: { preview, sent } }: { progress: ImageParseProgress }) {
  const { t, i18n } = useTranslation();
  const isSent = sent === 1;
  const uploading = t("forms.poster.uploading");
  const reading = t("forms.poster.reading");

  return (
    <Stack gap={4} align="center" className="w-full">
      <img
        src={preview}
        alt={t("qrCode.posterPreview")}
        className="max-h-64 max-w-full rounded-xl border border-border object-contain"
      />
      <p role="status" className="sr-only">{isSent ? reading : uploading}</p>
      <ItemGroup role="list" className="w-full">
        <ParseStep state={isSent ? "done" : "now"} label={uploading}>
          {isSent ? null : new Intl.NumberFormat(i18n.language, { style: "percent" }).format(sent)}
        </ParseStep>
        <ParseStep state={isSent ? "now" : "next"} label={reading} />
      </ItemGroup>
    </Stack>
  );
}

function ParseStep({ state, label, children }: { state: StepState; label: string; children?: string | null }) {
  const { t } = useTranslation();
  return (
    <Item size="sm" role="listitem" aria-current={state === "now" ? "step" : undefined}>
      <ItemMedia>
        {state === "done" ? (
          <CheckCircle2 role="img" aria-label={t("common.done")} className="size-5 text-success" />
        ) : state === "now" ? (
          <Spinner aria-hidden className="size-5 motion-reduce:animate-none" />
        ) : (
          <Circle aria-hidden className="size-5 text-muted-foreground" />
        )}
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{label}</ItemTitle>
      </ItemContent>
      {children ? (
        <ItemActions>
          <span className="text-sm tabular-nums text-muted-foreground">{children}</span>
        </ItemActions>
      ) : null}
    </Item>
  );
}

/** What the form took from the poster, ticked, with what to look at marked. */
function PosterDetails({ details }: { details: PosterDetail[] }) {
  const { t } = useTranslation();
  const titleId = useId();
  const box = useRef<HTMLDivElement>(null);
  // The upload button had the focus and is gone: reading goes on from here.
  useEffect(() => box.current?.focus(), []);

  return (
    <div ref={box} role="group" aria-labelledby={titleId} tabIndex={-1} className="outline-none">
      <Alert variant="success" role={undefined}>
        <CheckCircle2 aria-hidden />
        <AlertTitle id={titleId} className="leading-snug">{t("forms.poster.filled")}</AlertTitle>
        <AlertDescription>
          <dl className="mt-1 grid gap-1">
            {details.map(({ field, value, unsure }) => (
              <div key={field} className="flex items-start gap-2">
                {value && !unsure ? (
                  <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
                ) : (
                  <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
                )}
                <dt className="shrink-0 font-medium text-foreground">{t(`forms.poster.${field}`)}</dt>
                <dd className="min-w-0 break-words">
                  {value ? (unsure ? t("forms.poster.unsure", { value }) : value) : t("forms.poster.missing")}
                </dd>
              </div>
            ))}
          </dl>
        </AlertDescription>
      </Alert>
    </div>
  );
}
