import { Briefcase } from "lucide-react";
import type { Position } from "@/shared/types";
import { ImageTile } from "@/shared/ui/tile";
import { tileImage } from "@/shared/utils/media";

/** A position's picture leading a list row: its poster, or its club's picture when it has none. */
export function PositionTile({ position }: { position: Position }) {
  const image = tileImage(position.source_image_url, position.club_logo_url);
  return <ImageTile src={image?.src ?? null} kind={image?.kind ?? "poster"} fallback={<Briefcase aria-hidden="true" className="size-4" />} />;
}
