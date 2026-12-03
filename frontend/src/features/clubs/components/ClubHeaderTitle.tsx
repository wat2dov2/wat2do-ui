import type { ReactNode } from "react";

interface ClubHeaderTitleProps {
  /** The club's logo, or its placeholder while the club loads. */
  logo: ReactNode;
  /** The club's name and verified check, or a placeholder line. */
  children: ReactNode;
  "aria-hidden"?: boolean | "true";
}

/**
 * The club page's title: its logo beside its name. On a phone most club names
 * take two lines, so the row always holds two, and the page keeps its place
 * when the loaded name replaces the skeleton's one-line placeholder.
 */
export function ClubHeaderTitle({ logo, children, ...props }: ClubHeaderTitleProps) {
  return (
    <span data-slot="club-header-title" className="flex items-center gap-3 max-sm:min-h-[2lh]" {...props}>
      {logo}
      {children}
    </span>
  );
}
