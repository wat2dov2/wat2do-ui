import { useCallback, useState, type ChangeEvent } from "react";
import { uploadEventImageUnsigned } from "@/shared/services/uploadService";
import { shrinkPhoto } from "@/shared/utils/shrinkPhoto";

/** A picked image, and where it is stored if that happened already or is happening now. */
interface PickedImage {
  file: File;
  stored: Promise<string | null>;
}

const NOT_STORED = Promise.resolve(null);

/**
 * An image picked in a form, held locally until the form saves it, with a
 * preview of either that file or the image the form already has.
 */
export function useImageFile(initialPreview = "") {
  const [imagePreview, setImagePreview] = useState(initialPreview);
  const [picked, setPicked] = useState<PickedImage | null>(null);

  const holdImage = useCallback((file: File, stored: Promise<string | null> = NOT_STORED) => {
    setPicked({ file, stored });
    const reader = new FileReader();
    reader.onload = (loaded) => setImagePreview((loaded.target?.result as string) || "");
    reader.readAsDataURL(file);
  }, []);

  const onImageUpload = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (file) holdImage(await shrinkPhoto(file));
    },
    [holdImage],
  );

  /** Shows a saved image and drops any picked file. */
  const resetImage = useCallback((preview: string) => {
    setImagePreview(preview);
    setPicked(null);
  }, []);

  const onRemoveImage = useCallback(() => resetImage(""), [resetImage]);

  /** Where the picked image is stored, sent now unless it already was; `saved` when none was picked. */
  const storeImage = useCallback(
    async (saved: string | null): Promise<string | null> =>
      picked ? (await picked.stored) ?? uploadEventImageUnsigned(picked.file) : saved,
    [picked],
  );

  return { imagePreview, hasPickedImage: picked != null, holdImage, onImageUpload, onRemoveImage, resetImage, storeImage };
}
