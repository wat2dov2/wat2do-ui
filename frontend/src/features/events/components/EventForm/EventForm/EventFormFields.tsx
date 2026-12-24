import { useId } from "react";
import { useTranslation } from "react-i18next";
import { MapPin, DollarSign, Utensils, Plus, Trash2, ExternalLink } from "lucide-react";
import {
  Field,
  FieldGroup,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSeparator,
  FieldSet,
} from "@/shared/ui/field";
import { FormGrid, Stack } from "@/shared/layout";
import { SwitchField } from "@/shared/ui/switch-field";
import { Button } from "@/shared/ui/button";
import { useAppConstants } from "@/shared/hooks/useAppConstants";
import { translateCategory } from "@/shared/utils/event";
import { FormDateTimePicker, FormInput, FormSelect, FormTextarea } from "@/shared/ui/form-field";
import { FormLinkInput, FormPriceInput } from "@/shared/ui/typed-field";
import { TagInput } from "@/shared/ui/tag-input";
import { ImageUploadField } from "@/shared/ui/image-upload-field";
import { ClubInput } from "@/features/clubs";
import { EventTicketsFieldSet } from "@/features/tickets";
import { useEventFormContext } from "@/features/events/components/EventForm/EventForm/EventFormContext";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { useQuickUi } from "@/shared/store/quickUi.store";

