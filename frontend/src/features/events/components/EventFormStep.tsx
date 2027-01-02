import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { Event, Club } from "@/shared/types";
import { buildPreviewEvent } from "@/features/events/lib/previewEvent";
import { clubDirectoryQueryOptions } from "@/features/clubs";
import { useQuery } from "@tanstack/react-query";
import { useEventsStore } from "@/features/events/store/events.store";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { FormActions, FormLayout } from "@/shared/layout";
import { LoadingButton } from "@/shared/ui/loading-button";
import { SaveBar } from "@/shared/ui/save-bar";
import { ImageParseReport } from "@/shared/components/ImageParseReport";
import type { ImageParse } from "@/shared/hooks/useImageParse";
import { EventFormPreview } from "@/features/events/components/EventForm/EventForm/EventFormPreview";
import { EventFormFields } from "@/features/events/components/EventForm/EventForm/EventFormFields";
import { EventFormProvider } from "@/features/events/components/EventForm/EventForm/EventFormContext";
import type { useEventForm } from "@/features/events/hooks/useEventForm";
import { getCurrentSchool } from "@/shared/constants/schools";

const NO_CLUBS: Club[] = [];

/** The subset of useEventForm's return value that EventFormStep needs. */
type EventFormHookReturn = ReturnType<typeof useEventForm>;

interface EventFormStepProps {
  isEditMode: boolean;
  /** The saved event being edited; absent while it is new. */
  editEventId?: number;
  canCreateEvents: boolean;
  isSubmitting: boolean;
  onSubmit: () => void;
  eventForm: Pick<
    EventFormHookReturn,
    | "formData"
    | "updateField"
    | "errors"
    | "touched"
    | "handleBlur"
    | "updateOccurrence"
    | "updateOccurrenceTickets"
    | "addOccurrence"
    | "removeOccurrence"
    | "updateTickets"
    | "foodInput"
    | "setFoodInput"
    | "addFood"
    | "removeFood"
    | "imagePreview"
    | "imageFile"
    | "onImageUpload"
    | "onRemoveImage"
    | "updateLocation"
    | "fixedClub"
    | "isDirty"
    | "discard"
  >;
  /** Reading the poster this form was filled from, or one pasted into it. */
  imageParse: ImageParse;
  isDarkMode: boolean;
  /** Absent when the form is an always-present panel with nothing to dismiss. */
  onBack?: () => void;
  showHeading?: boolean;
  /** The live event-card preview beside the fields. */
  showPreview?: boolean;
  /** The saved event being edited; fields the form does not own carry over. */
  previewBase?: Event | null;
  /** Lets a host render its own preview of what the form currently describes. */
  onPreviewEventChange?: (event: Event) => void;
  /**
   * Off where the host saves the form, so there is one save button, not two.
   * On, an edit saves from the floating save bar once something changed, and
   * a new event from its submit button.
   */
  showSubmit?: boolean;
}

