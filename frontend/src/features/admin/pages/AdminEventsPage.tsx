import { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Calendar, FileText } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/shared/ui/tabs";
import { Stack } from "@/shared/layout";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import {
  TableCell,
  TableRow,
} from "@/shared/ui/table";
import { EventDetailsModal, deleteEventAPI } from "@/features/events";
import { getEventSubmission } from "@/features/admin/api/admin.api";
import { useAdminPendingCounts } from "@/features/admin/hooks/useAdminList";
import { queryKeys } from "@/shared/lib/queryKeys";
import { useAdminEventsPage } from "@/features/admin/hooks/useAdminEventsPage";
import type { Event, SubmissionStatus } from "@/shared/types";
import { PageShellHeader } from "@/shared/layout/page-shell-header";
import { ROUTES } from "@/shared/constants/routes";
import { AdminSearchBar } from "@/features/admin/components/shared/AdminSearchBar";
import { AdminEmptyState } from "@/features/admin/components/shared/AdminEmptyState";
import { AdminDeleteDialog } from "@/features/admin/components/shared/AdminDeleteDialog";
import { RemoveClubButton } from "@/features/admin/components/shared/RemoveClubButton";
import { AdminTable } from "@/features/admin/components/shared/AdminTable";
import { QP } from "@/shared/constants/queryParams";
import { formatCardDate } from "@/shared/utils/date";
import { translateCategory } from "@/shared/utils/event";
import { useUIStore } from "@/shared/store/ui.store";

import { AdminEventReports } from "@/features/admin/components/AdminEventReports";
import { AdminStatusBadge } from "@/features/admin/components/shared/AdminStatusBadge";
import { SubmissionDetailsDrawer } from "@/features/admin/components/submissions/SubmissionDetailsDrawer";
import { RejectSubmissionDialog } from "@/features/admin/components/submissions/RejectSubmissionDialog";
import { useAdminSubmissionsFilters } from "@/features/admin/hooks/useAdminSubmissionsFilters";
import { AdminTableFilters } from "@/features/admin/components/shared/AdminTableFilters";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { useAdminSubmissionsActions } from "@/features/admin/hooks/useAdminSubmissionsActions";
import { submissionEventHref } from "@/features/admin/lib/submissionEvent";
import {
  SUBMISSION_PENDING,
  SUBMISSION_APPROVED,
  SUBMISSION_REJECTED,
} from "@/shared/constants/statuses";
import { SCROLL_INTO_VIEW_DELAY_MS } from "@/shared/constants/ui";
import { formatRelativeTime } from "@/shared/utils/relativeTime";
import { toast } from "@/shared/hooks/use-toast";
import { useMutableSearchParams } from "@/shared/hooks/useMutableSearchParams";



