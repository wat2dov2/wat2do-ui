import { useState, type ComponentProps, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

import {
  submitContactMessage,
  type ContactMessage,
} from "@/features/contact/api/contact.api";
import { controlBox } from "@/shared/config/controlBox";
import { toast } from "@/shared/hooks/use-toast";
import { getApiErrorMessage } from "@/shared/services/apiClient";
import { Button } from "@/shared/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/shared/ui/card";
import { FormLayout } from "@/shared/layout";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { LoadingButton } from "@/shared/ui/loading-button";
import { Textarea } from "@/shared/ui/textarea";
import { isEmailAddress } from "@/shared/utils/email";

const EMPTY_MESSAGE: ContactMessage = {
  email: "",
  message: "",
};

export function ContactForm(props: ComponentProps<typeof Card>) {
  const { t } = useTranslation();
  const [form, setForm] = useState<ContactMessage>(EMPTY_MESSAGE);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [triedToSend, setTriedToSend] = useState(false);
  const errors: Partial<ContactMessage> = triedToSend
    ? {
        email: isEmailAddress(form.email) ? undefined : t("forms.emailNeeded"),
        message: form.message.trim() ? undefined : t("forms.fieldRequired"),
      }
    : {};

  const setField = (field: keyof ContactMessage, value: string) => {
    setForm((current) => ({ ...current, [field]: value }));
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setTriedToSend(true);
    // The form brings the first marked field into view.
    if (isSubmitting || !isEmailAddress(form.email) || !form.message.trim()) return;

    setIsSubmitting(true);
    try {
      await submitContactMessage({
        email: form.email.trim(),
        message: form.message.trim(),
      });
      setForm(EMPTY_MESSAGE);
      setTriedToSend(false);
      setIsSubmitted(true);
    } catch (error) {
      toast({
        description: getApiErrorMessage(error, t("contact.form.error")),
        variant: "destructive",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Card {...props}>
      <CardHeader>
        <CardTitle>{t("contact.form.title")}</CardTitle>
        <CardDescription>{t("contact.form.description")}</CardDescription>
      </CardHeader>
      <CardContent>
        {isSubmitted ? (
          <div className="space-y-4">
            <p className="text-sm text-success">
              {t("contact.form.success")}
            </p>
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsSubmitted(false)}
            >
              {t("contact.form.sendAnother")}
            </Button>
          </div>
        ) : (
          <FormLayout onSubmit={(event) => void handleSubmit(event)}>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="contact-email" required>
                  {t("contact.form.email")}
                </FieldLabel>
                <Input
                  id="contact-email"
                  type="email"
                  value={form.email}
                  onChange={(event) => setField("email", event.target.value)}
                  placeholder={t("contact.form.emailPlaceholder")}
                  autoComplete="email"
                  required
                  aria-invalid={errors.email ? true : undefined}
                />
                <FieldError>{errors.email}</FieldError>
              </Field>
              <Field>
                <FieldLabel htmlFor="contact-message" required>
                  {t("contact.form.message")}
                </FieldLabel>
                <Textarea
                  id="contact-message"
                  value={form.message}
                  onChange={(event) => setField("message", event.target.value)}
                  maxLength={controlBox.contact.maximumMessageLength}
                  placeholder={t("contact.form.messagePlaceholder")}
                  className="min-h-36"
                  required
                  aria-invalid={errors.message ? true : undefined}
                />
                <FieldError>{errors.message}</FieldError>
              </Field>
              <LoadingButton
                type="submit"
                isLoading={isSubmitting}
                loadingText={t("contact.form.sending")}
                className="w-full sm:w-fit"
              >
                {t("contact.form.submit")}
              </LoadingButton>
            </FieldGroup>
          </FormLayout>
        )}
      </CardContent>
    </Card>
  );
}
