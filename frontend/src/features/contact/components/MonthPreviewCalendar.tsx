import { createContext, useContext, type ComponentProps } from "react";
import type { MonthPreview } from "@/features/contact/lib/featurePreviews";
import { useRequestSchool } from "@/app/client-providers";
import { getClubCategoryConfig } from "@/shared/data/clubCategoryStyles";
import { usePageClock } from "@/shared/hooks/usePageClock";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { cn } from "@/shared/lib/utils";
import { Calendar } from "@/shared/ui/calendar";
import { schoolCalendarDate } from "@/shared/utils/date";

type CalendarProps = ComponentProps<typeof Calendar>;
type DayButton = NonNullable<NonNullable<CalendarProps["components"]>["DayButton"]>;

const DaysContext = createContext<MonthPreview["days"]>({});

/** A day's number over a dot for each kind of event on it, in the calendar view's colours. */
const DayWithEvents: DayButton = ({ day, modifiers, children }) => {
  const categories = useContext(DaysContext)[day.date.getDate()] ?? [];
  return (
    <span className={cn("flex h-7 flex-col items-center justify-center gap-0.5 rounded-lg text-xs leading-none font-medium", modifiers.today && "bg-primary text-primary-foreground")}>
      {children}
      <span className="flex h-1 gap-0.5">
        {categories.map((category) => <span key={category} className="size-1 rounded-full" style={{ background: getClubCategoryConfig(category).color }} />)}
      </span>
    </span>
  );
};

const CLASS_NAMES: CalendarProps["classNames"] = { month: "flex w-full flex-col gap-2", week: "flex w-full mt-0.5", today: "", day: "w-full p-0" };
const COMPONENTS: CalendarProps["components"] = { DayButton: DayWithEvents };

/** The site's month grid with the school's events on it, six weeks tall whatever the month. */
export function MonthPreviewCalendar({ month }: { month: MonthPreview }) {
  const now = usePageClock();
  const { getSchoolTimezone } = useSchoolDirectory();
  const today = schoolCalendarDate(now(), getSchoolTimezone(useRequestSchool()));
  return (
    <DaysContext.Provider value={month.days}>
      <Calendar
        // Without a choice to make, the grid draws its days as plain text.
        mode="single"
        fixedWeeks
        showOutsideDays={false}
        month={new Date(month.year, month.month)}
        today={new Date(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())}
        className="w-full bg-transparent p-0"
        classNames={CLASS_NAMES}
        components={COMPONENTS}
      />
    </DaysContext.Provider>
  );
}
