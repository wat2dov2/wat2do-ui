/**
 * An event's shared pictures: its link preview and its story.
 *
 * Like the school's own preview and the carousel slides, these are written with
 * inline style objects instead of design-system primitives: satori rasterizes
 * them, and supports flexbox and inline styles only, with no CSS variables.
 */

import type { CSSProperties } from "react";
import { ShareDoodles, ShareWordmark } from "@/features/events/components/ShareArtwork";
import { controlBox } from "@/shared/config/controlBox";
import type { SchoolColors } from "@/shared/lib/schoolBranding";
import type { ImageTextBlock } from "@/shared/services/imageText.server";

const { width: LINK_WIDTH, height: LINK_HEIGHT, eventStory: STORY } = controlBox.socialPreviews;

/** Where things stand on each picture, which its text and poster are made to fit (`eventShareImage.server.tsx`). */
export const LINK_LAYOUT = {
  margin: 48,
  /** What a 4:5 poster takes at the card's full height, and the space kept for the date without one. */
  posterWidth: LINK_HEIGHT * 0.8,
  wordmarkWidth: 116,
  logo: { size: 60, gap: 16 },
} as const;
export const STORY_LAYOUT = {
  margin: 72,
  /** The poster's part ends here and the school's begins. */
  panelTop: 980,
  textTop: 1024,
  /** The space the poster is fitted in, below what Instagram covers. */
  poster: { space: { top: STORY.clearTop, width: STORY.width - 144, height: 690 }, radius: 24 },
  wordmarkWidth: 168,
  logo: { size: 72, gap: 20 },
} as const;

/** The pictures and set text of one event, prepared by `eventShareImage.server.tsx`. */
export interface EventShareArtwork {
  colors: SchoolColors;
  /** The ink of every line but the headline, which also rings the host's logo. */
  ink: string;
  /** How wide the poster's part is, which is left empty here and laid in once the rest is drawn; null for an event without one. */
  posterWidth: number | null;
  wordmarkSrc: string;
  doodles: { onPrimary: string[]; onSecondary: string[] };
  hostLogoSrc: string | null;
  headline: ImageTextBlock | null;
  detail: ImageTextBlock | null;
  title: ImageTextBlock | null;
  place: ImageTextBlock | null;
  hostName: ImageTextBlock | null;
  site: ImageTextBlock | null;
}

/** Set text, line by line. */
function ArtworkText({ block, style }: { block: ImageTextBlock | null; style?: CSSProperties }) {
  if (!block) return null;
  const height = block.lineHeight + block.bleed * 2;
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: block.rightToLeft ? "flex-end" : "flex-start", ...style }}>
      {block.lines.map((line, index) => (
        <div key={index} style={{ display: "flex", position: "relative", width: line.width, height: block.lineHeight }}>
          <img src={line.src} alt="" width={line.width} height={height} style={{ position: "absolute", left: 0, top: -block.bleed, width: line.width, height }} />
        </div>
      ))}
    </div>
  );
}

function HostLogo({ src, size, ring, style }: { src: string | null; size: number; ring: string; style?: CSSProperties }) {
  if (!src) return null;
  return <img src={src} alt="" width={size} height={size} style={{ width: size, height: size, borderRadius: size / 2, border: `${Math.max(2, Math.round(size / 40))}px solid ${ring}`, ...style }} />;
}

/**
 * What stands where a poster would: the date itself, in the school's colours
 * turned around, under the host's logo when it has one.
 */
function DateArtwork({ art, logoSize, width, height, style }: { art: EventShareArtwork; logoSize: number; width: number; height: number; style?: CSSProperties }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", position: "relative", flexShrink: 0, overflow: "hidden", alignItems: "center", justifyContent: "center", width, height, backgroundColor: art.colors.secondary, ...style }}>
      <ShareDoodles icons={art.doodles.onSecondary} opacity={0.14} width={width} height={height} />
      <HostLogo src={art.hostLogoSrc} size={logoSize} ring={art.colors.primary} style={{ marginBottom: Math.round(logoSize / 8) }} />
      <ArtworkText block={art.headline} style={{ alignItems: "center" }} />
    </div>
  );
}

