import { useEffect, useRef, useState } from "react";
import { toast } from "@/shared/hooks/use-toast";

const COPIED_FOR_MS = 2000;

interface CopyMessages {
  /** Toast after the text is on the clipboard, where the button does not say so itself. */
  copied?: string;
  /** Toast when the browser refuses the clipboard. */
  failed: string;
}

/**
 * Copies text to the clipboard; `copied` stays true for a moment after, so a
 * button can say so.
 */
export function useCopyText() {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy(text: string, messages: CopyMessages) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), COPIED_FOR_MS);
      if (messages.copied) toast({ description: messages.copied, variant: "success" });
    } catch (err) {
      console.error("Failed to copy to the clipboard:", err);
      toast({ description: messages.failed, variant: "destructive" });
    }
  }

  return { copied, copy };
}
