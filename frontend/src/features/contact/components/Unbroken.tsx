import { Fragment } from "react";

const CRISIS_LINE = "9-8-8";

/** `text` in which the crisis line's number never runs over the end of a line. */
export function Unbroken({ text }: { text: string }) {
  return text.split(CRISIS_LINE).map((part, index) => (
    <Fragment key={index}>
      {index > 0 ? <span className="whitespace-nowrap">{CRISIS_LINE}</span> : null}
      {part}
    </Fragment>
  ));
}
