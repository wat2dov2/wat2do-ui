import type { ReactNode } from "react";
import { Card, CardContent } from "@/shared/ui/card";

interface SettingsCardProps {
  children: ReactNode;
  /** Marks the card busy while its saved values load. */
  busy?: boolean;
}

/**
 * The card every settings sub-tab puts its fields in.
 * Fields are told apart by space alone, never by divider lines (Tony, 2026-12-03).
 */
export function SettingsCard({ children, busy }: SettingsCardProps) {
  return (
    <Card>
      <CardContent className="flex flex-col gap-6" aria-busy={busy}>
        {children}
      </CardContent>
    </Card>
  );
}
