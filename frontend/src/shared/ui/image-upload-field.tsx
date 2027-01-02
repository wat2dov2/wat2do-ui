import React, { useRef } from "react";
import { useTranslation } from "react-i18next";
import { X, ImagePlus } from "lucide-react";
import { Button, OUTLINE_CONTROL_STYLES } from "@/shared/ui/button";
import { Field, FieldLabel, FieldError } from "@/shared/ui/field";
import { cn } from "@/shared/lib/utils";

const PREVIEW_STYLES = {
  thumbnail: {
    container: "h-48",
    image: "size-full object-cover",
  },
  poster: {
    // Short enough for the next field to stay in sight on a phone.
    container: "flex max-h-64 items-center justify-center bg-secondary/30",
    image: "block max-h-64 max-w-full object-contain",
  },
} as const;

interface ImageUploadFieldProps {
  label: string;
  required?: boolean;
  imagePreview?: string;
  error?: string;
  onImageUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onRemoveImage?: () => void;
  accept?: string;
  fileInputRef?: React.RefObject<HTMLInputElement>;
  className?: string;
  multiple?: boolean;
  previewVariant?: keyof typeof PREVIEW_STYLES;
  /** What `imagePreview` shows: a field that also takes recordings previews a video. */
  previewMedia?: "image" | "video";
  /** The empty field's call to action, for a field that takes more than images. */
  uploadPrompt?: string;
}

export function ImageUploadField({
  label,
  required = false,
  imagePreview,
  error,
  onImageUpload,
  onRemoveImage,
  fileInputRef: externalRef,
  className = "",
  multiple = false,
  accept = "image/*",
  previewVariant = "thumbnail",
  previewMedia = "image",
  uploadPrompt,
}: ImageUploadFieldProps) {
  const { t } = useTranslation();
  const internalRef = useRef<HTMLInputElement>(null);
  const fileInputRef = externalRef || internalRef;
  const previewStyles = PREVIEW_STYLES[previewVariant];

  return (
    <Field className={className}
      onDragOver={(event) => {
        if (Array.from(event.dataTransfer.types).includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.files.length || !fileInputRef.current) return;
        event.preventDefault();
        const transfer = new DataTransfer();
        Array.from(event.dataTransfer.files).slice(0, multiple ? undefined : 1).forEach((file) => transfer.items.add(file));
        fileInputRef.current.files = transfer.files;
        fileInputRef.current.dispatchEvent(new Event("change", { bubbles: true }));
      }}
    >
      <FieldLabel required={required} className="text-sm font-medium text-foreground">
        {label}
      </FieldLabel>
      <input
        ref={fileInputRef}
        type="file"
        accept={accept}
        onChange={onImageUpload}
        className="hidden"
        multiple={multiple}
      />
      {imagePreview ? (
        <div className="relative">
          <div
            className={cn(
              "relative w-full overflow-hidden rounded-xl border border-border",
              previewStyles.container,
            )}
          >
            {previewMedia === "video" ? (
              <video
                src={imagePreview}
                controls
                muted
                playsInline
                className={previewStyles.image}
              />
            ) : (
              <img
                src={imagePreview}
                alt={t("qrCode.posterPreview")}
                className={previewStyles.image}
              />
            )}
          </div>
          {onRemoveImage && <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRemoveImage}
            aria-label={t("common.delete")}
            className="absolute top-2 right-2"
          >
            <X className="size-4" />
          </Button>}
        </div>
      ) : (
        <button
          type="button"
          data-elevation="control"
          aria-invalid={error ? true : undefined}
          onClick={() => fileInputRef.current?.click()}
          className={cn(
            OUTLINE_CONTROL_STYLES,
            "flex w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-xl px-3 py-6 text-center transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:ring-2 aria-invalid:ring-destructive/50 aria-invalid:bg-destructive/10 dark:aria-invalid:bg-destructive/20",
          )}
        >
          <ImagePlus className="size-8 text-muted-foreground" />
          <p className="text-base font-medium md:text-sm">
            {uploadPrompt ?? t("forms.clickToUploadImage")}
          </p>
        </button>
      )}
      {error && <FieldError>{error}</FieldError>}
    </Field>
  );
}
