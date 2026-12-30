import { cn } from "@/shared/lib/utils";

/** Words that get bolder while their button is on: a hidden bold copy always holds their room, so the button never changes its width. */
export function SteadyLabel({ children, className }: { children: string; className?: string }) {
  return (
    <span
      data-label={children}
      className={cn("grid justify-items-center after:invisible after:h-0 after:overflow-hidden after:font-medium after:content-[attr(data-label)]", className)}
    >
      {children}
    </span>
  );
}
