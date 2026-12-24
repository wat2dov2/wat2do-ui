import { useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { FormInput } from "@/shared/ui/form-field";
import { readPrice } from "@/shared/utils/currency";
import { completeLink } from "@/shared/utils/url";

/*
 * Boxes that read what people really type, instead of refusing it. Each says
 * in words under the box when it cannot, once the box was left or a submit
 * found it (`touched`).
 */

type TypedFieldProps<Value> = Omit<
  ComponentProps<typeof FormInput>,
  "type" | "format" | "inputMode" | "value" | "onChange" | "onBlur" | "error" | "note" | "suggestions"
> & {
  value: Value;
  onChange: (value: Value) => void;
};

/**
 * A link: one typed without https is completed when the box is left, and says
 * so. A submit can find it before that, so the form completes the value it
 * sends too (`completeLink`).
 */
export function FormLinkInput({ value, onChange, touched, ...field }: TypedFieldProps<string>) {
  const { t } = useTranslation();
  // What was last typed here; a link the form opened with is left as it is.
  const [typed, setTyped] = useState<string | null>(null);
  const [left, setLeft] = useState(false);
  const read = completeLink(typed ?? "");
  const isLink = completeLink(value) !== null && !(field.required && !value.trim());

  return (
    <FormInput
      {...field}
      format="link"
      value={value}
      onChange={(next) => {
        const text = String(next);
        setTyped(text);
        setLeft(false);
        onChange(text);
      }}
      onBlur={() => {
        // An empty box is only wrong once it is sent.
        setLeft(value.trim() !== "");
        if (typed === value && read && read.url !== value) onChange(read.url);
      }}
      error={isLink ? undefined : t("forms.linkNeeded")}
      touched={touched || left}
      note={read?.addedHttps && read.url === value ? t("forms.linkHttpsAdded") : ""}
    />
  );
}

/** A price in dollars, however it is typed (`readPrice`); NaN while it cannot be read. */
export function FormPriceInput({ value, onChange, touched, ...field }: TypedFieldProps<number>) {
  const { t } = useTranslation();
  const [typed, setTyped] = useState<string | null>(null);
  const [left, setLeft] = useState(false);
  const freeWord = t("common.free");
  // The typed text shows for as long as it is what the price was read from.
  const shown = typed !== null && Object.is(readPrice(typed, freeWord), value)
    ? typed
    : value > 0
      ? value.toFixed(Number.isInteger(value) ? 0 : 2)
      : "";

  return (
    <FormInput
      {...field}
      inputMode="decimal"
      value={shown}
      onChange={(next) => {
        const text = String(next);
        setTyped(text);
        setLeft(false);
        onChange(readPrice(text, freeWord));
      }}
      onBlur={() => {
        setLeft(true);
        // "5 dollars" becomes 5, the price that was read; "free" stays as typed.
        if (value > 0) setTyped(null);
      }}
      error={Number.isNaN(value) ? t("forms.priceUnreadable") : undefined}
      touched={touched || left}
      note=""
    />
  );
}
