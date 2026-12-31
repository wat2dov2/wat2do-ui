import type { ReactNode } from "react";
import { CreditCard } from "lucide-react";

/** A mark that is the brand's own name, in its own colour. */
const wordmark = (name: string, fill: string, fontStyle?: "italic") => (
  <text x="16" y="13.5" textAnchor="middle" fontSize="9" fontWeight="800" {...{ fill, fontStyle }}>{name}</text>
);

const MARKS: Record<string, ReactNode> = {
  visa: wordmark("VISA", "#1434cb", "italic"),
  mastercard: (
    <>
      <circle cx="12.5" cy="10" r="5.5" fill="#eb001b" />
      <circle cx="19.5" cy="10" r="5.5" fill="#f79e1b" />
      <path d="M16 5.76a5.5 5.5 0 0 1 0 8.48 5.5 5.5 0 0 1 0-8.48Z" fill="#ff5f00" />
    </>
  ),
  amex: wordmark("AMEX", "#016fd0"),
};

/** The mark printed on a card, by Stripe's name for its brand; a plain card for one we have no mark of. */
export function CardMark({ brand }: { brand: string }) {
  const mark = MARKS[brand];
  if (!mark) return <CreditCard aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />;
  return (
    <svg aria-hidden="true" viewBox="0 0 32 20" className="h-5 w-8 shrink-0 rounded-[4px] border border-border bg-white">
      {mark}
    </svg>
  );
}
