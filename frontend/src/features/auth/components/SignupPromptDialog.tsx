import { useMemo, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useRequestSchool } from "@/app/client-providers";
import { AuthCard } from "@/features/auth/components/AuthCard";
import { EmailOtpForm } from "@/features/auth/components/EmailOtpForm";
import { GoogleSignInButton } from "@/features/auth/components/GoogleSignInButton";
import { onlyInstagramReader } from "@/features/auth/lib/signupPromptClaim";
import {
  signupPromptHighlights,
  type SignupPromptPoster,
} from "@/features/auth/lib/signupPromptHighlights";
import { eventFeedQueryOptions, useCurrentTime } from "@/features/events";
import { positionDirectoryQueryOptions } from "@/features/positions";
import { dailyReadsQueryOptions } from "@/shared/api/metaApi";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { cn } from "@/shared/lib/utils";
import { Dialog, DialogContent, DialogTitle } from "@/shared/ui/dialog";
import { LazyImage } from "@/shared/ui/lazy-image";
import { InstagramIcon } from "@/shared/ui/platform-icons";
import { TapTooltip } from "@/shared/ui/tooltip";
import { floorCount } from "@/shared/utils/count";

const POSTER_COUNT = 3;

/**
 * The school's posters fanned out like a hand of cards. Each poster's place in
 * the fan, from -1 (left) to 1 (right), sets both how far it sits from the
 * middle and how far it tilts, so the middle one stands upright on top. Each
 * says above it which Instagram account posted it.
 */
function PosterFan({ posters }: { posters: SignupPromptPoster[] }) {
  const middle = (posters.length - 1) / 2;
  return (
    <div className="relative flex h-40 items-center justify-center" aria-hidden>
      {posters.map((poster, index) => {
        const place = middle === 0 ? 0 : (index - middle) / middle;
        return (
          <div
            key={poster.src}
            className={cn(
              "absolute w-24 overflow-hidden rounded-xl bg-surface-elevated shadow-lg ring-4 ring-surface [transform:translateX(calc(var(--fan-place)*72%))_rotate(calc(var(--fan-place)*12deg))]",
              place === 0 && "z-10",
            )}
            style={{ "--fan-place": place } as CSSProperties}
          >
            {poster.handle ? (
              <p className="flex h-5 items-center gap-1 px-1.5 text-[10px] font-medium text-foreground">
                <InstagramIcon className="size-2.5 shrink-0" />
                <span className="truncate" dir="ltr">{poster.handle}</span>
              </p>
            ) : null}
            <div className="relative aspect-[4/5] bg-muted">
              {/* Fills the card: the image box has no size of its own. */}
              <LazyImage
                src={poster.src}
                fallbackSrc={poster.fallbackSrc}
                alt=""
                loading="eager"
                className="absolute inset-0"
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Highlight({ value, label }: { value: number; label: string }) {
  const { i18n } = useTranslation();
  return (
    <div className="flex-1 rounded-xl bg-primary/10 px-3 py-2 text-center">
      <p className="text-2xl font-semibold text-primary tabular-nums">
        {new Intl.NumberFormat(i18n.language).format(value)}
      </p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}

/** What scraping social media every day costs, and who pays for it (Tony, 2026-12-24). */
function ScrapingStory() {
  const { t, i18n } = useTranslation();
  const { schools } = useSchoolDirectory();
  const { data: reads } = useQuery(dailyReadsQueryOptions());
  const number = (value: number) => floorCount(value).toLocaleString(i18n.language);
  return (
    <div className="w-[min(20rem,calc(100vw-3rem))] space-y-2 py-1.5 text-start text-sm leading-snug text-muted-foreground">
      <p className="font-semibold text-foreground">{t("auth.signupPrompt.story.title")}</p>
      <p>
        {t("auth.signupPrompt.story.effort")}
        {/* Left out while a count is missing or reads zero, as after a day without reads. */}
        {reads?.instagram_profiles && reads.campus_websites
          ? ` ${t("auth.signupPrompt.story.reads", {
              profiles: number(reads.instagram_profiles),
              websites: number(reads.campus_websites),
            })}`
          : null}
      </p>
      {schools.length > 1 ? <p>{t("auth.signupPrompt.story.cost", { schools: number(schools.length) })}</p> : null}
      <p>{t("auth.signupPrompt.story.money")}</p>
    </div>
  );
}

interface SignupPromptDialogProps {
  /** True once they sign in here, false when they close it (remembered for good). */
  onSettled: (signedIn: boolean) => void;
}

/**
 * The dismissible sign-up popup: the school's posters, how many events and
 * positions it has and that Wat2Do scrapes social media every day to find them
 * (Tony, 2026-12-29; hovering or tapping that tells its story), over the
 * sign-in card.
 * Only its close button dismisses it (Tony 2026-12-09: a press outside or
 * Escape no longer does; no "Not now" button, Tony 2026-12-02). It
 * waits for those feeds (cached by the page in most cases) so it never changes
 * size once open.
 */
export function SignupPromptDialog({ onSettled }: SignupPromptDialogProps) {
  const { t } = useTranslation();
  const school = useRequestSchool();
  const { getSchoolName } = useSchoolDirectory();
  const events = useQuery(eventFeedQueryOptions(school));
  const positions = useQuery(positionDirectoryQueryOptions(school));
  const now = useCurrentTime();
  const highlights = useMemo(
    () => (now === null ? null : signupPromptHighlights(events.data?.items ?? [], now, POSTER_COUNT)),
    [events.data, now],
  );

  if (!highlights || events.isPending || positions.isPending) return null;

  const signedIn = () => onSettled(true);
  const positionCount = positions.data?.items.length ?? 0;
  const media =
    highlights.posters.length > 0 || highlights.eventCount > 0 || positionCount > 0 ? (
      <div className="space-y-4">
        {highlights.posters.length > 0 ? <PosterFan posters={highlights.posters} /> : null}
        <div className="flex gap-3">
          {highlights.eventCount > 0 ? (
            <Highlight value={highlights.eventCount} label={t("auth.signupPrompt.upcomingEvents")} />
          ) : null}
          {positionCount > 0 ? (
            <Highlight value={positionCount} label={t("auth.signupPrompt.openPositions")} />
          ) : null}
        </div>
      </div>
    ) : null;
  const claim = t(onlyInstagramReader(school) ? "auth.signupPrompt.onlyClaim" : "auth.signupPrompt.claim", { school: getSchoolName(school) });

  return (
    <Dialog open onOpenChange={(open) => !open && onSettled(false)}>
      <DialogContent
        variant="card"
        size="md"
        closesOnlyFromCloseButton
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          // The dialog itself, not its first button: focusing the claim would open its story over the popup.
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
      >
        <DialogTitle className="sr-only">{claim}</DialogTitle>
        <AuthCard
          heading={
            <TapTooltip content={<ScrapingStory />} stays>
              <button type="button" className="block w-full cursor-help text-start text-2xl leading-snug font-bold text-balance underline decoration-muted-foreground decoration-dotted decoration-2 underline-offset-4">
                {claim}
              </button>
            </TapTooltip>
          }
          description={t("auth.signupPrompt.description")}
          media={media}
        >
          <GoogleSignInButton onSignedIn={signedIn} />
          <EmailOtpForm className="mt-4" focusOnMount={false} onAuthenticated={signedIn} />
        </AuthCard>
      </DialogContent>
    </Dialog>
  );
}
