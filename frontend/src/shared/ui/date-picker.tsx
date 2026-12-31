"use client"

import { useMemo, useState } from "react"
import { format } from "date-fns"
import { useTranslation } from "react-i18next"

import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { Calendar } from "@/shared/ui/calendar"
import { CalendarDays } from "lucide-react"
import { parseLocalDateValue } from "@/shared/utils/date"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/shared/ui/popover"
import { dateTimeFormat } from "@/shared/utils/dateTimeFormat"

interface DatePickerProps {
  id?: string
  value: string
  onChange: (value: string) => void
  onBlur?: () => void
  placeholder: string
  className?: string
  hasError?: boolean
  disabled?: boolean
}

function DatePicker({
  id,
  value,
  onChange,
  onBlur,
  placeholder,
  className,
  hasError = false,
  disabled = false,
}: DatePickerProps) {
  const { i18n } = useTranslation()
  const [isOpen, setIsOpen] = useState(false)
  const date = useMemo(() => parseLocalDateValue(value), [value])
  const dateText = useMemo(
    () => date && dateTimeFormat(i18n.language, { dateStyle: "long" }).format(date),
    [date, i18n.language],
  )

  const handleDateSelect = (selectedDate: Date | undefined) => {
    if (!selectedDate) return
    onChange(format(selectedDate, "yyyy-MM-dd"))
    onBlur?.()
    setIsOpen(false)
  }

  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          disabled={disabled}
          className={cn(
            "w-full min-w-0 justify-start px-3 text-start font-normal",
            !date && "text-muted-foreground",
            hasError && "bg-destructive/10 ring-2 ring-destructive/50",
            className,
          )}
          onBlur={onBlur}
        >
          <CalendarDays aria-hidden="true" />
          <span className="min-w-0 truncate">
            {dateText || placeholder}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar
          mode="single"
          selected={date}
          onSelect={handleDateSelect}
          defaultMonth={date}
          autoFocus
        />
      </PopoverContent>
    </Popover>
  )
}

export { DatePicker }
export type { DatePickerProps }
