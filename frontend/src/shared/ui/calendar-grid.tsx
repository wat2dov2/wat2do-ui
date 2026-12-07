// fallow-ignore-file duplicate-export
"use client"

import * as React from "react"
import {
  DayPicker,
  type DayButton,
} from "react-day-picker"
import { useTranslation } from "react-i18next"

import { cn } from "@/shared/lib/utils"
import { Button, buttonVariants } from "@/shared/ui/button"
import { ChevronLeftIcon, ChevronRightIcon, ChevronDown } from "lucide-react"

function CalendarGrid({
  className,
  classNames,
  showOutsideDays = true,
  captionLayout = "label",
  buttonVariant = "outline",
  formatters,
  labels,
  components,
  ...props
}: React.ComponentProps<typeof DayPicker> & {
  buttonVariant?: React.ComponentProps<typeof Button>["variant"]
}) {
  const { t, i18n } = useTranslation()
  const dateText = useCalendarDateText(i18n.language)
  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      className={cn(
        "p-2 [--cell-radius:var(--radius-md)] [--cell-size:--spacing(7)] bg-background group/calendar [[data-slot=card-content]_&]:bg-transparent [[data-slot=popover-content]_&]:bg-transparent",
        String.raw`rtl:**:[.rdp-button\_next>svg]:rotate-180`,
        String.raw`rtl:**:[.rdp-button\_previous>svg]:rotate-180`,
        className
      )}
      captionLayout={captionLayout}
      formatters={{
        formatCaption: dateText.month,
        formatMonthDropdown: dateText.shortMonth,
        formatWeekdayName: dateText.shortWeekday,
        ...formatters,
      }}
      labels={{
        labelPrevious: () => t("datePicker.previousMonth"),
        labelNext: () => t("datePicker.nextMonth"),
        labelGrid: dateText.month,
        labelWeekday: dateText.weekday,
        labelDayButton: dateText.day,
        ...labels,
      }}
      classNames={{
        root: "w-fit",
        months: "flex gap-4 flex-col md:flex-row relative",
        month: "flex flex-col w-full gap-4",
        nav: "flex items-center gap-1 w-full absolute top-0 inset-x-0 justify-between",
        button_previous: cn(
          buttonVariants({ variant: buttonVariant }),
          "size-(--cell-size) aria-disabled:opacity-50 p-0 select-none"
        ),
        button_next: cn(
          buttonVariants({ variant: buttonVariant }),
          "size-(--cell-size) aria-disabled:opacity-50 p-0 select-none"
        ),
        month_caption: "flex items-center justify-center h-(--cell-size) w-full px-(--cell-size)",
        dropdowns: "w-full flex items-center text-sm font-medium justify-center h-(--cell-size) gap-1.5",
        dropdown_root: "relative cn-calendar-dropdown-root rounded-(--cell-radius)",
        dropdown: "absolute bg-surface-elevated inset-0 opacity-0",
        caption_label: cn(
          "select-none font-medium",
          captionLayout === "label"
            ? "text-sm"
            : "cn-calendar-caption-label rounded-(--cell-radius) flex items-center gap-1 text-sm  [&>svg]:text-muted-foreground [&>svg]:size-3.5"
        ),
        table: "w-full border-collapse",
        weekdays: "flex",
        weekday: "text-muted-foreground rounded-(--cell-radius) flex-1 font-normal text-[0.8rem] select-none",
        week: "flex w-full mt-2",
        week_number_header: "select-none w-(--cell-size)",
        week_number: "text-[0.8rem] select-none text-muted-foreground",
        day: cn(
          "relative w-full rounded-(--cell-radius) h-full p-0 text-center [&:last-child[data-selected=true]_button]:rounded-r-(--cell-radius) group/day aspect-square select-none",
          props.showWeekNumber
            ? "[&:nth-child(2)[data-selected=true]_button]:rounded-l-(--cell-radius)"
            : "[&:first-child[data-selected=true]_button]:rounded-l-(--cell-radius)]"
        ),
        range_start: "rounded-l-(--cell-radius) bg-secondary relative after:bg-secondary after:absolute after:inset-y-0 after:w-4 after:right-0 -z-0 isolate",
        range_middle: "rounded-none",
        range_end: "rounded-r-(--cell-radius) bg-secondary relative after:bg-secondary after:absolute after:inset-y-0 after:w-4 after:left-0 -z-0 isolate",
        today: "bg-secondary text-foreground rounded-xl data-[selected=true]:rounded-none",
        outside: "text-muted-foreground aria-selected:text-muted-foreground",
        disabled: "text-muted-foreground opacity-50",
        hidden: "invisible",
        ...classNames,
      }}
      components={{
        Button: CalendarNavigationButton,
        Root: ({ className, rootRef, ...props }) => {
          return (
            <div
              data-slot="calendar"
              ref={rootRef}
              className={cn(className)}
              {...props}
            />
          )
        },
        Chevron: ({ className, orientation, ...props }) => {
          if (orientation === "left") {
            return (
              <ChevronLeftIcon className={cn("size-4", className)} {...props} />
            )
          }

          if (orientation === "right") {
            return (
              <ChevronRightIcon className={cn("size-4", className)} {...props} />
            )
          }

          return (
            <ChevronDown className={cn("size-4", className)} {...props} />
          )
        },
        DayButton: CalendarDayButton,
        WeekNumber: ({ children, ...props }) => {
          return (
            <td {...props}>
              <div className="flex size-(--cell-size) items-center justify-center text-center">
                {children}
              </div>
            </td>
          )
        },
        ...components,
      }}
      {...props}
    />
  )
}

