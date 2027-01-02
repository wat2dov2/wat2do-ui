import type { ComponentProps } from "react";
import type { Club } from "@/shared/types";
import { ImageTile } from "@/shared/ui/tile";
import { nameInitial } from "@/shared/utils/string";

/** A club's picture leading a list row, or its name's initial when it has none. */
export function ClubTile({ club, size }: { club: Pick<Club, "club_name" | "logo_url"> } & Pick<ComponentProps<typeof ImageTile>, "size">) {
  return (
    <ImageTile
      size={size}
      src={club.logo_url ?? null}
      kind="logo"
      fallback={<span className="text-sm font-medium text-muted-foreground">{nameInitial(club.club_name)}</span>}
    />
  );
}
