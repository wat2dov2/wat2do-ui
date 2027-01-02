import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/button";
import { ImageUploadField } from "@/shared/ui/image-upload-field";
import { Section, Stack } from "@/shared/layout";
import type { ImageParse } from "@/shared/hooks/useImageParse";

interface ImageParseStepProps {
  title: string;
  imageParse: ImageParse;
  /** Offered where an image is optional, so the form can be filled by hand. */
  onSkip?: () => void;
}

/** First step of a submission: an uploaded or pasted image opens the form and fills it in. */
export function ImageParseStep({ title, imageParse, onSkip }: ImageParseStepProps) {
  const { t } = useTranslation();

  return (
    <Section variant="surface" data-content-width="sm">
      <Stack align="center" gap={4}>
        <h2 className="text-center text-lg font-semibold text-foreground">{title}</h2>

        <div className="w-full">
          <ImageUploadField
            fileInputRef={imageParse.fileInputRef}
            label={t("forms.clickToUploadOrPasteImage")}
            accept={imageParse.accept}
            onImageUpload={imageParse.onImageUpload}
          />
        </div>

        {onSkip ? (
          <Button type="button" variant="ghost" onClick={onSkip}>
            {t("forms.skipImageUpload")}
          </Button>
        ) : null}
      </Stack>
    </Section>
  );
}