/**
 * react-day-picker writes its caption, weekday names and ARIA labels in English
 * unless it gets a date-fns locale; Intl gives every supported language instead.
 */
function useCalendarDateText(language: string) {
  return React.useMemo(() => {
    const formatter = (options: Intl.DateTimeFormatOptions) => {
      const format = new Intl.DateTimeFormat(language, options)
      return (date: Date) => format.format(date)
    }
    return {
      month: formatter({ month: "long", year: "numeric" }),
      shortMonth: formatter({ month: "short" }),
      weekday: formatter({ weekday: "long" }),
      shortWeekday: formatter({ weekday: "narrow" }),
      day: formatter({ weekday: "long", month: "long", day: "numeric", year: "numeric" }),
    }
  }, [language])
}

function CalendarNavigationButton(props: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <Button {...props} variant="ghost" size="icon" />
}

function CalendarDayButton({
  className,
  day,
  modifiers,
  ...props
}: React.ComponentProps<typeof DayButton>) {
  const ref = React.useRef<HTMLButtonElement>(null)
  React.useEffect(() => {
    if (modifiers.focused) ref.current?.focus()
  }, [modifiers.focused])

  return (
    <Button
      activation="click"
      ref={ref}
      variant="ghost"
      size="icon"
      data-day={day.date.toLocaleDateString()}
      data-selected-single={
        modifiers.selected &&
        !modifiers.range_start &&
        !modifiers.range_end &&
        !modifiers.range_middle
      }
      data-range-start={modifiers.range_start}
      data-range-end={modifiers.range_end}
      data-range-middle={modifiers.range_middle}
      className={cn(
        "data-[selected-single=true]:bg-primary data-[selected-single=true]:text-primary-foreground data-[range-middle=true]:bg-secondary data-[range-middle=true]:text-foreground data-[range-start=true]:bg-primary data-[range-start=true]:text-primary-foreground data-[range-end=true]:bg-primary data-[range-end=true]:text-primary-foreground group-data-[focused=true]/day:border-ring group-data-[focused=true]/day:ring-ring/50 dark:hover:text-foreground relative isolate z-10 flex aspect-square size-auto w-full min-w-(--cell-size) flex-col gap-1 border-0 leading-none font-normal group-data-[focused=true]/day:relative group-data-[focused=true]/day:z-10 group-data-[focused=true]/day:ring-[3px] data-[range-end=true]:rounded-(--cell-radius) data-[range-end=true]:rounded-r-(--cell-radius) data-[range-middle=true]:rounded-none data-[range-start=true]:rounded-(--cell-radius) data-[range-start=true]:rounded-l-(--cell-radius) [&>span]:text-xs [&>span]:opacity-70",
        className
      )}
      {...props}
    />
  )
}

export { CalendarGrid }
