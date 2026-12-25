import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { TicketStatusBadge } from "@/features/tickets/components/TicketStatusBadge";
import {
  useDoorListCheckIn,
  useDoorTaps,
  useTicketCheckIn,
  useTicketRefunds,
} from "@/features/tickets/hooks/useTickets";
import { formatTicketCode, refundRequestState } from "@/features/tickets/lib/ticketFormat";
import type { ApiTicketAttendee } from "@/shared/generated";
import { EmptyState } from "@/shared/feedback";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { toast } from "@/shared/hooks/use-toast";
import { Stack } from "@/shared/layout";
import { useQuickUi } from "@/shared/store/quickUi.store";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { LoadingButton } from "@/shared/ui/loading-button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { Users } from "lucide-react";
import { formatCents } from "@/shared/utils/currency";
import { formatOccurrence } from "@/shared/utils/date";

interface TicketDoorListProps {
  eventId: number;
  school: string | null | undefined;
  /** Null for free tickets, which have nothing to refund. */
  currency: string | null;
  attendees: ApiTicketAttendee[];
  dates: Array<{ event_date_id: string; dtstart_utc: string }>;
}

/** Everyone holding a ticket: find them, check them in, or refund them. */
export function TicketDoorList({ eventId, school, currency, attendees, dates }: TicketDoorListProps) {
  const { t, i18n } = useTranslation();
  const { getSchoolTimezone } = useSchoolDirectory();
  const quickUi = useQuickUi();
  const checkIn = useTicketCheckIn(eventId);
  const doorCheckIn = useDoorListCheckIn(eventId);
  const unanswered = new Set(useDoorTaps(eventId).map((tap) => tap.code));
  /** The last tap, said for a screen reader; a refusal says itself in its toast. */
  const [said, setSaid] = useState("");
  const { refundOne, declineRequest } = useTicketRefunds(eventId);
  const [query, setQuery] = useState("");
  const [refunding, setRefunding] = useState<ApiTicketAttendee | null>(null);
  const [declining, setDeclining] = useState<ApiTicketAttendee | null>(null);
  const tap = (attendee: ApiTicketAttendee) => {
    const checkedIn = !attendee.checked_in_at;
    if (!quickUi) {
      checkIn.mutate({ code: attendee.code, checkedIn });
      return;
    }
    doorCheckIn.mutate({
      code: attendee.code,
      checkedIn,
      holderName: attendee.holder_name,
      tappedAt: new Date().toISOString(),
    });
    setSaid(`${attendee.holder_name}: ${t(checkedIn ? "tickets.status.checkedIn" : "tickets.door.results.undone")}`);
  };
  const showDates = dates.length > 1;
  const dateLabels = useMemo(
    () =>
      new Map(
        dates.map((date) => [
          date.event_date_id,
          formatOccurrence(date, getSchoolTimezone(school), i18n.language),
        ]),
      ),
    [dates, getSchoolTimezone, i18n.language, school],
  );
  const needle = query.trim().toLowerCase().replace(/\s/g, "");
  const visible = needle
    ? attendees.filter((attendee) =>
        [attendee.holder_name, attendee.holder_email, attendee.code].some((value) =>
          value.toLowerCase().replace(/\s/g, "").includes(needle),
        ),
      )
    : attendees;

  if (!attendees.length) {
    return <EmptyState icon={<Users />} title={t("tickets.desk.attendeesEmpty")} />;
  }

  const refundAmount =
    refunding && currency ? formatCents(refunding.amount_cents, currency, i18n.language) : "";

  const renderStatus = (attendee: ApiTicketAttendee) => (
    <Stack direction="horizontal" gap={2} align="center" wrap>
      <TicketStatusBadge status={attendee.status} checkedInAt={attendee.checked_in_at} />
      {refundRequestState(attendee) === "waiting" ? (
        <Badge variant="warning">{t("tickets.desk.refundRequested")}</Badge>
      ) : null}
    </Stack>
  );
  // A phone has no room for four columns: the date and status go under the name, so the buttons stay whole.
  const wideOnly = quickUi ? "max-sm:hidden" : undefined;

  return (
    <Stack gap={3}>
      <Input
        type="search"
        aria-label={t("tickets.desk.search")}
        placeholder={t("tickets.desk.search")}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {quickUi ? <p role="status" className="sr-only">{said}</p> : null}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("tickets.desk.columns.holder")}</TableHead>
            {showDates ? <TableHead className={wideOnly}>{t("tickets.desk.columns.date")}</TableHead> : null}
            <TableHead className={wideOnly}>{t("tickets.desk.columns.status")}</TableHead>
            <TableHead>{t("tickets.desk.columns.actions")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {visible.length ? null : (
            <TableRow>
              <TableCell colSpan={showDates ? 4 : 3}>{t("tickets.desk.noMatches")}</TableCell>
            </TableRow>
          )}
          {visible.map((attendee) => (
            <TableRow key={attendee.id}>
              <TableCell className={quickUi ? "max-sm:whitespace-normal max-sm:wrap-anywhere" : undefined}>
                <Stack gap={1}>
                  <span>{attendee.holder_name}</span>
                  <span className="text-xs text-muted-foreground">
                    {attendee.holder_email} · {formatTicketCode(attendee.code).slice(0, 9)}
                  </span>
                  {refundRequestState(attendee) === "waiting" && attendee.refund_request_note ? (
                    <span className="font-italic-satoshi text-sm text-foreground">
                      {`“${attendee.refund_request_note}”`}
                    </span>
                  ) : null}
                  {quickUi ? (
                    <Stack gap={1} className="sm:hidden">
                      {showDates ? <span className="text-xs text-muted-foreground">{dateLabels.get(attendee.event_date_id)}</span> : null}
                      {renderStatus(attendee)}
                    </Stack>
                  ) : null}
                </Stack>
              </TableCell>
              {showDates ? <TableCell className={wideOnly}>{dateLabels.get(attendee.event_date_id)}</TableCell> : null}
              <TableCell className={wideOnly}>
                {renderStatus(attendee)}
              </TableCell>
              <TableCell>
                {attendee.status === "valid" ? (
                  <Stack direction="horizontal" gap={2} className={quickUi ? "max-sm:flex-col max-sm:items-stretch" : undefined}>
                    <Button
                      type="button"
                      size="sm"
                      variant={attendee.checked_in_at ? "outline" : "primary"}
                      disabled={quickUi ? unanswered.has(attendee.code) : checkIn.isPending}
                      onClick={() => tap(attendee)}
                    >
                      {attendee.checked_in_at ? t("tickets.door.undo") : t("tickets.door.checkIn")}
                    </Button>
                    {currency && attendee.amount_cents > 0 ? (
                      <Button type="button" size="sm" variant="ghost" onClick={() => setRefunding(attendee)}>
                        {t("tickets.desk.refund")}
                      </Button>
                    ) : null}
                    {refundRequestState(attendee) === "waiting" ? (
                      <Button type="button" size="sm" variant="ghost" onClick={() => setDeclining(attendee)}>
                        {t("tickets.desk.decline")}
                      </Button>
                    ) : null}
                  </Stack>
                ) : null}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <Dialog open={refunding !== null} onOpenChange={(open) => (open ? null : setRefunding(null))}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{t("tickets.desk.refundTitle")}</DialogTitle>
            <DialogDescription>
              {t("tickets.desk.refundDescription", {
                name: refunding?.holder_name ?? "",
                amount: refundAmount,
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setRefunding(null)}>
              {t("common.cancel")}
            </Button>
            <LoadingButton
              type="button"
              variant="destructive"
              isLoading={refundOne.isPending}
              onClick={() =>
                refunding && refundOne.mutate(refunding.id, { onSuccess: () => setRefunding(null) })
              }
            >
              {t("tickets.desk.refundConfirm", { amount: refundAmount })}
            </LoadingButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={declining !== null} onOpenChange={(open) => (open ? null : setDeclining(null))}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{t("tickets.desk.declineTitle")}</DialogTitle>
            <DialogDescription>
              {t("tickets.desk.declineDescription", { name: declining?.holder_name ?? "" })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDeclining(null)}>
              {t("common.cancel")}
            </Button>
            <LoadingButton
              type="button"
              isLoading={declineRequest.isPending}
              onClick={() =>
                declining &&
                declineRequest.mutate(declining.id, {
                  onSuccess: () => {
                    setDeclining(null);
                    toast({ description: t("tickets.desk.declined") });
                  },
                })
              }
            >
              {t("tickets.desk.declineConfirm")}
            </LoadingButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Stack>
  );
}