export function EventFormFields() {
  const registrationId = useId();
  const quickUi = useQuickUi();
  const { getSchoolTimezone } = useSchoolDirectory();
  const { event_categories: eventCategories } = useAppConstants();
  const { t } = useTranslation();
  const {
    editEventId,
    formData,
    updateField,
    errors,
    touched,
    handleBlur,
    clubs,
    updateOccurrence,
    updateOccurrenceTickets,
    addOccurrence,
    removeOccurrence,
    updateTickets,
    foodInput,
    setFoodInput,
    addFood,
    removeFood,
    imagePreview,
    isImageRequired,
    isClubFixed,
    updateLocation,
    onImageUpload,
    onRemoveImage,
  } = useEventFormContext();

  return (
    <FieldGroup>
      <FieldSet>
        <FieldGroup>
          <FormInput
            name="title"
            label={t("events.eventTitle")}
            required
            value={formData.title}
            onChange={(value) => updateField("title", value as string)}
            onBlur={() => handleBlur("title")}
            placeholder={t("forms.eventTitlePlaceholder")}
            error={errors.title}
            touched={touched.title}
          />

          <ClubInput
            value={formData.club_id}
            clubs={clubs}
            locked={isClubFixed}
            onChange={(clubId) => {
              updateField("club_id", clubId);
              const club = clubs.find((item) => item.id === clubId);
              if (club) updateField("timeZone", getSchoolTimezone(club.school));
            }}
            onBlur={() => handleBlur("club_id")}
            error={errors.club_id}
            touched={touched.club_id}
          />

          <Field>
            <Stack direction="horizontal" align="center" justify="between" wrap gap={3}>
              <FieldLabel>
                {t("forms.occurrences")} <span className="text-destructive">*</span>
              </FieldLabel>
              <Button
                type="button"
                onMouseDown={addOccurrence}
              >
                <Plus className="size-4" />
                {t("forms.addDate")}
              </Button>
            </Stack>
            <FieldDescription>{formData.timeZone}</FieldDescription>
            <FieldGroup>
              {formData.occurrences.map((occurrence, index) => (
                <FormGrid key={index} columns="withAction">
                  <FormDateTimePicker
                    name={`occurrences.${index}.dtstart_local`}
                    label={t("forms.startDateTime")}
                    required
                    value={occurrence.dtstart_local}
                    onChange={(value) => updateOccurrence(index, "dtstart_local", value)}
                    onBlur={() => handleBlur("occurrences")}
                    error={index === 0 ? errors.occurrences : undefined}
                    touched={touched.occurrences}
                  />
                  <FormDateTimePicker
                    name={`occurrences.${index}.dtend_local`}
                    label={t("forms.endDateTime")}
                    value={occurrence.dtend_local}
                    onChange={(value) => updateOccurrence(index, "dtend_local", value)}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onMouseDown={() => removeOccurrence(index)}
                    disabled={formData.occurrences.length === 1}
                    aria-label={t("forms.removeDate")}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </FormGrid>
              ))}
            </FieldGroup>
          </Field>

          <FormInput
            name="location"
            label={t("filters.location")}
            required
            value={formData.location}
            onChange={(value) => updateLocation(value as string)}
            onBlur={() => handleBlur("location")}
            placeholder={t("forms.locationPlaceholder")}
            labelIcon={<MapPin className="size-4" />}
            error={errors.location}
            touched={touched.location}
          />
        </FieldGroup>
      </FieldSet>

      <FieldSeparator />

      <EventTicketsFieldSet
        eventId={editEventId}
        formData={formData}
        onTicketsChange={updateTickets}
        onDateTicketsChange={updateOccurrenceTickets}
        showErrors={Boolean(touched.tickets)}
      />

      <FieldSet>
        <FieldLegend>{t("forms.optionalDetails")}</FieldLegend>
        <FieldGroup>
          <FormTextarea
            name="description"
            label={t("forms.description")}
            value={formData.description}
            onChange={(value) => updateField("description", value)}
            placeholder={t("forms.descriptionPlaceholder")}
            rows={2}
          />

          {quickUi ? (
            <FormLinkInput
              name="source_url"
              label={t("forms.sourceUrl")}
              value={formData.source_url ?? ""}
              onChange={(value) => updateField("source_url", value || null)}
              placeholder={t("forms.sourceUrlPlaceholder")}
              labelIcon={<ExternalLink className="size-4" />}
              touched={touched.source_url}
            />
          ) : (
            <FormInput
              name="source_url"
              label={t("forms.sourceUrl")}
              value={formData.source_url ?? ""}
              onChange={(value) => updateField("source_url", (value as string) || null)}
              placeholder={t("forms.sourceUrlPlaceholder")}
              labelIcon={<ExternalLink className="size-4" />}
            />
          )}

          <FormGrid>
            <FormSelect
              name="category"
              label={t("filters.category")}
              value={formData.category}
              onChange={(value) => updateField("category", value)}
              placeholder={t("forms.selectCategory")}
              options={eventCategories.map((cat) => ({ value: cat, label: translateCategory(cat, t) }))}
            />

            {/* An event with tickets costs what its tickets cost. */}
            {formData.tickets.enabled ? null : quickUi ? (
              <FormPriceInput
                name="price"
                label={t("filters.price")}
                value={formData.price}
                onChange={(value) => updateField("price", value)}
                placeholder={t("forms.pricePlaceholder")}
                prefix="$"
                labelIcon={<DollarSign className="size-4" />}
                inputClassName="text-secondary-foreground"
                touched={touched.price}
              />
            ) : (
              <FormInput
                name="price"
                label={t("filters.price")}
                type="number"
                value={formData.price}
                onChange={(value) => updateField("price", value as number)}
                placeholder={t("forms.pricePlaceholder")}
                step="0.01"
                min="0"
                prefix="$"
                labelIcon={<DollarSign className="size-4" />}
                inputClassName="text-secondary-foreground"
              />
            )}
          </FormGrid>

          <TagInput
            label={t("forms.foodProvided")}
            labelIcon={<Utensils className="size-4" />}
            value={formData.food}
            inputValue={foodInput}
            onInputChange={setFoodInput}
            onAdd={addFood}
            onRemove={removeFood}
            placeholder={t("forms.foodPlaceholder")}
          />

          {/* Tickets are the event's registration. */}
          {formData.tickets.enabled ? null : (
            <SwitchField
              id={registrationId}
              label={t("forms.registration")}
              checked={formData.registration}
              onCheckedChange={(checked) =>
                updateField("registration", checked)
              }
            />
          )}

          <ImageUploadField
            label={t("forms.eventImage")}
            required={isImageRequired}
            imagePreview={imagePreview}
            onImageUpload={onImageUpload}
            onRemoveImage={onRemoveImage}
            previewVariant="poster"
            error={
              isImageRequired && !imagePreview
                ? t("qrCode.posterImageRequired")
                : undefined
            }
          />
        </FieldGroup>
      </FieldSet>
    </FieldGroup>
  );
}
