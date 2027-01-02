import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import { controlBox } from "@/shared/config/controlBox";
import { toast } from "@/shared/hooks/use-toast";
import type { PosterListener } from "@/shared/services/uploadService";
import type { PosterDetail } from "@/shared/utils/posterDetails";
import { shrinkPhoto } from "@/shared/utils/shrinkPhoto";

// The picker, the paste handler, and the server all read the same control-box
// contract, so a file the browser lets through is one the server will accept.
const IMAGE_ALLOWED_MIME_TYPES = controlBox.uploads.eventImageAllowedMimeTypes;
const IMAGE_MAX_SIZE_BYTES = controlBox.uploads.eventImageMaxSizeBytes;
const IMAGE_ACCEPT = IMAGE_ALLOWED_MIME_TYPES.join(",");

const isAllowedImageType = (type: string): boolean =>
  (IMAGE_ALLOWED_MIME_TYPES as readonly string[]).includes(type);

interface ImageParseCopy {
  /** Said for a file that cannot be taken. */
  failedTitle: string;
  /** Said above the form when nothing could be read. */
  failedDescription: string;
}

/** Where the reading of a poster stands. */
export type ImageParseState =
  /** `sent` is how much of it has been, from 0 to 1. */
  | { step: "sending"; sent: number }
  | { step: "reading" }
  /** What the form could not take from it, or not for sure. */
  | { step: "read"; toCheck: PosterDetail[] }
  | { step: "failed"; message: string };

interface UseImageParseOptions<Poster> {
  /** Inactive forms retain drafts without handling clipboard input. */
  active: boolean;
  copy: ImageParseCopy;
  /** Has the image read, and returns where it is stored; throws when nothing could be read. */
  parse: (file: File, listener: PosterListener<Poster>) => Promise<string | null>;
  /** Opens the form with the image in it. `stored` is where it is once it is stored, or null. */
  onPicked: (file: File, stored: Promise<string | null>) => void;
  /** Fills the form with what was read so far, and says what to look at once that is everything. */
  onRead: (poster: Poster, complete: boolean) => PosterDetail[];
}

/**
 * Reads details out of an uploaded or pasted image (a flyer or a poster) into
 * a form that is open meanwhile, so nobody waits for it.
 */
export function useImageParse<Poster>({ active, copy, parse, onPicked, onRead }: UseImageParseOptions<Poster>) {
  const { t } = useTranslation();
  const [state, setState] = useState<ImageParseState | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isParsing = state?.step === "sending" || state?.step === "reading";

  const parseFile = useCallback(
    async (picked: File) => {
      const reject = (description: string) => {
        if (fileInputRef.current) fileInputRef.current.value = "";
        toast({ title: copy.failedTitle, description, variant: "destructive" });
      };
      if (!isAllowedImageType(picked.type)) return reject(t("forms.imageTypeError"));
      const file = await shrinkPhoto(picked);
      if (file.size > IMAGE_MAX_SIZE_BYTES) return reject(t("qrCode.imageSizeError"));

      setState({ step: "sending", sent: 0 });
      const parsing = parse(file, {
        onSent: (sent) => setState(sent < 1 ? { step: "sending", sent } : { step: "reading" }),
        onRead: (poster, complete) => {
          const toCheck = onRead(poster, complete);
          if (complete) setState({ step: "read", toCheck });
        },
      });
      onPicked(file, parsing.catch(() => null));
      try {
        await parsing;
      } catch (error) {
        console.error("AI image parse error:", error);
        setState({ step: "failed", message: copy.failedDescription });
      }
    },
    [copy, parse, onPicked, onRead, t],
  );

  const onImageUpload = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) return;
      await parseFile(file);
    },
    [parseFile],
  );

  useEffect(() => {
    if (!active || isParsing) return;

    const handlePaste = async (event: ClipboardEvent) => {
      const items = event.clipboardData?.items;
      if (!items) return;

      for (const item of Array.from(items)) {
        if (!isAllowedImageType(item.type)) continue;
        const file = item.getAsFile();
        if (!file) continue;
        event.preventDefault();
        await parseFile(file);
        break;
      }
    };

    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [active, isParsing, parseFile]);

  return { state, fileInputRef, accept: IMAGE_ACCEPT, onImageUpload };
}

export type ImageParse = ReturnType<typeof useImageParse>;
