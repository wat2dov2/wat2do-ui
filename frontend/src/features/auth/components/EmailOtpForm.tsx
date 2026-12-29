import {
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type FormEvent,
  type ReactNode,
} from "react";
import { AlertCircle } from "lucide-react";
import { useTranslation } from "react-i18next";

import { CodeResend } from "@/features/auth/components/CodeResend";
import { useEmailHint } from "@/features/auth/hooks/useEmailHint";
import {
  useEmailOtpFlow,
  type VerifiedOtpSession,
} from "@/features/auth/hooks/useEmailOtpFlow";
import type { AccountAction } from "@/features/auth/lib/accountActions";
import type { EmailProblem } from "@/features/auth/lib/emailHint";
import { rememberPendingAction } from "@/features/auth/store/signupPrompt.store";
import { Stack } from "@/shared/layout";
import { Button } from "@/shared/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldSet,
} from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/shared/ui/input-otp";
import { LoadingButton } from "@/shared/ui/loading-button";
import { cn } from "@/shared/lib/utils";
import { getCurrentSchool, resolveSchool } from "@/shared/constants/schools";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { useCoarsePointer } from "@/shared/hooks/useCoarsePointer";
import { useQuickUi } from "@/shared/store/quickUi.store";

const EMAIL_HINT_KEYS: Record<EmailProblem, string> = {
  at: "auth.emailHint.at",
  oneAt: "auth.emailHint.oneAt",
  space: "auth.emailHint.space",
  start: "auth.emailHint.start",
  dots: "auth.emailHint.dots",
  school: "auth.emailHint.school",
  ending: "auth.emailHint.ending",
};

interface EmailOtpFormProps extends Omit<ComponentProps<"form">, "onSubmit"> {
  disabled?: boolean;
  actionLabel?: string;
  requestCodeLabel?: string;
  initialEmail?: string;
  school?: string | null;
  invitationToken?: string;
  returnTo?: string;
  isEmailLocked?: boolean;
  /** Whether a keyboard-oriented surface should focus its first field on mount. */
  focusOnMount?: boolean;
  /**
   * An extra requirement the host owns (terms accepted, a time selected). It
   * gates both steps: a code should not be sent for a sign-in the user cannot
   * complete, and the emailed code would otherwise be a dead end.
   */
  isSubmitDisabled?: boolean;
  /** Explain a host-owned requirement on the disabled submit control. */
  submitDisabledReason?: string;
  /** Drawn under the first step's button, from the email typed so far. */
  requestFooter?: (email: string) => ReactNode;
  footer?: ReactNode;
  /**
   * Keeps the first step's button pressable before an email is typed and runs
   * this instead of asking for one, e.g. Going opening the sign-up popup.
   */
  onIncompleteRequest?: () => void;
  /**
   * The action this sign-in is for, when its control carries it out once the
   * visitor is signed in (`useAccountAction`): it is kept when the code is
   * sent, so the emailed link, opened in a new tab, brings them back to this
   * page to finish it too.
   */
  pendingAction?: AccountAction;
  onAuthenticated?: (
    session: VerifiedOtpSession,
    email: string,
  ) => void | Promise<void>;
}

