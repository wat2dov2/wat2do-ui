import { useTranslation } from "react-i18next";
import { Landmark } from "lucide-react";
import { Badge } from "@/shared/ui/badge";

/** Beside a campus organizer's name on its page (`useIsCampusClub`): the campus runs it, not a club. */
export function CampusOfficeBadge() {
  const { t } = useTranslation();
  return (
    <Badge variant="muted" size="lg" data-organizer-kind="campus">
      <Landmark aria-hidden="true" />
      {t("clubs.campusOffice")}
    </Badge>
  );
}
