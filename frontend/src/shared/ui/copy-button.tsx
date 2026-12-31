import type { ComponentProps } from "react";
import { Check, Copy } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useCopyText } from "@/shared/hooks/useCopyText";
import { Button } from "@/shared/ui/button";

/** Copies `text`, and says so in a toast and with a check. */
export function CopyButton({ text, variant = "outline" }: { text: string } & Pick<ComponentProps<typeof Button>, "variant">) {
  const { t } = useTranslation();
  const { copied, copy } = useCopyText();
  return (
    <Button
      type="button"
      variant={variant}
      size="sm"
      onClick={() => void copy(text, { copied: t("common.copied"), failed: t("common.copyFailed") })}
    >
      {copied ? <Check /> : <Copy />}
      {t("common.copy")}
    </Button>
  );
}
