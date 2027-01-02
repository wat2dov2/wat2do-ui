import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getReadingMap } from "@/features/admin/api/admin.api";
import { controlBox } from "@/shared/config/controlBox";
import { queryKeys } from "@/shared/lib/queryKeys";

/** How many days the map counts; null for every day since it began. */
export type ReadingWindow = 30 | null;

export function useReadingMapReport(page: string) {
  const [days, setDays] = useState<ReadingWindow>(null);
  const query = useQuery({
    queryKey: queryKeys.admin.readingMap(page, days),
    queryFn: () => getReadingMap(page, days),
    staleTime: controlBox.clientCache.adminStaleMs,
  });
  return { ...query, days, setDays };
}
