import type { ReactNode } from "react";
import { ItemGroup } from "@/shared/ui/item";
import { Skeleton } from "@/shared/ui/skeleton";

/** What every line of Billing's panels leaves around its words. */
export const BILLING_PADDING = "p-4 sm:px-5";

/** One line of a panel: what it is on the left, what it says beside it (under it on a phone), and what can be done about it on the right. */
export function BillingRow({ label, children, action }: { label?: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className={`flex items-center gap-4 text-sm ${BILLING_PADDING}`}>
      <div className="min-w-0 flex-1 sm:grid sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:items-center sm:gap-x-4">
        <div className="text-muted-foreground">{label}</div>
        <div className="min-w-0 text-foreground">{children}</div>
      </div>
      {action}
    </div>
  );
}

/** A plan's first lines: its name and state, what it costs, and the one date that matters. */
export function BillingHead({ name, price, text, period }: Record<"name" | "price" | "text" | "period", ReactNode>) {
  return (
    <div className={`flex justify-between gap-4 text-sm text-muted-foreground ${BILLING_PADDING}`}>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-h-7 flex-wrap items-center gap-x-2.5 gap-y-1">{name}</div>
        <div className="text-pretty">{text}</div>
      </div>
      {/* The price and what it covers stay together, however tall the name beside them gets. */}
      <div className="flex shrink-0 flex-col gap-1 text-end">
        <div className="text-2xl leading-7 font-semibold tracking-[-0.02em]">{price}</div>
        <div>{period}</div>
      </div>
    </div>
  );
}

/** The shape of an account with one plan and a card, which is what most people who open this tab have. */
export function BillingSkeleton() {
  const action = <Skeleton className="h-9 w-24 rounded-xl" />;
  return (
    <ItemGroup aria-busy="true">
      <BillingHead
        name={<Skeleton className="h-6 w-32" />}
        price={<Skeleton className="ms-auto h-7 w-20" />}
        text={<Skeleton className="h-5 w-52 max-w-full" />}
        period={<Skeleton className="ms-auto h-5 w-14" />}
      />
      <BillingRow label={<Skeleton className="h-5 w-10" />} action={action}>
        <Skeleton className="mt-1 h-5 w-40 max-w-full sm:mt-0" />
        <Skeleton className="mt-1 h-5 w-24" />
      </BillingRow>
      <BillingRow label={<Skeleton className="h-5 w-10" />} action={action}>
        <Skeleton className="mt-1 h-5 w-28 sm:mt-0" />
      </BillingRow>
    </ItemGroup>
  );
}