export function EmailOtpForm({
  disabled = false,
  actionLabel,
  requestCodeLabel,
  initialEmail,
  school,
  invitationToken,
  returnTo,
  isEmailLocked = false,
  focusOnMount = true,
  isSubmitDisabled = false,
  submitDisabledReason,
  requestFooter,
  footer,
  onIncompleteRequest,
  pendingAction,
  onAuthenticated,
  className,
  children,
  ...props
}: EmailOtpFormProps) {
  const { t } = useTranslation();
  const fieldId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const submittedOtpRef = useRef<string | null>(null);
  const [hostnameSchool, setHostnameSchool] = useState<string | null>(null);
  const [isCompletingAction, setIsCompletingAction] = useState(false);
  const { schoolBySlug } = useSchoolDirectory();
  const quickUi = useQuickUi();
  const flow = useEmailOtpFlow({
    initialEmail,
    invitationToken,
    returnTo,
  });
  const emailId = `${fieldId}-email`;
  const emailHintId = `${fieldId}-email-hint`;
  const otpId = `${fieldId}-otp`;
  const otpSentId = `${fieldId}-otp-sent`;
  const isBusy = flow.isLoading || isCompletingAction;
  // Absent rather than false while nothing is refused, so the attributes stay off the DOM.
  const refused = flow.isRefused || undefined;
  useEffect(() => {
    if (!flow.emailSent || flow.otpToken.length !== 6) {
      submittedOtpRef.current = null;
      return;
    }
    if (
      disabled ||
      isBusy ||
      isSubmitDisabled ||
      submittedOtpRef.current === flow.otpToken
    )
      return;
    submittedOtpRef.current = flow.otpToken;
    formRef.current?.requestSubmit();
  }, [flow.emailSent, flow.otpToken, disabled, isBusy, isSubmitDisabled]);
  const incompleteGoesElsewhere = onIncompleteRequest !== undefined && !flow.emailSent && !flow.isFormValid;
  const resolvedRequestCodeLabel = requestCodeLabel ?? t("auth.continue");
  const resolvedActionLabel = actionLabel ?? t("auth.verifyOtp");
  const schoolSlug =
    school || hostnameSchool ? resolveSchool(school ?? hostnameSchool) : "";
  const emailDomain =
    schoolBySlug.get(schoolSlug)?.email_domains?.[0] ?? "school.edu";
  const { hint, ...emailField } = useEmailHint({
    email: flow.email,
    schoolDomain: emailDomain,
    enabled: quickUi && !flow.emailSent && !isEmailLocked,
  });
  const emailInvalid = refused || (hint ? true : undefined);

  useEffect(() => {
    setHostnameSchool(getCurrentSchool());
  }, []);

  // On touch devices autofocus pops the keyboard and scrolls/scales the page
  // into the field, both when this form first mounts and when it swaps to the
  // code step. Desktop keeps it so the form is usable straight from the
  // keyboard. Resolved on the first render, since autoFocus is applied at
  // mount and a value arriving later would be too late to suppress it.
  const isCoarsePointer = useCoarsePointer();
  const autoFocusFields = focusOnMount && !isCoarsePointer;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (disabled || isBusy || isSubmitDisabled) {
      return;
    }

    if (pendingAction && !flow.emailSent) rememberPendingAction(pendingAction);
    const session = await flow.onSubmit();
    if (!session || !onAuthenticated) {
      return;
    }

    setIsCompletingAction(true);
    try {
      await onAuthenticated(session, flow.email.trim());
    } finally {
      setIsCompletingAction(false);
    }
  };

  return (
    <form
      ref={formRef}
      data-slot="email-otp-form"
      className={cn("w-full", className)}
      onSubmit={(event) => void handleSubmit(event)}
      {...props}
    >
      <FieldSet disabled={disabled || isBusy} className="gap-4">
        {/* A refused email or code turns its field red and shakes it once. */}
        {!flow.emailSent ? (
          <Field data-invalid={emailInvalid}>
            <FieldLabel htmlFor={emailId}>{t("auth.emailLabel")}</FieldLabel>
            <Input
              id={emailId}
              type="email"
              value={flow.email}
              onChange={(event) => {
                flow.onEmailChange(event.target.value);
                emailField.onEdit(event.target.value);
              }}
              onFocus={emailField.onEnterField}
              onBlur={emailField.onLeaveField}
              onKeyDown={(event) => {
                if (event.key === "Enter") emailField.showNow();
              }}
              placeholder={t("auth.emailPlaceholder", {
                domain: emailDomain,
              })}
              disabled={isEmailLocked || isBusy}
              autoComplete="email"
              autoFocus={autoFocusFields}
              required
              aria-invalid={emailInvalid}
              aria-describedby={hint ? emailHintId : undefined}
              className={cn(refused && "animate-shake")}
            />
            {quickUi ? (
              // Empty, it takes no room: its margin gives back the field's gap.
              <p
                id={emailHintId}
                aria-live="polite"
                className="flex items-center gap-1.5 text-sm text-destructive empty:-mt-2"
              >
                {hint ? (
                  <>
                    <AlertCircle className="size-4 shrink-0" aria-hidden />
                    {t(EMAIL_HINT_KEYS[hint.problem], { example: hint.example })}
                  </>
                ) : null}
              </p>
            ) : null}
          </Field>
        ) : (
          <Field data-invalid={refused}>
            <FieldLabel htmlFor={otpId}>{t("auth.otpLabel")}</FieldLabel>
            <FieldDescription id={otpSentId}>
              {t(quickUi ? "auth.codeWait.sentTo" : "auth.otpDescription", { email: flow.email.trim() })}
            </FieldDescription>
            <Stack align="center">
              <InputOTP
                id={otpId}
                maxLength={6}
                value={flow.otpToken}
                onChange={flow.onOtpChange}
                disabled={isBusy}
                autoComplete="one-time-code"
                aria-label={t("auth.otpLabel")}
                aria-describedby={otpSentId}
                autoFocus={autoFocusFields}
                aria-invalid={refused}
              >
                <InputOTPGroup className={cn(refused && "animate-shake")}>
                  {Array.from({ length: 6 }, (_, index) => (
                    <InputOTPSlot key={index} index={index} aria-invalid={refused} />
                  ))}
                </InputOTPGroup>
              </InputOTP>
            </Stack>
          </Field>
        )}

        {children}

        <FieldError>{flow.error}</FieldError>

        <LoadingButton
          type={incompleteGoesElsewhere ? "button" : "submit"}
          onClick={incompleteGoesElsewhere ? onIncompleteRequest : undefined}
          disabled={(!flow.isFormValid && !incompleteGoesElsewhere) || isSubmitDisabled}
          disabledReason={isSubmitDisabled ? submitDisabledReason : undefined}
          isLoading={isBusy}
          className="w-full"
        >
          {flow.emailSent ? resolvedActionLabel : resolvedRequestCodeLabel}
        </LoadingButton>

        {!flow.emailSent ? null : quickUi ? (
          <CodeResend onResend={flow.sendAnotherCode} />
        ) : (
          <Stack align="center" gap={2}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void flow.onResend()}
              disabled={isBusy}
            >
              {t("auth.resendOtp")}
            </Button>
          </Stack>
        )}

        {!flow.emailSent ? requestFooter?.(flow.email) : null}
        {footer}
      </FieldSet>
    </form>
  );
}
