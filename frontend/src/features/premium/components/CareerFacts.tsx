import { Building2, GraduationCap } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { EventFact } from "@/features/events/components/EventDetailsSections";
import type { CareerEvent, CareerPosition } from "@/features/premium/api/premium.api";
import { careerBadges, companyLine } from "@/features/premium/lib/careerCard";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";

/** What an open event's details add on a list of many schools: its school, whether others can come, and the companies. */
export function CareerEventFacts({ event }: { event: CareerEvent }) {
  const { t, i18n } = useTranslation();
  const { getSchoolName } = useSchoolDirectory();
  const { school: ownSchool } = useAuthState();
  const companies = companyLine(event.companies, i18n.language, t);
  return (
    <>
      <EventFact icon={GraduationCap}>{getSchoolName(event.school)}</EventFact>
      {careerBadges(event, ownSchool, t).map((badge) => (
        <EventFact key={badge.text} icon={badge.icon}>{badge.tooltip}</EventFact>
      ))}
      {companies ? <EventFact icon={Building2}>{companies}</EventFact> : null}
    </>
  );
}

/** An open position's school, and whether students of others can apply. */
export function CareerPositionSchool({ position }: { position: CareerPosition }) {
  const { t } = useTranslation();
  const { getSchoolName } = useSchoolDirectory();
  const { school: ownSchool } = useAuthState();
  return (
    <>
      {getSchoolName(position.school)}
      {careerBadges(position, ownSchool, t).map((badge) => (
        <span key={badge.text} className="block">{badge.tooltip}</span>
      ))}
    </>
  );
}
