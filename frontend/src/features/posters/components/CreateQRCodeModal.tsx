import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import React from "react";
import { useTranslation } from "react-i18next";
import { ImageUploadField } from "@/shared/ui/image-upload-field";
import { RadioOptionGroup } from "@/shared/ui/radio-option-group";
import { QRCodePreview } from "@/features/posters/components/QRCodePreview";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogClose,
} from "@/shared/ui/dialog";
import { Button } from "@/shared/ui/button";
import { LoadingButton } from "@/shared/ui/loading-button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/shared/ui/field";
import { FormInput, FormSelect } from "@/shared/ui/form-field";
import { FormActions, FormLayout, OptionalFields, RequiredFields } from "@/shared/layout";
import { ModalContentWrapper, ModalHeaderWrapper } from "@/shared/ui/modal-components";
import type { Event } from "@/shared/types";
import type { QRCode } from "@/features/posters/types";
import { toast } from "@/shared/hooks/use-toast";
import { useModalState } from "@/shared/hooks/useModalState";
import { useCreateQRCodeForm } from "@/features/posters/hooks/useCreateQRCodeForm";
import { useCreatePoster } from "@/features/posters/hooks/useCreatePoster";
import { uploadQRAsset } from "@/shared/services/uploadService";
import { generateQRCodeUrl } from "@/shared/utils/qrGenerator";
import { formatCardDate } from "@/shared/utils/date";

interface CreateQRCodeModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreate: (qrCode: QRCode) => void;
  events: Event[];
}

