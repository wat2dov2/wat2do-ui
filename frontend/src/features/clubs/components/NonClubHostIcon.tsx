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
  /** The badge around it has the keyboard's focus, which shows what it means as hovering does. */
  badgeFocused: boolean;
}

/**
 * What stands for a host's logo when it is not a student club: a building for
 * the campus, a megaphone for the student union. Hovering or tapping it says
 * so (Tony, 2026-12-23). A press on it never opens the card around it.
 */
export function NonClubHostIcon({ kind, badgeFocused }: NonClubHostIconProps) {
  const { t } = useTranslation();
  const { Icon, labelKey } = HOSTS[kind];
  const label = t(labelKey);
  return (
    <TapTooltip content={label} shown={badgeFocused}>
      <span role="img" aria-label={label} data-slot="non-club-host" data-organizer-kind={kind} data-no-card-activate className="shrink-0">
        <AvatarStack size="sm" decorative avatars={[{ src: null }]} fallback={<Icon aria-hidden="true" className="size-3 text-muted-foreground" />} />
      </span>
    </TapTooltip>
  );
}
