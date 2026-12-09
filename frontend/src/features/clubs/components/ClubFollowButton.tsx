import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/lib/utils";
import { useSavedClubsStore } from "@/features/clubs/store/savedClubs.store";
import { useOpenClubPanel } from "@/features/clubs/hooks/useOpenClubPanel";
import { useAccountAction } from "@/features/auth/hooks/useSignupPrompt";
import type { Club } from "@/shared/types";

type FollowButtonSize = "sm" | "default";

/**
 * Text only: the label says whether the reader follows the club, and the
 * selected fill marks it, so no icon widens the button. It never grows past
 * its container; a label too long for it (a narrow card in a long language)
 * shortens with an ellipsis instead of spilling over the card's edge.
 */
const FOLLOW_BUTTON_CLASS = "max-w-full";

function FollowLabel({ children }: { children: string }) {
  return <span className="truncate">{children}</span>;
}

interface ClubFollowButtonProps {
  club: Club;
  isSaved: boolean;
  /** The reader is on the club's team: they see their role, which opens the club panel. */
  managesClub: boolean;
  size?: FollowButtonSize;
}

/**
 * The one follow toggle for a club, on its directory card and its page. A
 * signed-out visitor gets the sign-up popup, and the club is followed once
 * they sign in.
 */
export function ClubFollowButton({ club, isSaved, managesClub, size = "default" }: ClubFollowButtonProps) {
  const { t } = useTranslation();
  const toggleSaveClub = useSavedClubsStore((state) => state.toggleSaveClub);
  const followsKnown = useSavedClubsStore((state) => state.hasLoaded);
  const openClubPanel = useOpenClubPanel();
  const toggle = () => toggleSaveClub(club.id);
  const request = useAccountAction(
    { kind: "followClub", clubId: club.id },
    // A member of the club's team already follows it.
    { ready: followsKnown, isDone: () => isSaved || managesClub, resume: toggle },
  );

  if (managesClub) {
    // Members always follow their club, so they see their role instead of a follow toggle.
    return (
      <Button
        type="button"
        variant="outline"
        size={size}
        selected
        selectionIndicator="none"
        className={FOLLOW_BUTTON_CLASS}
        onClick={() => openClubPanel(club)}
      >
        <FollowLabel>{t("clubPanel.roleOwner")}</FollowLabel>
      </Button>
    );
  }

  return (
    <Button
      type="button"
      variant="outline"
      size={size}
      selected={isSaved}
      selectionIndicator="none"
      className={FOLLOW_BUTTON_CLASS}
      onClick={() => request(toggle)}
      aria-label={isSaved ? t("clubs.saved") : t("clubs.save")}
    >
      <FollowLabel>{isSaved ? t("clubs.following") : t("clubs.follow")}</FollowLabel>
    </Button>
  );
}

/** The follow button's exact box for loading states. */
export function ClubFollowButtonPlaceholder({
  size = "default",
  className,
  ...props
}: { size?: FollowButtonSize } & Omit<ComponentProps<typeof Button>, "size" | "children" | "variant">) {
  const { t } = useTranslation();
  return (
    <Button type="button" variant="outline" size={size} tabIndex={-1} className={cn(FOLLOW_BUTTON_CLASS, className)} {...props}>
      <FollowLabel>{t("clubs.follow")}</FollowLabel>
    </Button>
  );
}
