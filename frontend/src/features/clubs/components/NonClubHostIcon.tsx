import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { Landmark, Megaphone } from "lucide-react";
import type { NonClubKind } from "@/features/clubs/lib/nonClubHosts";
import { AvatarStack } from "@/shared/ui/avatar-stack";
import { TapTooltip } from "@/shared/ui/tooltip";

const HOSTS = {
  campus: { Icon: Landmark, labelKey: "clubs.campusHostTooltip" },
  student_gov: { Icon: Megaphone, labelKey: "clubs.studentUnionTooltip" },
} as const satisfies Record<NonClubKind, object>;

interface NonClubHostIconProps {
  kind: NonClubKind;
  /** The host's own pictures, shown in place of the icon; left out where they are on screen already. */
  avatars?: ComponentProps<typeof AvatarStack>["avatars"];
  loading?: ComponentProps<typeof AvatarStack>["loading"];
  /** The badge around it has the keyboard's focus, which shows what it means as hovering does. */
  badgeFocused: boolean;
}

/**
 * What marks a host that is not a student club: its own picture, or where it has
 * none a building for the campus and a megaphone for a student union (Tony,
 * 2026-12-25). Hovering or tapping it says what the host is (Tony, 2026-12-23).
 * A press on it never opens the card around it.
 */
export function NonClubHostIcon({ kind, avatars, loading, badgeFocused }: NonClubHostIconProps) {
  const { t } = useTranslation();
  const { Icon, labelKey } = HOSTS[kind];
  const label = t(labelKey);
  return (
    <TapTooltip content={label} shown={badgeFocused}>
      <span role="img" aria-label={label} data-slot="non-club-host" data-organizer-kind={kind} data-no-card-activate className="shrink-0">
        <AvatarStack size="sm" decorative avatars={avatars ?? [{ src: null }]} loading={loading} fallback={<Icon aria-hidden="true" className="size-3 text-muted-foreground" />} />
      </span>
    </TapTooltip>
  );
}
