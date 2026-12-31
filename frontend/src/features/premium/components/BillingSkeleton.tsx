import type { ReactNode } from "react";
import { SettingsCard } from "@/shared/ui/settings-card";
import { Skeleton } from "@/shared/ui/skeleton";

/** Facts on the left, what can be done about them on the right; on a phone the button goes below. */
export function BillingRow({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
      <div className="min-w-0 flex-1 basis-64">{children}</div>
      {action}
    </div>
  );
}

/** The shape of an account with one plan and a card, which is what most people who open this tab have. */
export function BillingSkeleton() {
  return (
    <SettingsCard busy>
      <BillingRow action={<Skeleton className="h-9 w-28 rounded-lg" />}>
        <Skeleton className="h-7 w-40" />
        <Skeleton className="mt-2 h-5 w-24" />
        <Skeleton className="mt-2 h-4 w-64 max-w-full" />
      </BillingRow>
      <BillingRow action={<Skeleton className="h-9 w-28 rounded-lg" />}>
        <Skeleton className="h-6 w-52" />
        <Skeleton className="mt-2 h-4 w-28" />
      </BillingRow>
    </SettingsCard>
  );
}
