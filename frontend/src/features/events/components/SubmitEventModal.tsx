import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type MutableRefObject,
} from "react";
import { useOwnClub } from "@/features/clubs";
import { useTranslation } from "react-i18next";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from "@/shared/ui/drawer";
import { ImageParseStep } from "@/shared/components/ImageParseStep";
import { useImageParse } from "@/shared/hooks/useImageParse";
import { readEventPoster, type EventPoster, type PosterListener } from "@/shared/services/uploadService";
import { missingEventDetails } from "@/shared/utils/posterDetails";
import { getCurrentSchool } from "@/shared/constants/schools";
import { useEventForm } from "@/features/events/hooks/useEventForm";
import {
  useSubmitEvent,
  type SubmitEventResult,
} from "@/features/events/hooks/useSubmitEvent";
import { useDarkMode } from "@/shared/hooks/useDarkMode";
import { EventFormStep } from "@/features/events/components/EventFormStep";
import { EventSuccessScreen } from "@/features/events/components/EventForm/EventForm/EventSuccessScreen";
import { DrawerBody, Section } from "@/shared/layout";
import { LoadingPage } from "@/shared/ui/loading-page";
import type { Event, EventFormData } from "@/shared/types";

interface SubmitEventSharedProps {
  /** Absent when the form is an always-present panel with nothing to dismiss. */
  onClose?: () => void;
  onSubmit?: (event: EventFormData) => SubmitEventResult | Promise<SubmitEventResult>;
  canCreateEvents: boolean;
  onBack?: () => void;
  editEventId?: number;
}

interface SubmitEventFlowProps extends SubmitEventSharedProps {
  /** Inactive embedded forms retain drafts without handling clipboard input. */
  active?: boolean;
  initialData?: EventFormData;
  onUpdate?: (eventId: number, event: EventFormData) => Promise<Event>;
  isEditMode?: boolean;
  embedded?: boolean;
  showHeading?: boolean;
  showPreview?: boolean;
  /** The saved event being edited; fields the form does not own carry over. */
  previewBase?: Event | null;
  /** Lets a host render its own preview of what the form currently describes. */
  onPreviewEventChange?: (event: Event) => void;
  /**
   * Filled with the form's save, for a host that owns the save button itself.
   * Resolves false when the form refused to save, so the host can stop.
   */
  saveRef?: MutableRefObject<(() => Promise<boolean>) | null>;
  /** Off where the host saves the form, so there is one save button, not two. */
  showSubmit?: boolean;
}

interface SubmitEventModalProps extends SubmitEventSharedProps {
  /** The modal owns a dismissable surface, so closing is never optional here. */
  onClose: () => void;
  isOpen: boolean;
  initialData?: EventFormData;
  loadEventForEdit?: (eventId: number) => Promise<EventFormData>;
  onUpdate?: (eventId: number, event: EventFormData) => Promise<Event>;
}

type SubmitEventStep =
  | "submit-success"
  | "image-parse"
  | "form";

const NOOP = () => undefined;