export function EventFormStep({
  isEditMode,
  editEventId,
  canCreateEvents,
  isSubmitting,
  onSubmit,
  eventForm,
  imageParse,
  isDarkMode,
  onBack,
  showHeading = true,
  showPreview = true,
  previewBase,
  onPreviewEventChange,
  showSubmit = true,
}: EventFormStepProps) {
  const { t } = useTranslation();
  const form = useRef<HTMLFormElement>(null);
  const schoolFilter = useEventsStore((s) => s.schoolFilter);
  const clubSchool = previewBase?.school ?? schoolFilter;

  // A club owner's event can only be their own club's, so theirs is the one club on offer.
  const isClubFixed = eventForm.fixedClub != null;
  const fixedClubRecord = eventForm.fixedClub?.club;
  const { data: directoryClubs = NO_CLUBS } = useQuery({
    ...clubDirectoryQueryOptions(clubSchool),
    select: (directory) => directory.items,
    enabled: !isClubFixed,
  });
  const clubs = useMemo(
    () => (isClubFixed ? (fixedClubRecord ? [fixedClubRecord] : NO_CLUBS) : directoryClubs),
    [isClubFixed, fixedClubRecord, directoryClubs],
  );

  const selectedClub = useMemo(() => {
    const id = eventForm.formData.club_id;
    return id != null ? clubs.find((org) => org.id === id) : undefined;
  }, [clubs, eventForm.formData.club_id]);
  const selectedClubName = selectedClub?.club_name ?? "";

  // One event, rebuilt as the form changes: the preview column and any host
  // drawing its own preview show the same card, keystroke for keystroke.
  const previewEvent = useMemo(
    () =>
      buildPreviewEvent({
        school: selectedClub?.school ?? previewBase?.school ?? getCurrentSchool(),
        formData: eventForm.formData,
        imagePreview: eventForm.imagePreview,
        club: selectedClub,
        fallbackTitle: t("events.eventTitle"),
        base: previewBase,
      }),
    [
      eventForm.formData,
      eventForm.imagePreview,
      selectedClub,
      previewBase,
      t,
    ],
  );

  useEffect(() => {
    onPreviewEventChange?.(previewEvent);
  }, [previewEvent, onPreviewEventChange]);

  // Memoize the context value so consumers (6 components) only re-render when
  // form state actually changes, not on every parent render.
  const formContextValue = useMemo(
    () => ({
      editEventId: editEventId ?? null,
      formData: eventForm.formData,
      previewEvent,
      updateField: eventForm.updateField,
      errors: eventForm.errors,
      touched: eventForm.touched,
      handleBlur: eventForm.handleBlur,
      clubs,
      selectedClubName,
      updateOccurrence: eventForm.updateOccurrence,
      updateOccurrenceTickets: eventForm.updateOccurrenceTickets,
      addOccurrence: eventForm.addOccurrence,
      removeOccurrence: eventForm.removeOccurrence,
      updateTickets: eventForm.updateTickets,
      foodInput: eventForm.foodInput,
      setFoodInput: eventForm.setFoodInput,
      addFood: eventForm.addFood,
      removeFood: eventForm.removeFood,
      imagePreview: eventForm.imagePreview,
      imageFile: eventForm.imageFile,
      isImageRequired: !isEditMode,
      isClubFixed,
      updateLocation: eventForm.updateLocation,
      onImageUpload: eventForm.onImageUpload,
      onRemoveImage: eventForm.onRemoveImage,
      isDarkMode,
    }),
    [
      editEventId,
      eventForm,
      isClubFixed,
      isDarkMode,
      isEditMode,
      clubs,
      previewEvent,
      selectedClubName,
    ]
  );

  return (
    <EventFormProvider value={formContextValue}>
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 pb-4 pt-5 sm:px-6 sm:pb-6 sm:pt-6">
          {showHeading ? (
            <div className="mb-5 sm:mb-7">
              <div className="flex flex-col items-end gap-3 sm:flex-row sm:justify-between sm:gap-4">
                <div className="flex min-h-9 min-w-0 flex-1 items-center gap-2 self-start pe-10 sm:pe-0">
                  {onBack && (
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-sm"
                      onMouseDown={onBack}
                      aria-label={t("common.back")}
                    >
                      <ArrowLeft className="size-4" />
                    </Button>
                  )}
                  <h2 className="min-w-0 text-lg font-semibold leading-none text-foreground sm:text-xl">
                    {isEditMode
                      ? t("events.updateEvent")
                      : canCreateEvents
                        ? t("events.createEvent")
                        : t("events.submitEventForReview")}
                  </h2>
                </div>
              </div>
            </div>
          ) : null}

          <FormLayout ref={form} onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
            <ImageParseReport imageParse={imageParse} />
            <EventFormFields />
            {showSubmit && !isEditMode ? (
              <FormActions align="start">
                <LoadingButton
                  type="submit"
                  isLoading={isSubmitting}
                  loadingText={t("common.pleaseWait")}
                >
                  {canCreateEvents ? t("events.createEvent") : t("events.submitForReview")}
                </LoadingButton>
              </FormActions>
            ) : null}
          </FormLayout>
          {showSubmit && isEditMode && eventForm.isDirty ? (
            <SaveBar
              isSaving={isSubmitting}
              onDiscard={eventForm.discard}
              onSave={() => form.current?.requestSubmit()}
            />
          ) : null}
        </div>

        {showPreview ? <EventFormPreview className="hidden lg:flex" /> : null}
      </div>
    </EventFormProvider>
  );
}