export function AdminEventsPage() {
  const { t, i18n } = useTranslation();
  const [searchParams, setSearchParams] = useMutableSearchParams();

  const submissionIdParam = searchParams.get(QP.SUBMISSION_ID);
  const initialTab = submissionIdParam || searchParams.get("tab") === "submissions"
    ? "submissions" : searchParams.get("tab") === "reports" ? "reports" : "events";
  const [activeTab, setActiveTab] = useState<"events" | "submissions" | "reports">(initialTab);

  const setEditingEvent = useUIStore((s) => s.setEditingEvent);

  const onEditEvent = (event: Event) => {
    setEditingEvent(event);
  };

  const {
    searchQuery,
    selectedCategory,
    deleteConfirmId,
    currentPage,
    selectedEvent,
    selectedEventId,
    categories,
    totalPages,
    setSearchQuery,
    setSelectedCategory,
    selectEvent,
    clearSelectedEvent,
    setDeleteConfirmId,
    setCurrentPage,
    events, total, isLoadingEvents, error: eventsError, retry: retryEvents,
  } = useAdminEventsPage(activeTab === "events");
  const { counts } = useAdminPendingCounts(["submissions", "reports"]);

  const [isDeleting, setIsDeleting] = useState(false);

  const handleDelete = async (eventId: number) => {
    setIsDeleting(true);
    try {
      await deleteEventAPI(eventId);
      setDeleteConfirmId(null);
    } catch {
      toast({ description: t("events.deleteFailed"), variant: "destructive" });
    } finally {
      setIsDeleting(false);
    }
  };

  const submissionFilters = useAdminSubmissionsFilters(activeTab === "submissions");
  const { getSchoolName, getSchoolTimezone } = useSchoolDirectory();
  const submissionPagination = submissionFilters.pagination;
  const submissionActions = useAdminSubmissionsActions({
    onRejected: (id) => {
      if (submissionIdParam !== id) return;
      const params = new URLSearchParams(searchParams.toString());
      params.delete(QP.SUBMISSION_ID);
      setSearchParams(params);
    },
  });

  const { data: selectedSubmission } = useQuery({
    queryKey: queryKeys.admin.submission(submissionIdParam),
    queryFn: () => getEventSubmission(submissionIdParam!),
    enabled: Boolean(submissionIdParam),
  });

  useEffect(() => {
    if (!submissionIdParam) return;
    const id = setTimeout(() => {
      document
        .getElementById(`submission-${submissionIdParam}`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, SCROLL_INTO_VIEW_DELAY_MS);
    return () => clearTimeout(id);
  }, [submissionIdParam]);

  const fmtTime = (dateStr: string, school?: string) => formatRelativeTime(dateStr, t, { timeZone: getSchoolTimezone(school), locale: i18n.language });

  return (
    <Tabs
      value={activeTab}
      onValueChange={(value) => setActiveTab(value as "events" | "submissions" | "reports")}
    >
      <Stack gap={5}>
        <PageShellHeader route={ROUTES.ADMIN_EVENTS} />

        <TabsList>
          <TabsTrigger value="events">
            {t("admin.eventsList")}
          </TabsTrigger>
          <TabsTrigger value="submissions" count={counts.submissions}>
            {t("admin.eventSubmissions")}
          </TabsTrigger>
          <TabsTrigger value="reports" count={counts.reports}>{t("admin.eventReports")}</TabsTrigger>
        </TabsList>

        <TabsContent value="events">
          <Stack gap={5}>
            <Stack direction="horizontal" gap={3}>
              <AdminSearchBar
                value={searchQuery}
                onChange={setSearchQuery}
                placeholder={t("admin.searchEvents")}
              />
              <Select
                value={selectedCategory || "all"}
                onValueChange={(value) => setSelectedCategory(value === "all" ? "" : value)}
              >
                <SelectTrigger size="lg">
                  <SelectValue placeholder={t("admin.allCategories")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("admin.allCategories")}</SelectItem>
                  {categories.map((cat) => (
                    <SelectItem key={cat} value={cat}>
                      {cat}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Stack>

            {eventsError && events.length === 0 ? <Button onClick={retryEvents}>{t("common.tryAgain")}</Button> : isLoadingEvents || total > 0 ? (
              <AdminTable isLoading={isLoadingEvents} count={total} label={total === 1 ? t("common.event") : t("common.events")}
                pagination={{ currentPage, totalPages, onPageChange: setCurrentPage }}
                headers={[
                  { label: t("events.eventTitle") },
                  { label: t("events.club") },
                  { label: t("schools.school") },
                  { label: t("filters.date") },
                  { label: t("filters.location") },
                  { label: t("filters.category") },
                  { label: t("common.actions"), align: "right" },
                ]}
              >
                {events.map((event) => {
                  const isHighlighted = selectedEvent?.id === event.id;
                  return (
                    <TableRow
                      key={event.id}
                      id={`event-${event.id}`}
                      interactive
                      className={isHighlighted ? "bg-primary/10" : undefined}
                      onClick={() => selectEvent(event.id)}
                    >
                      <TableCell>
                        <div className="font-medium text-sm text-foreground">
                          {event.title}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="text-sm text-muted-foreground">
                          {event.club}
                        </div>
                      </TableCell>
                      <TableCell>{event.school}</TableCell>
                      <TableCell>
                        <span className="text-sm text-muted-foreground">
                          {formatCardDate(event, getSchoolTimezone(event.school), i18n.language || "en-US")}
                        </span>
                      </TableCell>
                      <TableCell>
                        <span className="block max-w-[150px] truncate text-sm text-muted-foreground">
                          {event.location}
                        </span>
                      </TableCell>
                      <TableCell>
                        <span className="text-xs text-muted-foreground">
                          {translateCategory(event.category, t)}
                        </span>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center justify-end gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={async (e) => {
                              e.stopPropagation();
                              await onEditEvent?.(event);
                            }}
                          >
                            {t("common.edit")}
                          </Button>
                          {event.club_id != null && <RemoveClubButton clubId={event.club_id} />}
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              setDeleteConfirmId(event.id);
                            }}
                            className="hover:bg-surface-hover hover:text-destructive"
                          >
                            {t("common.delete")}
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </AdminTable>
            ) : (
              <AdminEmptyState
                icon={Calendar}
                title={t("admin.noEventsFound")}
                description={t("admin.noEventsMatchFilters")}
              />
            )}


            <AdminDeleteDialog
              isOpen={deleteConfirmId !== null}
              onClose={() => setDeleteConfirmId(null)}
              onConfirm={() => deleteConfirmId != null && handleDelete(deleteConfirmId)}
              title={t("events.deleteEventTitle")}
              description={t("events.deleteEventConfirm", {
                title: deleteConfirmId
                  ? events.find((e) => e.id === deleteConfirmId)?.title || ""
                  : "",
              })}
              isLoading={isDeleting}
            />
          </Stack>
        </TabsContent>
        <TabsContent value="reports">
          <AdminEventReports onViewEvent={selectEvent} />
        </TabsContent>
        <TabsContent value="submissions">
          <Stack gap={5}>
            <AdminTableFilters
                search={submissionFilters.searchQuery}
                school={submissionFilters.school}
                onSchoolChange={value => { submissionFilters.setSchool(value); submissionPagination.onPageChange(1); }}
                onSearchChange={(value) => {
                  submissionFilters.setSearchQuery(value);
                  submissionPagination.onPageChange(1);
                }}
              >
              <Select
                value={submissionFilters.statusFilter}
                onValueChange={(value) => {
                  submissionFilters.setStatusFilter(value as "all" | SubmissionStatus);
                  submissionPagination.onPageChange(1);
                }}
              >
                <SelectTrigger size="lg">
                  <SelectValue placeholder={t("admin.allStatus")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("admin.allStatus")}</SelectItem>
                  <SelectItem value={SUBMISSION_PENDING}>{t("admin.pending")}</SelectItem>
                  <SelectItem value={SUBMISSION_APPROVED}>{t("admin.approved")}</SelectItem>
                  <SelectItem value={SUBMISSION_REJECTED}>{t("admin.rejected")}</SelectItem>
                </SelectContent>
              </Select>
            </AdminTableFilters>

            {submissionFilters.isError && !submissionFilters.data ? <Button onClick={() => void submissionFilters.refetch()}>{t("common.tryAgain")}</Button> : submissionFilters.isPending || submissionFilters.total > 0 ? (
              <AdminTable isLoading={submissionFilters.isPending} count={submissionFilters.total} label={submissionFilters.total === 1 ? t("admin.submission") : t("admin.submissions")}
                pagination={{ currentPage: submissionPagination.currentPage, totalPages: submissionPagination.totalPages, onPageChange: submissionPagination.onPageChange }}
                headers={[
                  { label: t("events.eventTitle") },
                  { label: t("events.club") },
                  { label: t("admin.submittedBy") },
                  { label: t("schools.school") },
                  { label: t("admin.submittedAt") },
                  { label: t("events.status") },
                  { label: t("common.actions"), align: "right" },
                ]}
              >
                {submissionFilters.items.map((submission) => {
                  const eventHref = submissionEventHref(submission);
                  return (
                  <TableRow
                    key={submission.id}
                    id={`submission-${submission.id}`}
                    interactive
                    className={submissionIdParam === submission.id ? "bg-primary/10" : undefined}
                    onClick={() => {
                      const newParams = new URLSearchParams(searchParams.toString());
                      newParams.set(QP.SUBMISSION_ID, submission.id);
                      setSearchParams(newParams);
                    }}
                  >
                    <TableCell>
                      <div className="font-medium text-sm text-foreground">
                        {submission.eventData.title}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="text-sm text-muted-foreground">
                        {submission.clubName}
                      </div>
                    </TableCell>
                    <TableCell>
                      <span className="text-sm text-muted-foreground">
                        {submission.submittedBy}
                      </span>
                    </TableCell>
                    <TableCell>{submission.school ? getSchoolName(submission.school) : t("admin.unknown")}</TableCell>
                    <TableCell>
                      <span className="text-sm text-muted-foreground">
                        {fmtTime(submission.submittedAt, submission.school)}
                      </span>
                    </TableCell>
                    <TableCell>
                      <AdminStatusBadge status={submission.status} />
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center justify-end gap-2">
                        {eventHref && (
                          <Button variant="outline" size="sm" asChild>
                            <a
                              href={eventHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {t("admin.viewEvent")}
                            </a>
                          </Button>
                        )}
                        {submission.status === SUBMISSION_PENDING && (
                          <>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                submissionActions.handleApprove(submission);
                              }}
                              disabled={submissionActions.approvingId === submission.id}
                              className="text-success hover:text-success hover:bg-surface-hover"
                            >
                              {t("admin.approve")}
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                submissionActions.handleRejectClick(submission);
                              }}
                              className="text-destructive hover:text-destructive hover:bg-surface-hover"
                            >
                              {t("admin.reject")}
                            </Button>
                          </>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                  );
                })}
              </AdminTable>
            ) : (
              <AdminEmptyState
                icon={FileText}
                title={t("admin.noSubmissionsFound")}
                description={t("admin.noSubmissionsMatchFilters")}
              />
            )}

            <SubmissionDetailsDrawer
              submission={selectedSubmission}
              isOpen={Boolean(selectedSubmission)}
              onClose={() => {
                const newParams = new URLSearchParams(searchParams.toString());
                newParams.delete(QP.SUBMISSION_ID);
                setSearchParams(newParams);
              }}
              onApprove={submissionActions.handleApprove}
              onRejectClick={submissionActions.handleRejectClick}
              isApproving={submissionActions.approvingId === selectedSubmission?.id}
            />

            <RejectSubmissionDialog
              isOpen={submissionActions.rejectSubmissionId !== null}
              rejectionReason={submissionActions.rejectionReason}
              onClose={() => {
                submissionActions.setRejectSubmissionId(null);
                submissionActions.setRejectionReason("");
              }}
              onConfirm={() => {
                submissionActions.handleRejectConfirm();
              }}
              onRejectionReasonChange={submissionActions.setRejectionReason}
            />
          </Stack>
        </TabsContent>
        <EventDetailsModal eventId={selectedEventId} event={selectedEvent} onClose={clearSelectedEvent} allEvents={events} hideSimilarEvents />
      </Stack>
    </Tabs>
  );
}
