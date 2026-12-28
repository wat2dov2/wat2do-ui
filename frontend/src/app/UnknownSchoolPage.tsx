import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { AppLayout } from "@/app/AppLayout";
import { CampuslessNav } from "@/app/TopNav";
import { EmptyState } from "@/shared/feedback";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { Container } from "@/shared/layout";
import { closestSchools } from "@/shared/lib/schoolSearch";
import { SchoolPicker } from "@/shared/ui/school-picker";

interface UnknownSchoolPageProps {
  requestedSchool: string;
}

/** A subdomain no school has: every campus to pick from, the ones the address most likely meant first. */
export function UnknownSchoolPage({ requestedSchool }: UnknownSchoolPageProps) {
  const { t } = useTranslation();
  const { schools } = useSchoolDirectory();
  const closest = useMemo(() => closestSchools(schools, requestedSchool), [schools, requestedSchool]);
  const ordered = useMemo(() => [...new Set([...closest, ...schools])], [closest, schools]);
  // One name can stand for several campuses ("uoft"); then they only come first.
  const suggestion = closest.length === 1 ? closest[0]!.name : null;

  useEffect(() => {
    document.title = t("schools.unknownSubdomainDocumentTitle");
  }, [t]);

  return (
    <AppLayout nav={<CampuslessNav />} footer={null}>
      <Container size="md">
        <EmptyState
          variant="page"
          title={t("schools.unknownSubdomainTitle")}
          description={
            suggestion
              ? t("schools.unknownSubdomainSuggestion", { school: requestedSchool, suggestion })
              : t("schools.unknownSubdomainDescription", { school: requestedSchool })
          }
        />
        <SchoolPicker schools={ordered} />
      </Container>
    </AppLayout>
  );
}
