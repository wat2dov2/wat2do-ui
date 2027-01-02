"use client";

import { PageShellHeader } from "@/shared/layout/page-shell-header";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import { LoginRequiredBadge, useAuthState } from "@/features/auth";
import { usePositionSubmission } from "@/features/positions/hooks/usePositionSubmission";
import { Container, FormActions, FormGrid, FormLayout, OptionalFields, RequiredFields, Stack } from "@/shared/layout";
import { Button } from "@/shared/ui/button";
import { LoadingButton } from "@/shared/ui/loading-button";
import { FormInput, FormSelect, FormTextarea } from "@/shared/ui/form-field";
import { FormLinkInput } from "@/shared/ui/typed-field";
import { Field, FieldError, FieldLabel, FieldSet } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { ClubInput } from "@/features/clubs";
import { ImageUploadField } from "@/shared/ui/image-upload-field";
import { ImageParseReport } from "@/shared/components/ImageParseReport";
import { ImageParseStep } from "@/shared/components/ImageParseStep";
import { ROUTES } from "@/shared/constants/routes";
import type { PositionType } from "@/shared/types";
import { POSITION_TYPES } from "@/features/positions/api/positions.api";

export function SubmitPositionPage() {
  const { t } = useTranslation();
  const form = usePositionSubmission();
  const data = form.data;
  const clubs = form.clubs;
  const { isAdmin, clubs: managedClubs } = useAuthState();
  // Admins and the club's own team publish straight away; the server decides the same.
  const canPublish = isAdmin || managedClubs.some(club => club.id === data.club_id);
  return (
    <Container size="sm">
      <Stack gap={6}>
        <PageShellHeader route={ROUTES.POSITION_SUBMIT} badge={<LoginRequiredBadge />} />
        {form.submitted ? (
          <Stack gap={3}><p role="status">{t(form.published ? "positions.published" : "positions.submitted")}</p><Button asChild><Link href={ROUTES.POSITIONS}>{t("navigation.positions")}</Link></Button></Stack>
        ) : !form.formOpen ? (
          <ImageParseStep
            title={t("positions.uploadImage")}
            processingLabel={t("positions.processingImage")}
            imageParse={form.imageParse}
            onSkip={form.openForm}
          />
        ) : (
          <FormLayout onSubmit={form.submit}>
            <FieldSet disabled={form.busy} className="gap-8">
              <ImageParseReport imageParse={form.imageParse} />
              <RequiredFields>
                <Field>
                  <ClubInput value={data.club_id || null} clubs={clubs} locked={form.isClubFixed} onChange={clubId => form.edit({ club_id: clubId ?? 0 })} error={form.errors.club} touched />
                  {form.clubsFailed ? <Button type="button" variant="outline" onClick={() => void form.retryClubs()}>{t("common.tryAgain")}</Button> : null}
                </Field>
                <FormInput name="position-title" placeholder={t("positions.placeholders.title")} label={t("positions.title")} required value={data.title} onChange={title => form.edit({ title: String(title) })} error={form.errors.title} touched />
                <FormTextarea name="position-description" placeholder={t("positions.placeholders.description")} label={t("forms.description")} required value={data.description} onChange={description => form.edit({ description })} rows={5} error={form.errors.description} touched />
                {form.readsLink ? (
                  <FormLinkInput name="position-source" placeholder={t("forms.sourceUrlPlaceholder")} label={t("forms.sourceUrl")} required value={data.source_url} onChange={source_url => form.edit({ source_url })} touched={form.triedToSend} />
                ) : (
                  <FormInput name="position-source" placeholder={t("forms.sourceUrlPlaceholder")} type="url" label={t("forms.sourceUrl")} required value={data.source_url} onChange={value => form.edit({ source_url: String(value) })} error={form.errors.link} touched />
                )}
              </RequiredFields>
              <OptionalFields>
                <ImageUploadField label={t("qrCode.posterImage")} imagePreview={form.image.imagePreview || undefined} onImageUpload={form.image.onImageUpload} onRemoveImage={form.image.onRemoveImage} previewVariant="poster" />
                <FormGrid columns={2}>
                  <FormSelect name="position-type" label={t("positions.typeLabel")} value={data.position_type} onChange={value => form.edit({ position_type: value as PositionType })} options={POSITION_TYPES.map(value => ({ value, label: t(`positions.types.${value}`) }))} />
                  <FormSelect name="position-paid" label={`${t("positions.paid")} / ${t("positions.unpaid")}`} value={data.is_paid === null ? "unknown" : data.is_paid ? "paid" : "unpaid"} onChange={value => form.edit({ is_paid: value === "unknown" ? null : value === "paid" })} options={["unknown", "paid", "unpaid"].map(value => ({ value, label: t(`positions.${value}`) }))} />
                  <FormInput name="position-compensation" placeholder={t("positions.placeholders.compensation")} label={t("positions.compensationLabel")} value={data.compensation ?? ""} onChange={value => form.edit({ compensation: String(value) || null })} />
                  <FormInput name="position-commitment" placeholder={t("positions.placeholders.commitment")} label={t("positions.commitmentLabel")} value={data.commitment ?? ""} onChange={value => form.edit({ commitment: String(value) || null })} />
                  <FormInput name="position-location" placeholder={t("forms.locationPlaceholder")} label={t("positions.locationLabel")} value={data.location ?? ""} onChange={value => form.edit({ location: String(value) || null })} />
                  <FormInput name="position-contact" placeholder={t("positions.placeholders.contact")} type="email" label={t("positions.contactLabel")} value={data.contact_email ?? ""} onChange={value => form.edit({ contact_email: String(value) || null })} error={form.errors.contact} touched />
                  <Field><FieldLabel htmlFor="position-deadline">{t("positions.deadlineLabel")}</FieldLabel><Input id="position-deadline" type="date" value={data.deadline_date ?? ""} onChange={event => form.edit({ deadline_date: event.target.value || null, deadline_at: null })} /></Field>
                </FormGrid>
                <FormTextarea name="position-requirements" placeholder={t("positions.placeholders.requirements")} label={t("positions.requirements")} value={(data.requirements ?? []).join("\n")} onChange={value => form.edit({ requirements: value.split("\n") })} />
              </OptionalFields>
              {form.error ? <FieldError role="alert">{form.error}</FieldError> : null}
              <FormActions><LoadingButton type="submit" isLoading={form.busy}>{t(canPublish ? "positions.addPosition" : "events.submitForReview")}</LoadingButton></FormActions>
            </FieldSet>
          </FormLayout>
        )}
      </Stack>
    </Container>
  );
}
