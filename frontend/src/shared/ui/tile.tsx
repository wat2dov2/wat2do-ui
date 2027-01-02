import type { ComponentType, ReactNode } from "react"

import { cn } from "@/shared/lib/utils"
import { LazyImage } from "@/shared/ui/lazy-image"
import { logoThumbnailUrl, posterThumbnailUrl } from "@/shared/utils/media"
import { dateTimeFormat } from "@/shared/utils/dateTimeFormat"

const TILE_CLASS = "flex size-10 shrink-0 flex-col items-center justify-center rounded-xl border border-border bg-surface text-foreground"

/** A small bordered squircle leading a fact or a list row, holding an icon. */
function IconTile({ icon: Icon }: { icon: ComponentType<{ className?: string }> }) {
  return (
    <div data-slot="icon-tile" aria-hidden="true" className={TILE_CLASS}>
      <Icon className="size-4" />
    </div>
  )
}

/** A calendar leaf's face: a date's month over its day, in the school's time zone. */
function DateLeaf({ dtstartUtc, locale, timeZone }: { dtstartUtc: string; locale: string; timeZone: string }) {
  const start = new Date(dtstartUtc)
  if (Number.isNaN(start.getTime())) return null
  return (
    <span className="flex flex-col items-center gap-0.5 text-foreground">
      <span className="text-[9px] font-semibold whitespace-nowrap uppercase leading-none tracking-wide text-muted-foreground">
        {/* A month standing alone is spelled out in Vietnamese ("Tháng 1"): the leaf has room for its short form. */}
        {dateTimeFormat(locale, { month: "short", timeZone }).format(start).replace("Tháng", "Thg")}
      </span>
      <span className="text-base font-bold leading-none">{dateTimeFormat(locale, { day: "numeric", timeZone }).format(start)}</span>
    </span>
  )
}

/** The same tile as a calendar leaf. */
function DateTile(props: { dtstartUtc: string; locale: string; timeZone: string }) {
  return (
    <div data-slot="date-tile" aria-hidden="true" className={TILE_CLASS}>
      <DateLeaf {...props} />
    </div>
  )
}

/**
 * An image tile's sizes, with the CSS px of the image it holds. `lg` leads three lines of text, where a poster should be
 * seen; the portrait ones have a poster's own shape, so a club's square logo shows whole in them.
 */
const IMAGE_SIZES = {
  default: { className: "", width: 40, height: 40, logoFit: "cover" },
  lg: { className: "size-14 rounded-md", width: 56, height: 56, logoFit: "cover" },
  poster: { className: "h-18 w-14.5 rounded-md", width: 58, height: 72, logoFit: "contain" },
  "poster-lg": { className: "h-33 w-26 rounded-lg", width: 104, height: 132, logoFit: "contain" },
} as const

const THUMBNAIL_URL = { poster: posterThumbnailUrl, logo: logoThumbnailUrl } as const

/**
 * The same tile holding an image, cropped to fill it: an event's poster or a
 * club's logo, shown from its stored thumbnail (the original if that is
 * missing). Without an image, or when it fails to load, it shows `fallback`.
 */
function ImageTile({ src, kind, fallback, size = "default" }: {
  src: string | null
  kind: keyof typeof THUMBNAIL_URL
  fallback: ReactNode
  size?: keyof typeof IMAGE_SIZES
}) {
  const tileClass = cn(TILE_CLASS, IMAGE_SIZES[size].className)
  if (!src) {
    return (
      <div data-slot="image-tile" data-image-state="missing" aria-hidden="true" className={tileClass}>
        {fallback}
      </div>
    )
  }
  return (
    <div data-slot="image-tile" aria-hidden="true" className={cn(tileClass, "overflow-hidden")}>
      <LazyImage
        src={THUMBNAIL_URL[kind](src)}
        fallbackSrc={src}
        alt=""
        width={IMAGE_SIZES[size].width}
        height={IMAGE_SIZES[size].height}
        fit={kind === "logo" ? IMAGE_SIZES[size].logoFit : "cover"}
        className="size-full"
        fallback={fallback}
      />
    </div>
  )
}

export { DateLeaf, DateTile, IconTile, ImageTile }
