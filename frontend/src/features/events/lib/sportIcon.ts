/** The sports with an icon of their own, by the word a game's title names them with; a pool sport gets the swimmer. */
const SPORT_ICONS = [
  [/basketball/i, "basketball"],
  [/hockey/i, "hockey"],
  [/volleyball/i, "volleyball"],
  [/soccer/i, "soccer"],
  [/football/i, "football"],
  [/swim|natation|water polo|diving/i, "swimming"],
] as const satisfies ReadonlyArray<readonly [title: RegExp, icon: string]>;

/** The icon of a varsity game's sport, read from its title; a trophy for every other sport. */
export function sportIcon(title: string): string {
  const icon = SPORT_ICONS.find(([named]) => named.test(title))?.[1] ?? "other";
  return `/icons/sports/${icon}.svg`;
}
