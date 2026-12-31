import { CreditCard } from "lucide-react";

const MARKS: Record<string, React.ReactNode> = {
  visa: <text x="16" y="14" textAnchor="middle" fontSize="10" fontStyle="italic" fontWeight="800" fill="#1434cb">VISA</text>,
  mastercard: (
    <>
      <circle cx="12.5" cy="10" r="5.5" fill="#eb001b" />
      <circle cx="19.5" cy="10" r="5.5" fill="#f79e1b" />
      <path d="M16 5.76a5.5 5.5 0 0 1 0 8.48 5.5 5.5 0 0 1 0-8.48Z" fill="#ff5f00" />
    </>
  ),
  amex: <text x="16" y="13.5" textAnchor="middle" fontSize="8.5" fontWeight="800" fill="#016fd0">AMEX</text>,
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
