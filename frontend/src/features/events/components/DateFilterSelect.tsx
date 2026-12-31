import { useState } from "react";
import { useTranslation } from "react-i18next";
import { format } from "date-fns";
import { Button } from "@/shared/ui/button";
import { ChevronDown } from "lucide-react";
import { Calendar } from "@/shared/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/shared/ui/popover";
import type { EventDateFilter } from "@/shared/types";
import { useCoarsePointer } from "@/shared/hooks/useCoarsePointer";
import { parseLocalDateValue, schoolCalendarDate } from "@/shared/utils/date";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { dateTimeFormat } from "@/shared/utils/dateTimeFormat";

interface DateFilterSelectProps {
  school: string;
  value: EventDateFilter;
  /** The first and last day picked under Custom; the same day twice is that day alone. */
  customDate: string;
  customDateEnd: string;
  onChange: (value: EventDateFilter, firstDate?: string, lastDate?: string) => void;
}

const DATE_FILTER_OPTIONS: EventDateFilter[] = [
  "any",
  "today",
  "tomorrow",
  "thisWeek",
  "thisWeekend",
  "nextWeek",
  "custom",
];

const dateValue = (day: Date) => format(day, "yyyy-MM-dd");

/** Two picked days in calendar order, whichever was picked first. */
function inOrder(day: Date, other: Date): [Date, Date] {
  return other < day ? [other, day] : [day, other];
}

/** The days as the calendar marks them; a day alone has no `to`, so it shows as one picked day. */
function calendarRange(day: Date, other: Date) {
  const [from, to] = inOrder(day, other);
  return { from, to: dateValue(from) === dateValue(to) ? undefined : to };
}

export function DateFilterSelect({
  school,
  value,
  customDate,
  customDateEnd,
  onChange,
}: DateFilterSelectProps) {
  const { t, i18n } = useTranslation();
  const { schoolBySlug } = useSchoolDirectory();
  const timeZone = schoolBySlug.get(school)?.timezone;
  const firstSelectableDate = timeZone
    ? parseLocalDateValue(schoolCalendarDate(new Date(), timeZone).toISOString().slice(0, 10))
    : undefined;
  const [open, setOpen] = useState(false);
  const [showCustomPicker, setShowCustomPicker] = useState(false);
  // The day picked first, until the second one ends the choice.
  const [firstDay, setFirstDay] = useState<Date>();
  const [pointedDay, setPointedDay] = useState<Date>();
  const coarsePointer = useCoarsePointer();
  const pickedFirst = parseLocalDateValue(customDate);
  const pickedLast = parseLocalDateValue(customDateEnd);
  const active = value !== "any";
  const dayFormat = dateTimeFormat(i18n.language || "en-US", { month: "short", day: "numeric", year: "numeric" });
  const selectedLabel = value === "custom" && pickedFirst && pickedLast
    ? dayFormat.formatRange(pickedFirst, pickedLast).replace(/\s*[\u2013\u2014]\s*/g, " - ")
    : t(`events.dateFilter.${value}`);

  const pickDays = (day: Date, other: Date) => {
    const [first, last] = inOrder(day, other);
    onChange("custom", dateValue(first), dateValue(last));
    setFirstDay(undefined);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) setShowCustomPicker(false);
    // Closed after one day: that day is the choice.
    else if (firstDay) pickDays(firstDay, firstDay);
  };

  const handleOptionSelect = (nextValue: EventDateFilter) => {
    if (nextValue === "custom") {
      setShowCustomPicker(true);
      return;
    }
    onChange(nextValue);
    setOpen(false);
  };

  const handleDayPick = (day: Date) => {
    if (!firstDay) {
      setFirstDay(day);
      setPointedDay(undefined);
      return;
    }
    pickDays(firstDay, day);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger activation="click" asChild>
        <Button
          activation="click"
          type="button"
          size="sm"
          variant={active ? "primary" : "outline"}
          role="combobox"
          aria-label={t("events.dateFilter.label")}
          aria-expanded={open}
          aria-haspopup="listbox"
        >
          {selectedLabel}
          <ChevronDown aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        data-activation="click"
        variant={showCustomPicker ? "default" : "menu"}
        className={showCustomPicker ? "w-auto p-0" : undefined}
        align="start"
      >
        {showCustomPicker ? (
          <>
            <Calendar
              mode="range"
              selected={firstDay
                ? calendarRange(firstDay, pointedDay ?? firstDay)
                : pickedFirst && pickedLast && calendarRange(pickedFirst, pickedLast)}
              onSelect={(_, day) => handleDayPick(day)}
              // Once a day is picked, the days up to the one under the mouse show as the range they would make.
              onDayMouseEnter={coarsePointer ? undefined : setPointedDay}
              defaultMonth={pickedFirst}
              disabled={firstSelectableDate ? { before: firstSelectableDate } : undefined}
              autoFocus
            />
            {/* As wide as the calendar, however long the words are. */}
            <p aria-live="polite" className="w-0 min-w-full px-3 pb-3 text-center text-xs text-muted-foreground">
              {t(firstDay ? "events.dateFilter.lastDay" : "events.dateFilter.firstDay")}
            </p>
          </>
        ) : (
          <div role="listbox" aria-label={t("events.dateFilter.label")}>
            {DATE_FILTER_OPTIONS.map((option) => (
              <Button
                activation="click"
                key={option}
                type="button"
                role="option"
                size="sm"
                variant={value === option ? "primary" : "ghost"}
                aria-selected={value === option}
                className="w-full justify-start"
                onClick={() => handleOptionSelect(option)}
              >
                {t(`events.dateFilter.${option}`)}
              </Button>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
