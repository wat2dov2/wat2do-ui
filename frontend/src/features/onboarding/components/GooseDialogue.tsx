import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/button";
import { GOOSE_IMAGE_PATH } from "../constants";
import { useTypewriter } from "@/shared/hooks/useTypewriter";
import { SkeletonLine } from "@/shared/ui/skeleton";
import { Spinner } from "@/shared/ui/spinner";

interface GooseDialogueProps {
  /** What the goose says, typed out; a placeholder line until there is one. */
  message?: string;
  onBack?: () => void;
  onNext: () => void;
  nextLabel?: string;
  showBack?: boolean;
  /** Going on is under way (a save), so the button turns until it is done. */
  isNextBusy?: boolean;
  /** The step still waits for its answer. */
  isNextDisabled?: boolean;
}

export function GooseDialogue({
  message,
  onBack,
  onNext,
  nextLabel,
  showBack = true,
  isNextBusy = false,
  isNextDisabled = false,
}: GooseDialogueProps) {
  const { t } = useTranslation();
  const { displayed, done, skip } = useTypewriter(message ?? "");
  const resolvedNextLabel = nextLabel ?? t("common.continue");

  return (
    <div className="w-full max-w-2xl mx-auto">
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4 shadow-sm">
        <img
          src={GOOSE_IMAGE_PATH}
          alt={t("onboarding.gooseName")}
          className="size-12 object-contain shrink-0"
        />

        {message === undefined ? (
          <p className="text-start text-lg leading-relaxed">
            <SkeletonLine className="w-2/3" />
          </p>
        ) : (
        <p
          className="text-start text-lg text-foreground leading-relaxed cursor-pointer"
          role={!done ? "button" : undefined}
          tabIndex={!done ? 0 : undefined}
          onMouseDown={!done ? skip : undefined}
          onKeyDown={
            !done
              ? (e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    skip();
                  }
                }
              : undefined
          }
        >
          {displayed}
          {!done && <span className="inline-block w-[2px] h-[1em] bg-foreground align-text-bottom ml-px animate-pulse" />}
        </p>
        )}

        <div className="flex items-center gap-2">
          {showBack && onBack && (
            <Button type="button" variant="outline" size="sm" onMouseDown={onBack}>
              {t("common.back")}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            disabled={isNextBusy || isNextDisabled}
            onMouseDown={onNext}
          >
            {isNextBusy ? <Spinner aria-hidden /> : null}
            {resolvedNextLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
