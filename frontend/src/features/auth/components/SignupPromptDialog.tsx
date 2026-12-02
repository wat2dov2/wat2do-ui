import { useMemo, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useRequestSchool } from "@/app/client-providers";
import { AuthCard } from "@/features/auth/components/AuthCard";
import { EmailOtpForm } from "@/features/auth/components/EmailOtpForm";
import { GoogleSignInButton } from "@/features/auth/components/GoogleSignInButton";
import {
  signupPromptHighlights,
  type SignupPromptPoster,
} from "@/features/auth/lib/signupPromptHighlights";
import { eventFeedQueryOptions, useCurrentTime } from "@/features/events";
import { positionDirectoryQueryOptions } from "@/features/positions";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/shared/ui/dialog";
import { LazyImage } from "@/shared/ui/lazy-image";

const POSTER_COUNT = 3;

/**
 * The school's posters fanned out like a hand of cards. Each poster's place in
 * the fan, from -1 (left) to 1 (right), sets both how far it sits from the
 * middle and how far it tilts, so the middle one stands upright on top.
 */
function PosterFan({ posters }: { posters: SignupPromptPoster[] }) {
  const middle = (posters.length - 1) / 2;
  return (
    <div className="relative flex h-36 items-center justify-center" aria-hidden>
      {posters.map((poster, index) => {
        const place = middle === 0 ? 0 : (index - middle) / middle;
        return (
          <div
            key={poster.src}
            className={cn(
              "absolute aspect-[4/5] w-24 overflow-hidden rounded-xl bg-muted shadow-lg ring-4 ring-surface [transform:translateX(calc(var(--fan-place)*72%))_rotate(calc(var(--fan-place)*12deg))]",
              place === 0 && "z-10",
            )}
            style={{ "--fan-place": place } as CSSProperties}
          >
            {/* Fills the card: the image box has no size of its own. */}
            <LazyImage
              src={poster.src}
              fallbackSrc={poster.fallbackSrc}
              alt=""
              loading="eager"
              className="absolute inset-0"
            />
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

interface SignupPromptDialogProps {
  /** True once they sign in here, false when they close it (remembered for good). */
  onSettled: (signedIn: boolean) => void;
}

/**
 * The dismissible sign-up popup: what an account opens at the school, its
 * posters and how many events and positions it has, over the sign-in card.
 * The close button, Escape, a press outside and "Not now" all dismiss it. It
 * waits for those feeds (cached by the page in most cases) so it never changes
 * size once open.
 */
export function SignupPromptDialog({ onSettled }: SignupPromptDialogProps) {
  const { t } = useTranslation();
  const school = useRequestSchool();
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
  const heading = t("auth.signupPrompt.heading");

  return (
    <Dialog open onOpenChange={(open) => !open && onSettled(false)}>
      <DialogContent variant="card" size="md" aria-describedby={undefined}>
        <DialogTitle className="sr-only">{heading}</DialogTitle>
        <AuthCard heading={heading} description={t("auth.signupPrompt.description")} media={media}>
          <GoogleSignInButton onSignedIn={signedIn} />
          <EmailOtpForm className="mt-4" focusOnMount={false} onAuthenticated={signedIn} />
          <Button type="button" variant="ghost" className="mt-2 w-full" onClick={() => onSettled(false)}>
            {t("auth.signupPrompt.notNow")}
          </Button>
        </AuthCard>
      </DialogContent>
    </Dialog>
  );
}
