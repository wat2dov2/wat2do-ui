import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { Landmark } from "lucide-react";
import { AvatarStack } from "@/shared/ui/avatar-stack";
import { TapTooltip } from "@/shared/ui/tooltip";

interface NonClubHostIconProps {
  /** The host's own pictures, shown in place of the icon; left out where they are on screen already. */
  avatars?: ComponentProps<typeof AvatarStack>["avatars"];
  loading?: ComponentProps<typeof AvatarStack>["loading"];
  /** The badge around it has the keyboard's focus, which shows what it means as hovering does. */
  badgeFocused: boolean;
}

/**
 * What marks a host the campus runs: its own picture, or a building where it has
 * none (Tony, 2026-12-25). Hovering or tapping it says that it is not a club
 * (Tony, 2026-12-23). A press on it never opens the card around it.
 */
export function NonClubHostIcon({ avatars, loading, badgeFocused }: NonClubHostIconProps) {
  const { t } = useTranslation();
  const label = t("clubs.campusHostTooltip");
  return (
    <TapTooltip content={label} shown={badgeFocused}>
      <span role="img" aria-label={label} data-slot="non-club-host" data-no-card-activate className="shrink-0">
        <AvatarStack size="sm" decorative avatars={avatars ?? [{ src: null }]} loading={loading} fallback={<Landmark aria-hidden="true" className="size-3 text-muted-foreground" />} />
      </span>
    </TapTooltip>
  );
}
