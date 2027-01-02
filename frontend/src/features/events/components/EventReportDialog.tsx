import { useState, type FormEvent } from "react";
import { CheckCircle2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/shared/ui/drawer";
import { LoadingButton } from "@/shared/ui/loading-button";
import { FormTextarea } from "@/shared/ui/form-field";
import { toast } from "@/shared/hooks/use-toast";
import { DrawerBody, FormLayout } from "@/shared/layout";
import { reportEventToBackend } from "@/features/events/api/events.api";
import { getApiErrorMessage } from "@/shared/services/apiClient";

interface EventReportDialogProps {
  eventId: number;
  eventTitle: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function EventReportDialog({
  eventId,
  eventTitle,
  open,
  onOpenChange,
}: EventReportDialogProps) {
  const { t } = useTranslation();
  const [reason, setReason] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [triedToSend, setTriedToSend] = useState(false);

  const trimmedReason = reason.trim();

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setTriedToSend(true);
    if (!trimmedReason || isSubmitting) return;
    setIsSubmitting(true);
    try {
      await reportEventToBackend(eventId, trimmedReason);
      setIsSubmitted(true);
    } catch (err) {
      console.error("Failed to report event:", err);
      toast({
        description: getApiErrorMessage(
          err,
          t("events.reportDialog.submitFailed"),
        ),
        variant: "destructive",
      });
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Drawer open={open} onOpenChange={(nextOpen) => !isSubmitting && onOpenChange(nextOpen)}>
      <DrawerContent className="overflow-hidden p-0">
        {isSubmitted ? (
          <>
            <DrawerBody className="mx-auto w-full max-w-md">
              <DrawerHeader icon={CheckCircle2} className="p-0">
                <DrawerTitle>{t("events.reportDialog.submittedTitle")}</DrawerTitle>
                <DrawerDescription>
                  {t("events.reportDialog.submittedDescription", { title: eventTitle })}
                </DrawerDescription>
              </DrawerHeader>
            </DrawerBody>
          </>
        ) : (
          <FormLayout onSubmit={handleSubmit} className="flex min-h-0 flex-auto flex-col space-y-0">
            <DrawerBody className="mx-auto w-full max-w-md">
              <DrawerHeader className="p-0 text-start">
                <DrawerTitle>{t("events.reportDialog.title")}</DrawerTitle>
                <DrawerDescription>
                  {t("events.reportDialog.description", { title: eventTitle })}
                </DrawerDescription>
              </DrawerHeader>

              <FormTextarea
                name="event-report-reason"
                label={t("events.reportDialog.placeholder")}
                required
                value={reason}
                onChange={setReason}
                maxLength={500}
                rows={4}
                disabled={isSubmitting}
                autoFocus
                error={trimmedReason ? undefined : t("forms.fieldRequired")}
                touched={triedToSend}
              />
            </DrawerBody>
            <DrawerFooter className="flex-row justify-end gap-2">
              <LoadingButton
                type="submit"
                isLoading={isSubmitting}
                loadingText={t("common.submitting")}
              >
                {t("events.reportDialog.submit")}
              </LoadingButton>
            </DrawerFooter>
          </FormLayout>
        )}
      </DrawerContent>
    </Drawer>
  );
}