export function SubmitEventFlow({
  initialData,
  onClose,
  onSubmit,
  canCreateEvents,
  onBack,
  editEventId,
  onUpdate,
  isEditMode = false,
  embedded = false,
  showHeading = true,
  showPreview = true,
  active = true,
  previewBase,
  onPreviewEventChange,
  saveRef,
  showSubmit = true,
}: SubmitEventFlowProps) {
  const { t, i18n } = useTranslation();
  const { isDarkMode } = useDarkMode();
  const [submitResult, setSubmitResult] = useState<{
    createdEventId: number | null;
  } | null>(null);
  const [hasInitiated, setHasInitiated] = useState(isEditMode);
  // The success screen shows the event as the form last built it.
  const [submittedPreview, setSubmittedPreview] = useState<Event | null>(null);
  const handlePreviewEventChange = useCallback(
    (event: Event) => {
      setSubmittedPreview(event);
      onPreviewEventChange?.(event);
    },
    [onPreviewEventChange],
  );
  const flyerParseCopy = useMemo(
    () => ({
      failedTitle: t("events.flyerParseFailed"),
      failedDescription: t("events.flyerParseFailedDescription"),
    }),
    [t],
  );

  // A club owner adds events only for their own club; an edit keeps the event's club.
  const ownClub = useOwnClub();
  const eventForm = useEventForm({
    initialData,
    isEditMode,
    isOpen: true,
    fixedClub: isEditMode ? null : ownClub,
  });

  const { fillFromFlyer, holdImage } = eventForm;
  const parseFlyer = useCallback(
    (file: File, listener: PosterListener<EventPoster>) => readEventPoster(file, getCurrentSchool(), listener),
    [],
  );
  const openWithFlyer = useCallback(
    (file: File, stored: Promise<string | null>) => {
      holdImage(file, stored);
      setHasInitiated(true);
    },
    [holdImage],
  );
  const handleFlyerRead = useCallback(
    (flyer: EventPoster, complete: boolean) => {
      fillFromFlyer(flyer, complete);
      return missingEventDetails(flyer, i18n.language);
    },
    [fillFromFlyer, i18n.language],
  );

  const imageParse = useImageParse({
    active,
    copy: flyerParseCopy,
    parse: parseFlyer,
    onPicked: openWithFlyer,
    onRead: handleFlyerRead,
  });

  const handleSubmitted = useCallback((eventId: number | null) => {
    setSubmitResult({ createdEventId: eventId });
  }, []);

  const { storeImage, isValid, markAllFieldsTouched, takeFormData } = eventForm;
  const { isSubmitting, handleSubmit: submitEvent } = useSubmitEvent({
    isEditMode,
    editEventId,
    hadTickets: Boolean(initialData?.tickets.enabled),
    onSubmit,
    onUpdate,
    onClose,
    onSubmitted: handleSubmitted,
  });

  const handleSubmit = useCallback(
    () => submitEvent(takeFormData(), storeImage, markAllFieldsTouched, isValid),
    [storeImage, isValid, markAllFieldsTouched, submitEvent, takeFormData],
  );

  // A host that owns the save button (the carousel drawer's Save draft) needs
  // to run the form's own submit, so the image upload, validation, and error
  // reporting stay in one place.
  useEffect(() => {
    if (!saveRef) return;
    saveRef.current = () =>
      isEditMode && !eventForm.isDirty ? Promise.resolve(true) : handleSubmit();
    return () => {
      saveRef.current = null;
    };
  }, [saveRef, handleSubmit, isEditMode, eventForm.isDirty]);

  const currentStep: SubmitEventStep = submitResult && !isEditMode
    ? "submit-success"
    : !isEditMode && !hasInitiated
      ? "image-parse"
      : "form";

  if (currentStep === "submit-success") {
    return (
      <EventSuccessScreen
        onClose={onClose ?? NOOP}
        isEditMode={isEditMode}
        isSubmissionOnly={submitResult?.createdEventId == null}
        formData={eventForm.formData}
        event={submittedPreview}
      />
    );
  }

  if (currentStep === "image-parse") {
    return (
      <ImageParseStep
        title={t("events.uploadEventFlyer")}
        imageParse={imageParse}
      />
    );
  }

  return (
    // Inside the edit drawer the drawer itself is the surface; a second bordered one drew a stray line under its handle.
    <Section
      variant={embedded ? "plain" : "surface"}
      className={embedded ? "flex min-h-0 overflow-hidden p-0" : "flex min-h-[64dvh] overflow-hidden p-0"}
    >
      <EventFormStep
        isEditMode={isEditMode}
        editEventId={isEditMode ? editEventId : undefined}
        canCreateEvents={canCreateEvents}
        isSubmitting={isSubmitting}
        onSubmit={handleSubmit}
        eventForm={eventForm}
        imageParse={imageParse}
        isDarkMode={isDarkMode}
        onBack={onBack}
        showHeading={showHeading}
        showPreview={showPreview}
        previewBase={previewBase}
        onPreviewEventChange={handlePreviewEventChange}
        showSubmit={showSubmit}
      />
    </Section>
  );
}

interface SubmitEventModalContentProps extends SubmitEventModalProps {
  isEditMode: boolean;
}

function SubmitEventModalContent({
  isOpen,
  onClose,
  onSubmit,
  canCreateEvents,
  onBack,
  editEventId,
  initialData,
  loadEventForEdit,
  onUpdate,
  isEditMode,
}: SubmitEventModalContentProps) {
  const { t } = useTranslation();
  const [resolvedInitialData, setResolvedInitialData] = useState<
    EventFormData | undefined
  >(undefined);

  useEffect(() => {
    if (!isOpen || !editEventId || !loadEventForEdit) return;
    let cancelled = false;

    loadEventForEdit(editEventId)
      .then((data) => {
        if (!cancelled) setResolvedInitialData(data);
      })
      .catch((error) => {
        console.error("Failed to load event for edit:", error);
        if (!cancelled) setResolvedInitialData(undefined);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, editEventId, loadEventForEdit]);

  const isLoading =
    editEventId != null &&
    loadEventForEdit != null &&
    resolvedInitialData === undefined;
  const formInitialData =
    (isEditMode && (resolvedInitialData ?? initialData)) ?? initialData;
  const formKey =
    editEventId && loadEventForEdit && resolvedInitialData != null
      ? `edit-${editEventId}-ready`
      : `edit-${editEventId ?? "unknown"}`;

  return (
    <Drawer open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DrawerContent aria-describedby={undefined}>
        <DrawerHeader className="sr-only">
          <DrawerTitle>{t("events.updateEvent")}</DrawerTitle>
        </DrawerHeader>

        {isLoading ? (
          <DrawerBody>
            <Section title={t("events.updateEvent")}>
              <LoadingPage variant="form" />
            </Section>
          </DrawerBody>
        ) : (
          <SubmitEventFlow
            key={formKey}
            initialData={formInitialData}
            onClose={onClose}
            onSubmit={onSubmit}
            canCreateEvents={canCreateEvents}
            onBack={onBack}
            editEventId={editEventId}
            onUpdate={onUpdate}
            isEditMode={isEditMode}
            embedded
          />
        )}
      </DrawerContent>
    </Drawer>
  );
}

export function SubmitEventModal(props: SubmitEventModalProps) {
  if (!props.isOpen) return null;

  const isEditMode =
    props.editEventId != null &&
    (props.initialData != null || props.loadEventForEdit != null);
  const formKey = props.editEventId
    ? `edit-${props.editEventId}`
    : "edit-unknown";

  return (
    <SubmitEventModalContent
      key={formKey}
      {...props}
      isEditMode={isEditMode}
    />
  );
}
