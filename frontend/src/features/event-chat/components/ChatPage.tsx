import type { ReactNode } from "react";

import { Stack } from "@/shared/layout";

/** A page of its own over what is said, such as the chat's settings. The panel's title leads back from it. */
export function ChatPage({ children }: { children: ReactNode }) {
  return (
    <div className="absolute inset-0 z-10 overflow-y-auto overscroll-contain bg-surface-elevated p-4 pb-[max(--spacing(6),env(safe-area-inset-bottom))] motion-safe:animate-in motion-safe:fade-in-0">
      <Stack gap={6}>{children}</Stack>
    </div>
  );
}
