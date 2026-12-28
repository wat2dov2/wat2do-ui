"use client";

import { useState } from "react";
import { School } from "lucide-react";
import { getSchoolIconSrc } from "@/shared/constants/schoolIcons";
import { cn } from "@/shared/lib/utils";

interface SchoolIconProps {
  /** The school's slug. */
  school: string;
  /** `md` (40px) leads a card; `sm` (20px) sits in a line of text. */
  size?: "sm" | "md";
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

  return (
    <span
      data-slot="school-icon"
      aria-hidden
      className={cn(
        "inline-flex shrink-0 items-center justify-center overflow-hidden",
        size === "md" ? "size-10 rounded-md" : "size-5 rounded-[2px]",
        showImage ? cn("dark:bg-white", size === "md" ? "p-1" : "p-0.5") : "bg-muted text-muted-foreground",
        className,
      )}
    >
      {showImage ? (
        // A fixed-size static file, so a plain img: next/image adds nothing here.
        <img
          src={src}
          alt=""
          width={size === "md" ? 40 : 20}
          height={size === "md" ? 40 : 20}
          // A page of cards runs past the screen; a line's mark shows with its text.
          loading={size === "md" ? "lazy" : undefined}
          decoding="async"
          draggable={false}
          className="size-full rounded-[2px] object-contain"
          onError={() => setFailedSrc(src)}
        />
      ) : (
        <School className={size === "md" ? "size-5" : "size-3.5"} strokeWidth={2} />
      )}
    </span>
  );
}
