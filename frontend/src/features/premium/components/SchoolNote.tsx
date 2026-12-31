import { useTranslation } from "react-i18next";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { SchoolIcon } from "@/shared/ui/school-icon";

/** Which school a card's event or position is at: its crest and name, on the card's one small line. */
export function SchoolNote({ school }: { school: string }) {
  const { t } = useTranslation();
  const { getSchoolName } = useSchoolDirectory();
  const { school: ownSchool } = useAuthState();
  return (
    <span className="flex h-[1lh] items-center gap-1">
      <SchoolIcon school={school} className="size-3.5" />
      {/* The line is as tall as its letters, so the name gets room of its own for a g or a p. */}
      <span dir="auto" className="-my-0.5 min-w-0 truncate py-0.5">
        {school === ownSchool ? t("premium.card.yourCampus") : getSchoolName(school)}
      </span>
    </span>
  );
}
