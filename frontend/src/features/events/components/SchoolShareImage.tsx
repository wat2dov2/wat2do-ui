/**
 * The link preview of a school's event feed.
 *
 * Like the carousel slide templates, this is written with inline style objects
 * instead of design-system primitives: `ImageResponse` rasterizes it with
 * satori, which supports flexbox and inline styles only, with no CSS variables.
 */

import { ShareWordmark } from "@/features/events/components/ShareArtwork";
import type { SchoolShareCard } from "@/features/events/lib/schoolShareCard";
import { controlBox } from "@/shared/config/controlBox";

const { width: WIDTH, height: HEIGHT } = controlBox.socialPreviews;
const MARGIN = 72;

const WORDMARK_WIDTH = 384;
const TEXT_WIDTH = WIDTH - MARGIN * 3 - WORDMARK_WIDTH;

export function SchoolShareImage({
  card,
  logoSrc,
}: {
  card: SchoolShareCard;
  logoSrc: string;
}) {
  return (
    <div
      style={{
        display: "flex",
        position: "relative",
        width: WIDTH,
        height: HEIGHT,
        overflow: "hidden",
        backgroundColor: card.colors.primary,
        color: card.colors.secondary,
        fontFamily: "Satoshi",
      }}
    >
      <div style={{ display: "flex", position: "absolute", top: 0, right: MARGIN, height: HEIGHT, alignItems: "center" }}>
        <ShareWordmark src={logoSrc} width={WORDMARK_WIDTH} />
      </div>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          width: TEXT_WIDTH,
          marginLeft: MARGIN,
          paddingTop: MARGIN,
          paddingBottom: MARGIN,
        }}
      >
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            flexGrow: 1,
            justifyContent: "center",
          }}
        >
          <div
            style={{
              display: "block",
              lineClamp: 3,
              fontSize: 72,
              fontWeight: 700,
              lineHeight: 1.05,
            }}
          >
            {card.schoolName}
          </div>
          <div style={{ display: "flex", marginTop: 28, fontSize: 40, fontWeight: 500 }}>
            {card.eventsLine}
          </div>
          {card.asOfLine ? (
            <div style={{ display: "flex", marginTop: 10, fontSize: 30, fontWeight: 500 }}>
              {card.asOfLine}
            </div>
          ) : null}
        </div>
        <div style={{ display: "flex", fontSize: 30, fontWeight: 700 }}>
          {card.siteLine}
        </div>
      </div>
    </div>
  );
}
