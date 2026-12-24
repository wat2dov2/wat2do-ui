import { useId, type ChangeEvent, type ComponentProps, type ReactNode } from "react";
import { Input } from "@/shared/ui/input";
import { SuggestionInput, type InputSuggestions } from "@/shared/ui/suggestion-input";
import { Textarea } from "@/shared/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { DateTimePicker } from "@/shared/ui/date-time-picker";
import {
  Field,
  FieldLabel,
  FieldError,
  FieldNote,
} from "@/shared/ui/field";
import { cn } from "@/shared/lib/utils";

interface BaseFormFieldProps {
  name: string;
  label: string;
  required?: boolean;
  error?: string;
  touched?: boolean;
  onBlur?: () => void;
  labelIcon?: ReactNode;
  className?: string;
}

interface FormInputProps extends BaseFormFieldProps {
  disabled?: boolean;
  type?: "text" | "email" | "number" | "time" | "tel" | "url";
  /** "integer" is digits only, as typed; unlike type "number", clearing it leaves it empty. */
  format?: ComponentProps<typeof Input>["format"];
  inputMode?: ComponentProps<"input">["inputMode"];
  value: string | number;
  onChange: (value: string | number) => void;
  placeholder?: string;
  step?: string;
  min?: string | number;
  prefix?: string;
  inputClassName?: string;
  /** A dropdown of matches for what is typed, picked with a click or the keyboard. */
  suggestions?: InputSuggestions;
  /** What the form did with the typed value, said under the box; empty while there is nothing to say. */
  note?: string;
}

interface FormSelectProps extends BaseFormFieldProps {
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
  placeholder?: string;
}


interface FormDateTimePickerProps extends BaseFormFieldProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}

interface FormTextareaProps extends BaseFormFieldProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  rows?: number;
}

export function FormInput({
  name,
  label,
  required = false,
  disabled = false,
  error,
  touched,
  onBlur,
  labelIcon,
  type = "text",
  format,
  inputMode,
  value,
  onChange,
  placeholder,
  step,
  min,
  prefix,
  className,
  inputClassName,
  suggestions,
  note,
}: FormInputProps) {
  const hasError = touched && error;
  const instanceId = useId();
  const id = `field-${name}-${instanceId}`;
  // A field that explains what it read ties its line under the box to the box.
  const messageId = note === undefined ? undefined : `${id}-message`;

  const inputProps = {
    id,
    disabled,
    type,
    format,
    inputMode,
    required,
    value,
    onChange: (e: ChangeEvent<HTMLInputElement>) => {
      if (type === "number") {
        const newValue = e.target.value === "" ? 0 : parseFloat(e.target.value) || 0;
        onChange(newValue);
      } else {
        onChange(e.target.value);
      }
    },
    onBlur,
    placeholder,
    step,
    min,
    "aria-invalid": hasError ? true : undefined,
    "aria-describedby": hasError || note ? messageId : undefined,
    className: cn(
      "w-full",
      prefix && "pl-7",
      inputClassName
    ),
  };
  const inputElement = suggestions
    ? <SuggestionInput {...inputProps} suggestions={suggestions} />
    : <Input {...inputProps} />;

  return (
    <Field className={className}>
      <FieldLabel
        htmlFor={id}
        className="text-sm font-medium text-foreground flex items-center gap-1.5"
      >
        {labelIcon}
        {label}
        {required && <span className="text-destructive">*</span>}
      </FieldLabel>
      {prefix ? (
        <div className="relative">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm z-10">
            {prefix}
          </span>
          {inputElement}
        </div>
      ) : (
        inputElement
      )}
      {hasError && (
        <FieldError id={messageId} className="text-xs">{error}</FieldError>
      )}
      {note === undefined ? null : (
        <FieldNote id={messageId}>{hasError ? "" : note}</FieldNote>
      )}
    </Field>
  );
}

export function FormSelect({
  name,
  label,
  required = false,
  error,
  touched,
  onBlur,
  labelIcon,
  value,
  onChange,
  options,
  placeholder,
  className,
}: FormSelectProps) {
  const hasError = touched && error;
  const instanceId = useId();
  const id = `field-${name}-${instanceId}`;

  return (
    <Field className={className}>
      <FieldLabel
        htmlFor={id}
        className="text-sm font-medium text-foreground flex items-center gap-1.5"
      >
        {labelIcon}
        {label}
        {required && <span className="text-destructive">*</span>}
      </FieldLabel>
      <Select
        value={value}
        onValueChange={(newValue) => {
          onChange(newValue);
          if (onBlur) onBlur();
        }}
      >
        <SelectTrigger
          id={id}
          aria-invalid={hasError ? true : undefined}
          className="w-full"
        >
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {hasError && (
        <FieldError className="text-xs">{error}</FieldError>
      )}
    </Field>
  );
}


export function FormDateTimePicker({
  name,
  label,
  required = false,
  error,
  touched,
  onBlur,
  labelIcon,
  value,
  onChange,
  placeholder,
  className,
}: FormDateTimePickerProps) {
  const hasError = touched && error;
  const instanceId = useId();
  const id = `field-${name}-${instanceId}`;

  return (
    <Field className={className}>
      <FieldLabel
        htmlFor={id}
        className="text-sm font-medium text-foreground flex items-center gap-1.5"
      >
        {labelIcon}
        {label}
        {required && <span className="text-destructive">*</span>}
      </FieldLabel>
      <DateTimePicker
        id={id}
        value={value}
        onChange={onChange}
        onBlur={onBlur}
        placeholder={placeholder}
        aria-invalid={hasError ? true : undefined}
      />
      {hasError && (
        <FieldError className="text-xs">{error}</FieldError>
      )}
    </Field>
  );
}

export function FormTextarea({
  name,
  label,
  required = false,
  error,
  touched,
  onBlur,
  labelIcon,
  value,
  onChange,
  placeholder,
  rows = 2,
  className,
}: FormTextareaProps) {
  const hasError = touched && error;
  const instanceId = useId();
  const id = `field-${name}-${instanceId}`;

  return (
    <Field className={className}>
      <FieldLabel
        htmlFor={id}
        className="text-sm font-medium text-foreground flex items-center gap-1.5"
      >
        {labelIcon}
        {label}
        {required && <span className="text-destructive">*</span>}
      </FieldLabel>
      <Textarea
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        placeholder={placeholder}
        rows={rows}
        aria-invalid={hasError ? true : undefined}
        className="w-full"
      />
      {hasError && (
        <FieldError className="text-xs">{error}</FieldError>
      )}
    </Field>
  );
}
