import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Briefcase } from "lucide-react";
import { formatPositionDeadlineBadge, PositionDetailsDrawer, PositionTile, positionUrgencyKey } from "@/features/positions";
import { ProfileListSection } from "@/features/profile/components/ProfileListSection";
import { ROUTES } from "@/shared/constants/routes";
import { usePageClock } from "@/shared/hooks/usePageClock";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { useQuickUi } from "@/shared/store/quickUi.store";
import type { Position } from "@/shared/types";
import { ItemRow } from "@/shared/ui/item";

/** The positions the visitor saved, as rows like their events; a row opens the position in its drawer. */
export function ProfilePositionSection({ positions, isPending }: { positions: Position[]; isPending: boolean }) {
  const { t, i18n } = useTranslation();
  const { getSchoolTimezone } = useSchoolDirectory();
  const quickUi = useQuickUi();
  const pageClock = usePageClock();
  const [openId, setOpenId] = useState<number | null>(null);
  const open = positions.find((position) => position.id === openId) ?? null;

  return (
    <>
      <ProfileListSection
        title={t("profile.positions.saved")}
        rows={positions}
        isPending={isPending}
        empty={{ icon: Briefcase, text: t("positions.saved.emptyDescription"), action: { label: t("positions.allPositions"), href: ROUTES.POSITIONS } }}
        rowKey={(position) => position.id}
        renderRow={(position) => {
          const timeZone = getSchoolTimezone(position.school);
          const deadline = formatPositionDeadlineBadge(position, i18n.language, timeZone);
          // Quick UI: a saved position that has closed, or is about to, says so instead of its date.
          const urgency = quickUi ? positionUrgencyKey(position, timeZone, pageClock()) : null;
          return (
            <ItemRow
              media={<PositionTile position={position} />}
              title={position.title}
              description={[position.club_name, urgency ? t(urgency) : deadline ? t("profile.positions.deadline", { date: deadline }) : null].filter(Boolean).join(" · ")}
              target={{ onOpen: () => setOpenId(position.id) }}
            />
          );
        }}
      />
      <PositionDetailsDrawer
        positions={positions}
        onSelect={(position) => setOpenId(position.id)}
        position={open}
        onClose={() => setOpenId(null)}
      />
    </>
  );
}
