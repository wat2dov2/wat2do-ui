import { useMemo, useCallback, useRef, useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { Club, EventFormData, EventFormOccurrence, EventFormTickets } from "@/shared/types";
import { eventTicketsErrors } from "@/features/tickets";
import {
  validateEventForm,
  isEventFormValid,
  markAllFieldsTouched as markAllFieldsTouchedFn,
  type EventFormRules,
} from "@/shared/services/validationService";
import { useForm } from "@/shared/hooks/useForm";
import { useTagInput } from "@/shared/hooks/useTagInput";
import { useImageFile } from "@/shared/hooks/useImageFile";
import {
  getEventFormDefaults,
  eventPosterFields,
  withLocation,
} from "@/features/events/hooks/useEventForm.utils";
import { typedFieldsRead, withCompletedSourceLink } from "@/features/events/lib/typedFields";
import { useQuickUi } from "@/shared/store/quickUi.store";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import type { EventPoster } from "@/shared/services/uploadService";
import { fillUnchanged } from "@/shared/utils/fillUnchanged";
import { getCurrentSchool } from "@/shared/constants/schools";

/** The club a new event is fixed to: its id, and its record once loaded. */
export interface FixedClub {
  clubId: number;
  club?: Club;
}

interface UseEventFormOptions {
  initialData?: EventFormData;
  isEditMode?: boolean;
  isOpen: boolean;
  /** A club owner's own club, which every event they add belongs to. */
  fixedClub?: FixedClub | null;
}

export function useEventForm(options: UseEventFormOptions) {
  const { getSchoolTimezone } = useSchoolDirectory();
  const quickUi = useQuickUi();
  const { initialData, isEditMode = false, isOpen, fixedClub } = options;
  const fixedClubId = fixedClub?.clubId ?? null;
  const fixedClubSchool = fixedClub?.club?.school;
  const getDefaults = useCallback(
    () => ({ ...getEventFormDefaults(getSchoolTimezone(getCurrentSchool())), club_id: fixedClubId }),
    [getSchoolTimezone, fixedClubId],
  );
  const { t } = useTranslation();

  // Existing unlinked events remain editable; new events require a club.
  const rules = useMemo<EventFormRules>(
    () => ({ requireClub: !isEditMode || initialData?.club_id != null }),
    [isEditMode, initialData?.club_id],
  );
  const validate = useCallback(
    (data: EventFormData, touched: Record<string, boolean>) =>
      validateEventForm(
        data,
        touched,
        {
          titleRequired: t("forms.titleRequired"),
          clubRequired: t("forms.clubRequired"),
          occurrenceRequired: t("forms.occurrenceRequired"),
          locationRequired: t("forms.locationRequired"),
        },
        rules,
      ) as Record<string, string>,
    [t, rules]
  );
  const form = useForm<EventFormData>({
    initialData,
    isEditMode,
    isOpen,
    getDefaults,
    validate,
  });

  const errors = form.errors as import("@/shared/types").ValidationErrors;

  const foodTag = useTagInput({
    onAdd: (value) => {
      form.updateField("food", [...form.formData.food, value]);
    },
  });

  const removeFood = useCallback((index: number) => {
    form.updateField(
      "food",
      form.formData.food.filter((_, i) => i !== index)
    );
  }, [form]);

  const updateOccurrence = useCallback(
    (index: number, field: "dtstart_local" | "dtend_local", value: string) => {
      form.setFormData((prev) => ({
        ...prev,
        occurrences: prev.occurrences.map((occurrence, currentIndex) =>
          currentIndex === index ? { ...occurrence, [field]: value } : occurrence
        ),
      }));
    },
    [form],
  );

  const updateOccurrenceTickets = useCallback(
    (index: number, tickets: boolean) => {
      form.setFormData((prev) => ({
        ...prev,
        occurrences: prev.occurrences.map((occurrence: EventFormOccurrence, currentIndex) =>
          currentIndex === index ? { ...occurrence, tickets } : occurrence
        ),
      }));
    },
    [form],
  );

  const updateTickets = useCallback(
    (tickets: EventFormTickets) => form.updateField("tickets", tickets),
    [form],
  );

  // A new date has tickets once tickets are on, until the club unticks it.
  const addOccurrence = useCallback(() => {
    form.setFormData((prev) => ({
      ...prev,
      occurrences: [...prev.occurrences, { dtstart_local: "", dtend_local: "", tickets: true }],
    }));
  }, [form]);

  const removeOccurrence = useCallback(
    (index: number) => {
      form.setFormData((prev) => ({
        ...prev,
        occurrences:
          prev.occurrences.length > 1
            ? prev.occurrences.filter((_, currentIndex) => currentIndex !== index)
            : prev.occurrences,
      }));
    },
    [form],
  );

  // The map follows the venue as typed; a saved event keeps its saved map location for its saved venue.
  const updateLocation = useCallback(
    (location: string) => {
      form.setFormData((prev) => withLocation(prev, location, isEditMode ? initialData : undefined));
    },
    [form, isEditMode, initialData],
  );

  // A club owner's event is their club's, in their club's campus time, from the moment both are known.
  const { setFormData } = form;
  useEffect(() => {
    if (fixedClubId == null) return;
    const timeZone = fixedClubSchool ? getSchoolTimezone(fixedClubSchool) : undefined;
    setFormData((prev) =>
      prev.club_id === fixedClubId && (!timeZone || prev.timeZone === timeZone)
        ? prev
        : { ...prev, club_id: fixedClubId, timeZone: timeZone ?? prev.timeZone },
    );
  }, [fixedClubId, fixedClubSchool, getSchoolTimezone, setFormData]);

  // Preserve the current poster until a replacement is uploaded.
  const { imagePreview, hasPickedImage, holdImage, onImageUpload, onRemoveImage, resetImage, storeImage } =
    useImageFile(initialData?.source_image_url ?? "");

  // Reset extras (food/image) on modal open; useForm owns formData/touched.
  const prevIsOpenRef = useRef(isOpen);
  const prevInitialDataRef = useRef<EventFormData | undefined>(undefined);

  useEffect(() => {
    if (isOpen && !prevIsOpenRef.current) {
      foodTag.reset();
      resetImage(initialData?.source_image_url ?? "");
      prevInitialDataRef.current = initialData;
    }
    prevIsOpenRef.current = isOpen;

    if (!isOpen) {
      prevInitialDataRef.current = undefined;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // Re-seed when initialData arrives after opening (e.g. fetched for admin edit).
  useEffect(() => {
    if (!isOpen) return;

    const shouldReseed =
      isEditMode && initialData && initialData !== prevInitialDataRef.current;

    if (shouldReseed && initialData) {
      form.setFormData(initialData);
      resetImage(initialData.source_image_url ?? "");
      prevInitialDataRef.current = initialData;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, isEditMode, initialData]);

  // Only creation requires a poster; existing events can be edited without one.
  const isValid = useMemo(
    () =>
      isEventFormValid(form.formData, errors, rules) &&
      Object.keys(eventTicketsErrors(form.formData)).length === 0 &&
      (!quickUi || typedFieldsRead(form.formData, initialData)) &&
      (isEditMode || Boolean(imagePreview)),
    [form.formData, errors, imagePreview, initialData, isEditMode, quickUi, rules],
  );

  // What the form opened with or a flyer filled in: a field that still holds it is the flyer's to fill.
  const untouchedRef = useRef(form.formData);
  /**
   * Fills in what was read from a flyer so far. What somebody typed meanwhile
   * stays, and so does a club owner's own club, whichever club the flyer names.
   */
  const fillFromFlyer = useCallback(
    (poster: EventPoster, complete: boolean) => {
      const { club_id: clubId, ...found } = eventPosterFields(poster, complete);
      const fields = fixedClubId == null && clubId != null ? { ...found, club_id: clubId } : found;
      const before = untouchedRef.current;
      untouchedRef.current = { ...before, ...fields };
      setFormData((current) => {
        const filled = fillUnchanged(current, before, fields);
        // The poster names the venue only; the map searches for it as written.
        return filled.location === current.location ? filled : withLocation(filled, filled.location);
      });
    },
    [setFormData, fixedClubId],
  );

  /** Back to what the form opened with: its fields, poster and food draft. */
  const { reset: resetForm } = form;
  const resetFood = foodTag.reset;
  const discard = useCallback(() => {
    resetForm();
    resetFood();
    resetImage(initialData?.source_image_url ?? "");
  }, [resetForm, resetFood, resetImage, initialData?.source_image_url]);

  /** What a save sends. A submit can come before the link box was left, so its link is completed here too, in its box as well. */
  const takeFormData = useCallback(() => {
    if (!quickUi) return form.formData;
    const taken = withCompletedSourceLink(form.formData, initialData);
    if (taken !== form.formData) setFormData(taken);
    return taken;
  }, [quickUi, form.formData, initialData, setFormData]);

  const markAllFieldsTouched = useCallback(() => {
    // useForm does not expose setTouched; touch each required field via handleBlur.
    const allTouched = markAllFieldsTouchedFn();
    Object.keys(allTouched).forEach((field) => form.handleBlur(field));
  }, [form]);

  return {
    formData: form.formData,
    updateField: form.updateField,

    updateOccurrence,
    updateOccurrenceTickets,
    addOccurrence,
    removeOccurrence,
    updateTickets,

    foodInput: foodTag.inputValue,
    setFoodInput: foodTag.setInputValue,
    addFood: foodTag.handleAdd,
    removeFood,

    updateLocation,
    fillFromFlyer,
    fixedClub: fixedClub ?? null,

    errors,
    touched: form.touched,
    handleBlur: form.handleBlur,
    isValid,
    /** A field or the poster changed since the form opened. */
    isDirty: form.isDirty || hasPickedImage,
    discard,

    imagePreview,
    holdImage,
    onImageUpload,
    onRemoveImage,
    storeImage,

    takeFormData,
    markAllFieldsTouched,
  };
}
