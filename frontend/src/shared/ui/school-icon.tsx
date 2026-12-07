"use client";

import { useState } from "react";
import { School } from "lucide-react";
import { getSchoolIconSrc } from "@/shared/constants/schoolIcons";
import { cn } from "@/shared/lib/utils";

interface SchoolIconProps {
  /** The school's slug. */
  school: string;
  className?: string;
}

/**
 * A school's official mark as a small square beside its name, sized to the
 * text's line (20px). Marks are drawn for light pages, so in dark mode they sit
 * on a white tile. The mark is inset 2px so a square mark does not
 * touch the tile's edge. A school without a mark, or one whose file fails to load,
 * keeps the same square with a neutral school glyph, so names stay aligned.
 */
export function SchoolIcon({ school, className }: SchoolIconProps) {
  const src = getSchoolIconSrc(school);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = src !== null && failedSrc !== src;

  return (
    <span
      data-slot="school-icon"
      aria-hidden
      className={cn(
        "inline-flex size-5 shrink-0 items-center justify-center overflow-hidden rounded-[2px]",
        showImage ? "p-0.5 dark:bg-white" : "bg-muted text-muted-foreground",
        className,
      )}
    >
      {showImage ? (
        // A fixed-size static file, so a plain img: next/image adds nothing here.
        <img
          src={src}
          alt=""
          width={20}
          height={20}
          decoding="async"
          draggable={false}
          className="size-full rounded-[2px] object-contain"
          onError={() => setFailedSrc(src)}
        />
      ) : (
        <School className="size-3.5" strokeWidth={2} />
      )}
    </span>
  );
}
