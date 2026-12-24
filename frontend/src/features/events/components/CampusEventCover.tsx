import { sportIcon } from "@/features/events/lib/sportIcon";
import { clubCategoryInk, getClubCategoryConfig } from "@/shared/data/clubCategoryStyles";

interface CampusEventCoverProps {
  title: string;
  category: string | null | undefined;
  /** A varsity game: its sport's icon instead of its category's. */
  sportsGame: boolean;
}

/**
 * The poster of a campus event whose page has no picture: its title on its
 * category's colour, with the category's icon, or its sport's for a varsity game
 * (Tony, 2026-12-23). The host's badge sits in the corner below it, as on every
 * poster. The colour is a fixed light one, so its ink is too, in both themes.
 */
export function CampusEventCover({ title, category, sportsGame }: CampusEventCoverProps) {
  const { color, icon: categoryIcon } = getClubCategoryConfig(category);
  const icon = sportsGame ? sportIcon(title) : categoryIcon;
  return (
    <div
      data-slot="campus-event-cover"
      className="relative flex size-full flex-col justify-center gap-3 overflow-hidden px-6 pt-10 pb-14 text-left"
      style={{ backgroundColor: color, color: clubCategoryInk }}
    >
      <img src={icon} alt="" aria-hidden="true" className="absolute -right-8 -bottom-10 size-52 -rotate-12 opacity-15" />
      <img src={icon} alt="" aria-hidden="true" className="relative size-10" />
      <span className="relative line-clamp-3 text-2xl leading-tight font-bold text-balance">{title}</span>
    </div>
  );
}