/** Who runs the event, and where its page is. */
function HostRow({ art, logo }: { art: EventShareArtwork; logo: { size: number; gap: number } }) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
      <div style={{ display: "flex", alignItems: "center" }}>
        {/* Without a poster the logo is already the picture. */}
        <HostLogo src={art.posterWidth ? art.hostLogoSrc : null} size={logo.size} ring={art.ink} style={{ marginRight: logo.gap }} />
        <ArtworkText block={art.hostName} />
      </div>
      <ArtworkText block={art.site} />
    </div>
  );
}

/** The event's link preview: its poster at the left, whole, and what it is at the right in its school's colours. */
export function EventLinkImage({ art }: { art: EventShareArtwork }) {
  const { margin, posterWidth, wordmarkWidth, logo } = LINK_LAYOUT;
  return (
    <div style={{ display: "flex", width: LINK_WIDTH, height: LINK_HEIGHT, overflow: "hidden", backgroundColor: art.colors.primary }}>
      {art.posterWidth
        ? <div style={{ display: "flex", flexShrink: 0, width: art.posterWidth }} />
        : <DateArtwork art={art} logoSize={250} width={posterWidth} height={LINK_HEIGHT} />}
      <div style={{ display: "flex", flexDirection: "column", flex: 1, height: LINK_HEIGHT, padding: margin, justifyContent: "space-between" }}>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
            {/* Large capitals are lifted to where the mark beside them tops out. */}
            {art.posterWidth ? <ArtworkText block={art.headline} style={{ marginTop: -16 }} /> : <ArtworkText block={art.detail} />}
            <ShareWordmark src={art.wordmarkSrc} width={wordmarkWidth} />
          </div>
          {art.posterWidth ? <ArtworkText block={art.detail} style={{ marginTop: 20 }} /> : null}
        </div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <ArtworkText block={art.title} />
          <ArtworkText block={art.place} style={{ marginTop: 14 }} />
        </div>
        <HostRow art={art} logo={logo} />
      </div>
    </div>
  );
}

/** The event as a story. Instagram covers its top and bottom with its own controls, so no text goes there. */
export function EventStoryImage({ art }: { art: EventShareArtwork }) {
  const { margin, panelTop, textTop, wordmarkWidth, logo } = STORY_LAYOUT;
  return (
    <div style={{ display: "flex", flexDirection: "column", position: "relative", width: STORY.width, height: STORY.height, overflow: "hidden", backgroundColor: art.colors.primary }}>
      {art.posterWidth
        ? <div style={{ display: "flex", flexShrink: 0, height: panelTop }} />
        : <DateArtwork art={art} logoSize={330} width={STORY.width} height={panelTop} style={{ paddingTop: STORY.clearTop - 60 }} />}
      <div style={{ display: "flex", position: "relative", flex: 1, width: STORY.width }}>
        <ShareDoodles icons={art.doodles.onPrimary} opacity={0.08} width={STORY.width} height={STORY.height - panelTop} />
      </div>
      <div style={{ display: "flex", flexDirection: "column", position: "absolute", left: margin, top: textTop, width: STORY.width - margin * 2, height: STORY.height - STORY.clearBottom - textTop, justifyContent: "space-between" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
          <div style={{ display: "flex", flexDirection: "column" }}>
            {art.posterWidth ? <ArtworkText block={art.headline} style={{ marginTop: -14, marginBottom: 14 }} /> : null}
            <ArtworkText block={art.detail} />
          </div>
          <ShareWordmark src={art.wordmarkSrc} width={wordmarkWidth} />
        </div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <ArtworkText block={art.title} />
          <ArtworkText block={art.place} style={{ marginTop: 12 }} />
        </div>
        <HostRow art={art} logo={logo} />
      </div>
    </div>
  );
}
