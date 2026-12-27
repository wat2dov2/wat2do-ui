/** A dialog's or drawer's title: `lg` names a surface made of pictures rather than text. */
export const overlayTitleClasses = {
  default: "text-lg leading-none font-semibold",
  lg: "text-[1.4375rem] leading-tight font-bold tracking-[-0.02em]",
} as const;

export type OverlayTitleSize = keyof typeof overlayTitleClasses;
