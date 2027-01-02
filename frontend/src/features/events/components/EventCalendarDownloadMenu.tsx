import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { useSignupPrompt } from "@/features/auth/hooks/useSignupPrompt";
import { AppleIcon, GoogleIcon } from "@/shared/ui/platform-icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { downloadICS, openGoogleCalendar } from "@/shared/utils/generateICS";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import type { Event } from "@/shared/types";

interface EventCalendarDownloadMenuProps {
  event: Event;
  children: ReactElement;
  contentClassName?: string;
  stopPropagation?: boolean;
  triggerTooltip?: string;
}

export function EventCalendarDownloadMenu({
  event,
  children,
  contentClassName = "w-44",
  stopPropagation = false,
  triggerTooltip,
}: EventCalendarDownloadMenuProps) {
  const { t } = useTranslation();
  // A signed-out visitor is offered an account first, until they dismiss it once.
  const { suggestAccount } = useSignupPrompt();
  const { getSchoolTimezone } = useSchoolDirectory();
  const timeZone = getSchoolTimezone(event.school);

  const menuTrigger = <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>;

  return (
    <DropdownMenu>
      {triggerTooltip ? (
        <Tooltip>
          <TooltipTrigger asChild>{menuTrigger}</TooltipTrigger>
          <TooltipContent>
            <p>{triggerTooltip}</p>
          </TooltipContent>
        </Tooltip>
      ) : (
        menuTrigger
      )}
      <DropdownMenuContent className={contentClassName} align="end" stopPropagation={stopPropagation}>
        <DropdownMenuItem onSelect={() => suggestAccount("calendar", () => openGoogleCalendar(event, timeZone))}>
          <GoogleIcon className="size-3.5 shrink-0" />
          {t("events.calendar.googleCalendar")}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => suggestAccount("calendar", () => downloadICS(event, timeZone))}>
          <AppleIcon className="size-3.5 shrink-0" />
          {t("events.calendar.iCal")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
