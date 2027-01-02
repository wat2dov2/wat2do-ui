"use client";

import { useState } from "react";
import { School } from "lucide-react";
import { getSchoolIconSrc } from "@/shared/constants/schoolIcons";
import { cn } from "@/shared/lib/utils";

/** Each size's box, the room around the mark in it, the mark's pixels, and the glyph that stands in for a missing mark. */
const SIZES = {
  sm: { box: "size-5 rounded-[2px]", inset: "p-0.5 dark:bg-white", pixels: 20, glyph: "size-3.5", loading: undefined },
  // A page of cards runs past the screen; a line's mark shows with its text.
  md: { box: "size-10 rounded-md", inset: "p-1 dark:bg-white", pixels: 40, glyph: "size-5", loading: "lazy" },
  tile: { box: "aspect-square w-full rounded-lg", inset: "bg-muted p-[16%] dark:bg-white", pixels: 40, glyph: "size-5", loading: "lazy" },
} as const;

interface SchoolIconProps {
  /** The school's slug. */
  school: string;
  /** `md` (40px) leads a card; `sm` (20px) sits in a line of text; `tile` fills its column in a wall of marks. */
  size?: keyof typeof SIZES;
  className?: string;
}

/**
 * A school's official mark as a small square beside its name, sized to the
 * text's line (20px) unless it leads a card. Marks are drawn for light pages, so in dark mode they sit
 * on a white tile. The mark is inset 2px so a square mark does not
 * touch the tile's edge. A school without a mark, or one whose file fails to load,
 * keeps the same square with a neutral school glyph, so names stay aligned.
 */
export function SchoolIcon({ school, size = "sm", className }: SchoolIconProps) {
  const src = getSchoolIconSrc(school);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = src !== null && failedSrc !== src;
  const { box, inset, pixels, glyph, loading } = SIZES[size];

  return (
    <span
      data-slot="school-icon"
      aria-hidden
      className={cn(
        "inline-flex shrink-0 items-center justify-center overflow-hidden",
        box,
        showImage ? inset : "bg-muted text-muted-foreground",
        className,
      )}
    >
      {showImage ? (
        // A fixed-size static file, so a plain img: next/image adds nothing here.
        <img
          src={src}
          alt=""
          width={pixels}
          height={pixels}
          loading={loading}
          decoding="async"
          draggable={false}
          className="size-full rounded-[2px] object-contain"
          onError={() => setFailedSrc(src)}
        />
      ) : (
        <School className={glyph} strokeWidth={2} />
      )}
    </span>
  );
}
