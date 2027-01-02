import { controlBox } from "@/shared/config/controlBox";

const { eventImageWidthPixels: WIDTH, eventImageQuality: QUALITY } = controlBox.uploads;

/**
 * A poster at the size the server stores it in, so that a phone's photo of some
 * megabytes does not have to be sent first. Anything else stays as it is: a
 * moving picture, one that is small already, and one this browser cannot draw.
 */
export async function shrinkPhoto(file: File): Promise<File> {
  if (file.type !== "image/jpeg" && file.type !== "image/png") return file;
  const url = URL.createObjectURL(file);
  try {
    const photo = new Image();
    photo.src = url;
    await photo.decode();
    const width = Math.min(photo.naturalWidth, WIDTH);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = Math.round((photo.naturalHeight * width) / photo.naturalWidth);
    const context = canvas.getContext("2d");
    if (!context) return file;
    // A JPEG has no transparency: what shows through is paper, not black.
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingQuality = "high";
    context.drawImage(photo, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", QUALITY / 100));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.[^.]*$/, "") + ".jpg", { type: blob.type });
  } catch (error) {
    console.error("A photo could not be made smaller:", error);
    return file;
  } finally {
    URL.revokeObjectURL(url);
  }
}
