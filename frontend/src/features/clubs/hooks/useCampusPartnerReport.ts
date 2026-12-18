import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { campusPartnerReportQueryOptions } from "@/features/clubs/api/clubs.api";
import { shiftMonth } from "@/features/clubs/lib/campusPartners";
import { QP } from "@/shared/constants/queryParams";

/**
 * A campus partner's monthly report, for the month its address names
 * (`?month=YYYY-MM`, else the school's current month), and moving between months.
 */
export function useCampusPartnerReport(token: string) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const month = searchParams.get(QP.MONTH);
  const report = useQuery(campusPartnerReportQueryOptions(token, month));
  const data = report.data;

  const goToMonth = (by: number) => {
    if (!data) return;
    const query = new URLSearchParams(searchParams.toString());
    query.set(QP.MONTH, shiftMonth(data.month, by));
    router.replace(`${pathname}?${query}`, { scroll: false });
  };

  return {
    report: data,
    isError: report.isError,
    retry: () => void report.refetch(),
    hasPreviousMonth: Boolean(data && data.month > data.first_month),
    hasNextMonth: Boolean(data && !data.month_to_date),
    goToMonth,
  };
}