export function CreateQRCodeModal({
  isOpen,
  onClose,
  onCreate,
  events,
}: CreateQRCodeModalProps) {
  const { t, i18n } = useTranslation();
  const { getSchoolTimezone } = useSchoolDirectory();
  const form = useCreateQRCodeForm(events);
  const { createPoster } = useCreatePoster();

  const modalState = useModalState({
    onClose,
    resetFn: form.reset,
  });

  const [isGenerating, setIsGenerating] = React.useState(false);
  const [createError, setCreateError] = React.useState<string | null>(null);

  const handleGenerate = async () => {
    if (!form.validate()) return;
    setCreateError(null);
    setIsGenerating(true);
    try {
      const id = crypto.randomUUID();
      const destId =
        form.formData.destinationType === "event"
          ? form.formData.selectedEventId
          : form.formData.destinationType === "custom-url"
            ? form.formData.customUrl.trim()
            : null;
      const imageUrl = form.formData.imageFile
        ? await uploadQRAsset(form.formData.imageFile)
        : null;
      const qrCode = await createPoster({
        id,
        name: form.formData.name.trim(),
        description: form.formData.description.trim() || null,
        destination_type: form.formData.destinationType,
        destination_id: destId ?? undefined,
        // ``filters`` is typed strictly on the FE (FilterState) but the
        // backend persists opaque JSON - cast through unknown so the
        // payload type matches QrCodePosterBackend.filters:
        // ``Record<string, unknown> | unknown[] | null``.
        filters: form.formData.destinationType === "events-list"
          ? (form.formData.filters as unknown as Record<string, unknown>)
          : undefined,
        image_url: imageUrl,
      });
      form.setQrCodeId(qrCode.id);
      onCreate(qrCode);
      toast({
        title: t("qrCode.posterCreated"),
        description: t("qrCode.posterCreatedMessage", { name: qrCode.name }),
        variant: "success",
      });
    } catch (err) {
      console.error("Failed to create QR code:", err);
      setCreateError(err instanceof Error ? err.message : t("common.error"));
    } finally {
      setIsGenerating(false);
    }
  };

  const qrUrl = form.qrCodeId ? generateQRCodeUrl(form.qrCodeId) : "";

  const destinationOptions = [
    {
      value: "event",
      label: t("qrCode.specificEvent"),
      description: t("qrCode.specificEventDesc"),
    },
    {
      value: "events-list",
      label: t("qrCode.eventsList"),
      description: `${t("qrCode.eventsListDesc")} (${form.uniqueEvents.length} ${form.uniqueEvents.length === 1 ? t("common.event") : t("common.events")})`,
    },
    {
      value: "custom-url",
      label: t("qrCode.customUrl"),
      description: t("qrCode.customUrlDesc"),
    },
  ];

  return (
    <>
    <Dialog open={isOpen} onOpenChange={modalState.handleOpenChange}>
      <DialogContent className="p-0 max-w-2xl max-h-[90vh] overflow-y-auto">
        <ModalHeaderWrapper>
          <DialogHeader>
            <DialogTitle>{t("qrCode.createQRCode")}</DialogTitle>
            <DialogDescription>
              {t("qrCode.createQRCodeDescription")}
            </DialogDescription>
          </DialogHeader>
        </ModalHeaderWrapper>

        <ModalContentWrapper>
          {!form.qrCodeId ? (
            <FormLayout
              onSubmit={(event) => {
                event.preventDefault();
                void handleGenerate();
              }}
            >
              <RequiredFields>
                <FormInput
                  name="poster-name"
                  label={t("qrCode.posterName")}
                  required
                  value={form.formData.name}
                  onChange={(value) => form.updateField("name", String(value))}
                  placeholder={t("forms.posterNamePlaceholder")}
                  error={form.errors.name}
                  touched
                />

                <ImageUploadField
                  label={t("qrCode.posterImage")}
                  required
                  imagePreview={form.formData.imagePreview}
                  error={form.errors.image}
                  onImageUpload={form.handleImageUpload}
                  onRemoveImage={form.handleRemoveImage}
                  fileInputRef={form.fileInputRef}
                />

                <Field>
                  <FieldLabel required>{t("qrCode.destination")}</FieldLabel>
                  <RadioOptionGroup
                    options={destinationOptions}
                    value={form.formData.destinationType}
                    onChange={(value) =>
                      form.updateField(
                        "destinationType",
                        value as "event" | "events-list" | "custom-url",
                      )
                    }
                    name="destinationType"
                  />
                </Field>

                {form.formData.destinationType === "event" && (
                  <FormSelect
                    name="poster-event"
                    label={t("qrCode.selectEvent")}
                    required
                    value={form.formData.selectedEventId?.toString() ?? ""}
                    onChange={(value) =>
                      form.updateField("selectedEventId", parseInt(value))
                    }
                    placeholder={t("forms.chooseEvent")}
                    options={form.uniqueEvents.map((event) => ({
                      value: event.id.toString(),
                      label: `${event.title} - ${formatCardDate(event, getSchoolTimezone(event.school), i18n.language || "en-US")}`,
                    }))}
                    error={form.errors.selectedEventId}
                    touched
                  />
                )}

                {form.formData.destinationType === "custom-url" && (
                  <FormInput
                    name="poster-url"
                    label={t("qrCode.url")}
                    type="url"
                    required
                    value={form.formData.customUrl}
                    onChange={(value) => form.updateField("customUrl", String(value))}
                    placeholder={t("forms.urlPlaceholder")}
                    error={form.errors.customUrl}
                    touched
                  />
                )}
              </RequiredFields>

              <OptionalFields>
                <FormInput
                  name="poster-description"
                  label={t("forms.description")}
                  value={form.formData.description}
                  onChange={(value) => form.updateField("description", String(value))}
                  placeholder={t("forms.descriptionPlaceholder")}
                />

                {form.formData.destinationType === "events-list" && (
                  <Field>
                    <FieldLabel>{t("qrCode.filterEvents")}</FieldLabel>
                    <FieldDescription>{t("qrCode.filterEventsDesc")}</FieldDescription>
                    <div className="p-4 border border-border rounded-xl bg-secondary/50">
                      <p className="text-xs text-muted-foreground">
                        {t("qrCode.advancedFilteringMessage")}
                      </p>
                    </div>
                  </Field>
                )}
              </OptionalFields>

              {createError && <FieldError>{createError}</FieldError>}
              <FormActions align="start">
                <DialogClose asChild>
                  <Button variant="outline" type="button">
                    {t("common.cancel")}
                  </Button>
                </DialogClose>
                <LoadingButton
                  type="submit"
                  isLoading={isGenerating}
                  loadingText={t("common.pleaseWait")}
                >
                  {t("qrCode.generateQRCode")}
                </LoadingButton>
              </FormActions>
            </FormLayout>
          ) : (
            <QRCodePreview
              qrUrl={qrUrl}
              name={form.formData.name}
              onDone={onClose}
              doneLabel={t("qrCode.done")}
              successMessage={t("qrCode.qrCodeGeneratedSuccessfully")}
            />
          )}
        </ModalContentWrapper>
      </DialogContent>
    </Dialog>
    </>
  );
}
