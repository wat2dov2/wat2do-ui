import { cn } from "@/shared/lib/utils";

interface DatedLineProps {
  /** The day, in the page's language. */
  date?: string | null;
  /** What a club wrote, such as a place or its own name. */
  text?: string | null;
  className?: string;
}

/**
 * A day and what a club wrote beside it on one line, such as "Saturday, Jan 9 · SLC Great Hall".
 * The club's words have a box of their own, so a line too long cuts them off at their own end
 * even on a page that reads the other way.
 */
export function DatedLine({ date, text, className }: DatedLineProps) {
  return (
    <span className={cn("flex max-w-full whitespace-pre", className)}>
      {date ? <span className="shrink-0">{date}</span> : null}
      {date && text ? " · " : null}
      {text ? <span dir="auto" className="min-w-0 truncate">{text}</span> : null}
    </span>
  );
}
