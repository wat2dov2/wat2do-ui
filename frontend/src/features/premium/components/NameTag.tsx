import { useTranslation } from "react-i18next";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { firstName } from "@/features/premium/lib/premiumFormat";
import { useRequestSchool } from "@/app/client-providers";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { cn } from "@/shared/lib/utils";

/**
 * The sticker everyone wears at a career event, with the student's own name and
 * school on it, in their school's colours. It is paper, white around the edge in both themes, and
 * it stands a little crooked, as stickers do.
 */
export function NameTag({ landing = false, className }: {
  /** It has just been stuck on: it drops into place. */
  landing?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const { userFullName, userEmail, school } = useAuthState();
  const requestSchool = useRequestSchool();
  const { getSchoolName } = useSchoolDirectory();
  return (
    <div aria-hidden="true" data-slot="name-tag" data-landing={landing || undefined} className={cn("name-tag w-full select-none", className)}>
      <div className="rounded-[1.75rem] bg-white p-1.5">
        <div className="flex flex-col overflow-hidden rounded-[1.4rem] text-center">
          <div className="bg-school-marker px-4 pt-4 pb-3 text-school-marker-foreground">
            <p className="text-4xl leading-none font-bold tracking-[-0.02em]">{t("premium.tag.hello")}</p>
            <p className="mt-1.5 text-base leading-none font-medium">{t("premium.tag.myNameIs")}</p>
          </div>
          <div className="flex min-h-32 flex-col items-center justify-center gap-2 px-5 py-5">
            <p className="max-w-full truncate pb-1 text-5xl leading-none font-medium tracking-[-0.03em] text-neutral-950">
              {firstName(userFullName, userEmail) ?? "\u00a0"}
            </p>
            <p className="max-w-full truncate text-sm font-medium text-neutral-600">{getSchoolName(school ?? requestSchool)}</p>
          </div>
          <div className="h-3 bg-school-marker" />
        </div>
      </div>
    </div>
  );
}
