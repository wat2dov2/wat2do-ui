/**
 * The carousel slide markup.
 *
 * These are the only components in the app written with inline style objects
 * instead of design-system primitives: they are rasterized by satori in
 * `/api/render-instagram-slide`, which supports flexbox and inline styles only.
 * That constraint - no hooks, no measurement, no CSS variables - is why the
 * slide templates own their print layout instead of rendering app components.
 */

import {
  SLIDE_HEIGHT,
  SLIDE_CARD_INSET,
  SLIDE_EVENT_HEADER_HEIGHT,
  SLIDE_EVENT_FOOTER_HEIGHT,
  SLIDE_WIDTH,
  SLIDE_POSTER_REGIONS,
  SLIDE_STICKER_SIZE,
  SLIDE_HEADER_GAP,
  SLIDE_AUTHOR_TEXT,
  SLIDE_VERIFIED_CHECK,
  OUTRO_GRID_COLUMNS,
  OUTRO_GRID_ROWS,
  OUTRO_CARD_MAX_SCALE,
  type CoverSlideModel,
  type EventSlideModel,
  type OutroSlideModel,
} from "@/features/admin/lib/instagramSlides";

// Light-theme functional tokens, resolved from styles/functional-tokens.css.
// Satori cannot resolve CSS variables, so artwork uses their concrete values.
const LIGHT = {
  surface: "#ffffff",
  secondary: "#e9e9e9",
  foreground: "#171717",
  mutedForeground: "#5c5c5c",
} as const;

/** The website's verified check colours, from `--badge-verified` in styles/decorative-tokens.css. */
const VERIFIED = { fill: "#1d9bf0", check: "#ffffff" } as const;

/** Both slides fill the frame and set their own colours on top of it. */
const slideFrame: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  width: SLIDE_WIDTH,
  height: SLIDE_HEIGHT,
  fontFamily: "Satoshi",
  position: "relative",
};

/** The browser preview and Satori both support this exact ellipsis contract. */
function clampText(lines: number): React.CSSProperties {
  return {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: lines,
    overflow: "hidden",
    textOverflow: "ellipsis",
    wordBreak: "break-word",
    margin: 0,
    flexShrink: 0,
  };
}

export interface SlidePosterProps {
  src: string;
  width: number;
  height: number;
  fallback?: React.ReactNode;
}

type PosterRenderer = (props: SlidePosterProps) => React.ReactNode;

/** Publishing consumes prepared PNGs; the browser preview supplies native lazy images. */
const renderSlidePoster: PosterRenderer = ({ src, width, height }) => (
  <img src={src} width={width} height={height} style={{ width, height, objectFit: "cover" }} alt="" />
);

/** The two-letter monogram that stands in for a missing logo or poster. */
function slideInitials(name: string): string {
  return name.replace(/^@/, "").slice(0, 2).toUpperCase();
}

/** Avatars share one crop and initials fallback in headers and comments. */
function SlideAvatar({ src, author, size, renderPoster }: { src: string; author: string; size: number; renderPoster: PosterRenderer }) {
  const initials = slideInitials(author);
  return <div style={{ display: "flex", alignItems: "center", justifyContent: "center", width: size, height: size, borderRadius: size / 2, overflow: "hidden", flexShrink: 0, backgroundColor: LIGHT.secondary, fontSize: size / 3, fontWeight: 700 }}>
    {src ? renderPoster({ src, width: size, height: size, fallback: initials }) : initials}
  </div>;
}

/**
 * The website's verified check (`ClubVerifiedCheck`: lucide `BadgeCheck`, blue
 * badge, white tick) after a claimed club's name. Satori cannot draw the lucide
 * component, so its two paths are repeated here.
 */
function SlideVerifiedCheck({ label }: { label: string }) {
  return (
    <svg width={SLIDE_VERIFIED_CHECK.size} height={SLIDE_VERIFIED_CHECK.size} viewBox="0 0 24 24" role="img" aria-label={label} style={{ flexShrink: 0 }}>
      <path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z" fill={VERIFIED.fill} stroke={VERIFIED.fill} strokeWidth="2" strokeLinejoin="round" />
      <path d="m9 12 2 2 4-4" fill="none" stroke={VERIFIED.check} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** One reusable, deliberately playful sticker silhouette, chosen by the label’s meaning. */
function SlideSticker({ sticker }: { sticker: EventSlideModel["stickers"][number] }) {
  const colors = ["#FFE45E", "#C5EDFF", "#FFB8D2", "#CFF5B2", "#DDD0FF", "#FFD4A8", "#B8EEE4", "#FFC8B8", "#E8EDAD", "#CDD9FF"];
  const shape = sticker.shape;
  const fill = colors[sticker.styleSeed % colors.length];
  const star = Array.from({ length: 24 }, (_, i) => {
    const angle = i * Math.PI / 12;
    const radius = i % 2 ? 0.84 : 1;
    return `${130 + Math.cos(angle) * 124 * radius},${54 + Math.sin(angle) * 48 * radius}`;
  }).join(" ");
  return <div style={{ display: "flex", position: "absolute", left: sticker.left, top: sticker.top, ...SLIDE_STICKER_SIZE, alignItems: "center", justifyContent: "center", transform: `rotate(${sticker.rotation}deg) scale(${sticker.scale})` }}>
    <svg width={SLIDE_STICKER_SIZE.width} height={SLIDE_STICKER_SIZE.height} viewBox="0 0 260 108" style={{ position: "absolute", left: 0, top: 0 }}>
      {shape === 0 ? <rect x="4" y="4" width="252" height="100" rx="50" fill={fill} stroke="white" strokeWidth="6" />
        : shape === 1 ? <polygon points={star} fill={fill} stroke="white" strokeWidth="6" />
        : shape === 2 ? <path d="M14 4H246V30Q220 54 246 78V104H14V78Q40 54 14 30Z" fill={fill} stroke="white" strokeWidth="6" />
        : shape === 3 ? <path d="M28 12Q82-3 130 10Q211-4 241 30Q266 73 220 95Q162 110 128 96Q56 115 18 83Q-6 40 28 12Z" fill={fill} stroke="white" strokeWidth="6" />
        : shape === 4 ? <rect x="5" y="8" width="250" height="92" rx="10" fill={fill} stroke="white" strokeWidth="6" />
        : shape === 5 ? <ellipse cx="130" cy="54" rx="126" ry="50" fill={fill} stroke="white" strokeWidth="6" />
        : shape === 6 ? <polygon points="22,5 238,5 255,54 238,103 22,103 5,54" fill={fill} stroke="white" strokeWidth="6" />
        : shape === 7 ? <path d="M4 14L20 5L36 14L52 5L68 14L84 5L100 14L116 5L132 14L148 5L164 14L180 5L196 14L212 5L228 14L244 5L256 14V94L240 103L224 94L208 103L192 94L176 103L160 94L144 103L128 94L112 103L96 94L80 103L64 94L48 103L32 94L16 103L4 94Z" fill={fill} stroke="white" strokeWidth="6" />
        : shape === 8 ? <path d="M24 5H256L236 103H4Z" fill={fill} stroke="white" strokeWidth="6" />
        : <path d="M4 10H256V94H152L130 104L108 94H4Z" fill={fill} stroke="white" strokeWidth="6" />}
    </svg>
    {/* Keep the label above the positioned silhouette in both preview and artwork. */}
    <div style={{ display: "flex", position: "relative", flexDirection: "column", width: 174, padding: "12px 8px", alignItems: "center", justifyContent: "center", textAlign: "center", fontSize: 23, lineHeight: 1.15, fontWeight: 700, color: LIGHT.foreground }}>
      {sticker.lines.map((line, lineIndex) => <div key={lineIndex} style={{ display: "flex", whiteSpace: "nowrap" }}>{line}</div>)}
    </div>
  </div>;
}

/** Inset Instagram post on the cover's shared school-colored doodle backdrop. */
export function EventSlideTemplate({ model, renderPoster = renderSlidePoster }: { model: EventSlideModel; renderPoster?: PosterRenderer }) {
  const poster = model.poster;
  const cardWidth = poster.width + SLIDE_CARD_INSET * 2;
  const schedule = [model.dateLine, model.timeLine].filter(Boolean).join(" · ");
  return (
    <div style={{ ...slideFrame, backgroundColor: model.colors.primary, color: LIGHT.foreground, overflow: "hidden", padding: 64, alignItems: "center", justifyContent: "center" }}>
      <CoverDoodleField icons={model.doodleIcons} />
      <div style={{ display: "flex", flexDirection: "column", position: "relative", width: cardWidth, height: SLIDE_EVENT_HEADER_HEIGHT + poster.height + SLIDE_EVENT_FOOTER_HEIGHT, flexShrink: 0, backgroundColor: LIGHT.surface, borderRadius: 28, overflow: "hidden" }}>
        <div style={{ display: "flex", alignItems: "center", gap: SLIDE_HEADER_GAP, height: SLIDE_EVENT_HEADER_HEIGHT, padding: `12px ${SLIDE_CARD_INSET}px`, flexShrink: 0 }}>
          <SlideAvatar src={model.avatarSrc} author={model.author} size={SLIDE_POSTER_REGIONS.avatar.width} renderPoster={renderPoster} />
          <div style={{ display: "flex", flexDirection: "column", flex: 1, minWidth: 0, gap: 3 }}>
            {/* The render route cuts a long author to fit (eventSlideAuthorWidth) so the
                check follows its last glyph; the clamp only guards the browser preview. */}
            <div style={{ display: "flex", alignItems: "center", gap: SLIDE_VERIFIED_CHECK.gap, minWidth: 0 }}>
              <p style={{ ...clampText(1), flexShrink: 1, minWidth: 0, ...SLIDE_AUTHOR_TEXT, lineHeight: 1.2, maxHeight: 39 }}>{model.author}</p>
              {model.verifiedLabel ? <SlideVerifiedCheck label={model.verifiedLabel} /> : null}
            </div>
            {model.location ? <p style={{ ...clampText(1), fontSize: 24, lineHeight: 1.2, maxHeight: 29 }}>{model.location}</p> : null}
            {schedule ? <p style={{ ...clampText(1), fontSize: 24, lineHeight: 1.2, maxHeight: 29, color: LIGHT.mutedForeground }}>{schedule}</p> : null}
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", width: cardWidth, height: poster.height, flexShrink: 0, overflow: "hidden", backgroundColor: LIGHT.surface }}>
          {model.imageSrc ? renderPoster({ src: model.imageSrc, ...poster })
            : <p style={{ ...clampText(4), margin: SLIDE_CARD_INSET * 2, fontSize: 64, fontWeight: 700, lineHeight: 1.15 }}>{model.title}</p>}
        </div>
        <div style={{ display: "flex", height: SLIDE_EVENT_FOOTER_HEIGHT, flexShrink: 0, backgroundColor: LIGHT.surface }} />
      </div>
      {model.stickers.map(sticker => <SlideSticker key={sticker.id} sticker={sticker} />)}
    </div>
  );
}

const COVER_MARGIN = 72;
const COVER_CONTENT_WIDTH = SLIDE_WIDTH - COVER_MARGIN * 2;
const COVER_DOODLE_COLUMNS = 6;
const COVER_DOODLE_CELL_SIZE = 210;
const COVER_DOODLE_ICON_SIZE = 72;
/** The poster fan sits on a fixed baseline so the copy above it never reflows. */
const FAN_TOP = 760;
const FAN_CARD_WIDTH = SLIDE_POSTER_REGIONS.cover.width;
const FAN_CARD_HEIGHT = SLIDE_POSTER_REGIONS.cover.height;
/** How far the outer cards may dip below the baseline as the fan curves. */
const FAN_MAX_DIP = 16;
/** Tilt of the outermost card; the rest interpolate towards flat at the centre. */
const FAN_MAX_TILT = 8;
/** Cards always bite into each other, however few of them there are. */
const FAN_MIN_OVERLAP = 50;

/**
 * The fanned poster row, laid out by hand.
 *
 * satori has no transform-origin and no negative margins, so each card is
 * absolutely placed. The step between cards is whatever makes the row fill the
 * content width - so nine posters tuck in tightly and two sit loosely - and the
 * tilt runs from `-FAN_MAX_TILT` on the left to `+FAN_MAX_TILT` on the right so
 * the middle of the fan stays upright. The row is centred, and its lowest card
 * clears the footer by design: `FAN_TOP + FAN_CARD_HEIGHT + FAN_MAX_DIP` must
 * stay above `SLIDE_HEIGHT - COVER_MARGIN`. satori has no z-index either, so the
 * cards are drawn right to left: each lands on the one to its right, leaving the
 * first event on top.
 */
function CoverPosterFan({ tiles, secondary, renderPoster }: { tiles: string[]; secondary: string; renderPoster: PosterRenderer }) {
  if (tiles.length === 0) return null;

  const step =
    tiles.length > 1
      ? Math.min(
          FAN_CARD_WIDTH - FAN_MIN_OVERLAP,
          (COVER_CONTENT_WIDTH - FAN_CARD_WIDTH) / (tiles.length - 1),
        )
      : 0;
  const rowWidth = FAN_CARD_WIDTH + step * (tiles.length - 1);
  const rowLeft = Math.round((SLIDE_WIDTH - rowWidth) / 2);
  const middle = (tiles.length - 1) / 2;

  return (
    <div
      style={{
        display: "flex",
        position: "absolute",
        left: 0,
        top: 0,
        width: SLIDE_WIDTH,
        height: SLIDE_HEIGHT,
      }}
    >
      {tiles.map((tile, index) => ({ tile, index })).reverse().map(({ tile, index }) => {
        const offset = middle === 0 ? 0 : (index - middle) / middle;
        return (
          <div
            key={`${tile}-${index}`}
            style={{
              display: "flex",
              position: "absolute",
              left: Math.round(rowLeft + step * index),
              top: FAN_TOP + Math.round(Math.abs(offset) * FAN_MAX_DIP),
              width: FAN_CARD_WIDTH,
              height: FAN_CARD_HEIGHT,
              borderRadius: 22,
              border: `3px solid ${secondary}`,
              overflow: "hidden",
              transform: `rotate(${(offset * FAN_MAX_TILT).toFixed(2)}deg)`,
            }}
          >
            {renderPoster({ src: tile, width: FAN_CARD_WIDTH, height: FAN_CARD_HEIGHT })}
          </div>
        );
      })}
    </div>
  );
}

/** The canonical Wat2Do cover mark, recoloured by the cover model. */
const COVER_LOGO_SIZE = 132;

/*
 * The mark sits centred in a 1080 square with 195 units of padding either side
 * and 297 above and below. That square is filled with the school colour, which
 * on the cover matches the background - so only the goose reads, and it looks
 * pushed down and left of every other edge on the slide by exactly that
 * padding. Pulling the box out by it puts the goose's own edges on the margin
 * the rest of the content uses.
 */
const COVER_LOGO_INK_INSET_X = Math.round((195 / 1080) * COVER_LOGO_SIZE);
const COVER_LOGO_INK_INSET_Y = Math.round((297 / 1080) * COVER_LOGO_SIZE);

function CoverLogo({ src }: { src: string }) {
  return (
    <img
      src={src}
      width={COVER_LOGO_SIZE}
      height={COVER_LOGO_SIZE}
      alt=""
      style={{
        width: COVER_LOGO_SIZE,
        height: COVER_LOGO_SIZE,
        marginTop: -COVER_LOGO_INK_INSET_Y,
        marginRight: -COVER_LOGO_INK_INSET_X,
      }}
    />
  );
}

/** A tilted, low-opacity field matching the app and drawer decoration. */
function CoverDoodleField({ icons }: { icons: string[] }) {
  return (
    <div
      style={{
        display: "flex",
        position: "absolute",
        flexWrap: "wrap",
        left: -90,
        top: -70,
        width: COVER_DOODLE_COLUMNS * COVER_DOODLE_CELL_SIZE,
        opacity: 0.08,
        transform: "rotate(-9deg)",
      }}
    >
      {icons.map((icon, index) => (
        <div
          key={`${icon}-${index}`}
          style={{
            display: "flex",
            width: COVER_DOODLE_CELL_SIZE,
            height: COVER_DOODLE_CELL_SIZE,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <img
            src={icon}
            width={COVER_DOODLE_ICON_SIZE}
            height={COVER_DOODLE_ICON_SIZE}
            alt=""
            style={{
              width: COVER_DOODLE_ICON_SIZE,
              height: COVER_DOODLE_ICON_SIZE,
            }}
          />
        </div>
      ))}
    </div>
  );
}

/**
 * The carousel cover.
 *
 * Every value on it comes from the batch - the school's colours, its local
 * date, how many events the scrape found, and the posters of the events on the
 * carousel - so the same batch always draws the same cover and nothing about it
 * is stored. The admin editor renders this exact component, scaled down.
 */
export function CoverSlideTemplate({ model, renderPoster = renderSlidePoster }: { model: CoverSlideModel; renderPoster?: PosterRenderer }) {
  const { primary, secondary } = model.colors;

  return (
    <div style={{ ...slideFrame, backgroundColor: primary, color: secondary, overflow: "hidden" }}>
      <CoverDoodleField icons={model.doodleIcons} />

      <div
        style={{
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          padding: `${COVER_MARGIN}px ${COVER_MARGIN}px 0 ${COVER_MARGIN}px`,
        }}
      >
        <div
          style={{
            display: "flex",
            fontSize: 42,
            fontWeight: 700,
            letterSpacing: 0,
            lineHeight: 1,
          }}
        >
          {model.dateLine}
        </div>
        <CoverLogo src={model.logoSrc} />
      </div>

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          padding: `0 ${COVER_MARGIN}px`,
          marginTop: 24,
        }}
      >
        <div style={{ display: "flex", fontSize: 240, fontWeight: 700, lineHeight: 1 }}>
          {String(model.newEventCount)}
        </div>
        <div
          style={{
            display: "flex",
            marginTop: 12,
            fontSize: 70,
            fontWeight: 700,
            lineHeight: 1.05,
            maxWidth: COVER_CONTENT_WIDTH,
          }}
        >
          {model.headline}
        </div>
        <div style={{ display: "flex", marginTop: 20, fontSize: 36, fontWeight: 500, lineHeight: 1.28, maxWidth: COVER_CONTENT_WIDTH }}>
          {model.body}
        </div>
      </div>

      <CoverPosterFan tiles={model.tiles} secondary={secondary} renderPoster={renderPoster} />

      <div
        style={{
          display: "flex",
          position: "absolute",
          left: COVER_MARGIN,
          bottom: COVER_MARGIN,
          width: COVER_CONTENT_WIDTH,
          justifyContent: "space-between",
          fontSize: 30,
          fontWeight: 700,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          {model.swipeLine}
          {/* Vector hand keeps the pointing cue identical in Satori and browsers. */}
          <svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true">
            <path d="M5 18h7l5-9c2-3 6-1 5 2l-2 5h15c5 0 5 6 0 6H24v9c0 4-3 6-6 5l-6-3H5Z" fill="#ffcc4d" stroke="#d99e29" strokeWidth="2" strokeLinejoin="round" />
            <path d="M24 24h-6m6 5h-6m4 5h-4" fill="none" stroke="#d99e29" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </div>
        <div style={{ display: "flex" }}>{model.siteLine}</div>
      </div>
    </div>
  );
}

// The outro grid fills the space between the cover-style header and footer.
const OUTRO_GRID_TOP = COVER_MARGIN + COVER_LOGO_SIZE + 28;
const OUTRO_GRID_HEIGHT = SLIDE_HEIGHT - OUTRO_GRID_TOP - (COVER_MARGIN + 64);
const OUTRO_GRID_GAP = 16;
/** The densest card: the size each of ten cards gets in a full two-column grid. */
const OUTRO_BASE_CARD = {
  width: (COVER_CONTENT_WIDTH - OUTRO_GRID_GAP * (OUTRO_GRID_COLUMNS - 1)) / OUTRO_GRID_COLUMNS,
  height: (OUTRO_GRID_HEIGHT - OUTRO_GRID_GAP * (OUTRO_GRID_ROWS - 1)) / OUTRO_GRID_ROWS,
};
/**
 * The narrowest card the contents may scale into. A densest card's longest
 * line ("Thu, Oct 22 · 10:00 PM") still fits up to about 1.15x its width, so a
 * two-column card may grow that far when the rows have height to spare.
 */
const OUTRO_MIN_CARD_WIDTH = OUTRO_BASE_CARD.width / 1.15;
const OUTRO_BASE_POSTER = {
  width: SLIDE_POSTER_REGIONS.outro.width / OUTRO_CARD_MAX_SCALE,
  height: SLIDE_POSTER_REGIONS.outro.height / OUTRO_CARD_MAX_SCALE,
};

export interface OutroGridLayout {
  columns: number;
  /** Every card's size, and how much its contents scale from the densest card. */
  cardWidth: number;
  cardHeight: number;
  scale: number;
}

/**
 * The largest cards that fit `cells` in the grid area.
 *
 * One column is tried before two, and a layout only wins with strictly larger
 * cards, so short lists read as a single column of big cards and ten cells end
 * at the densest two-column grid.
 */
export function outroGridLayout(cells: number): OutroGridLayout {
  let best: OutroGridLayout | null = null;
  for (let columns = 1; columns <= OUTRO_GRID_COLUMNS; columns += 1) {
    const rows = Math.ceil(cells / columns);
    if (rows > OUTRO_GRID_ROWS) continue;
    const cardWidth = (COVER_CONTENT_WIDTH - OUTRO_GRID_GAP * (columns - 1)) / columns;
    const rowHeight = (OUTRO_GRID_HEIGHT - OUTRO_GRID_GAP * (rows - 1)) / rows;
    const scale = Math.min(OUTRO_CARD_MAX_SCALE, rowHeight / OUTRO_BASE_CARD.height, cardWidth / OUTRO_MIN_CARD_WIDTH);
    if (!best || scale > best.scale) best = { columns, cardWidth, cardHeight: Math.floor(OUTRO_BASE_CARD.height * scale), scale };
  }
  return best!;
}

/** The white tile every outro cell sits on, at the layout's card size. */
function outroCell(layout: OutroGridLayout): React.CSSProperties {
  const posterHeight = OUTRO_BASE_POSTER.height * layout.scale;
  return {
    display: "flex",
    width: layout.cardWidth,
    height: layout.cardHeight,
    padding: (layout.cardHeight - posterHeight) / 2,
    gap: 14 * layout.scale,
    backgroundColor: LIGHT.surface,
    color: LIGHT.foreground,
    borderRadius: 20 * layout.scale,
    overflow: "hidden",
  };
}

/** One miniature event card: poster, then club, title, when and where. */
function OutroCard({ card, colors, layout, renderPoster }: { card: OutroSlideModel["cards"][number]; colors: OutroSlideModel["colors"]; layout: OutroGridLayout; renderPoster: PosterRenderer }) {
  const { scale } = layout;
  const poster = { width: Math.round(OUTRO_BASE_POSTER.width * scale), height: Math.round(OUTRO_BASE_POSTER.height * scale) };
  const detail: React.CSSProperties = { ...clampText(1), fontSize: 20 * scale, fontWeight: 500, lineHeight: 1.2, maxHeight: 24 * scale, color: LIGHT.mutedForeground };
  return (
    <div style={outroCell(layout)}>
      {/* About one event in six has no poster; a monogram in the school's
          colours keeps that card intentional instead of an empty grey well. */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: poster.width,
          height: poster.height,
          flexShrink: 0,
          borderRadius: 12 * scale,
          overflow: "hidden",
          backgroundColor: colors.primary,
          color: colors.secondary,
          fontSize: poster.width * 0.36,
          fontWeight: 700,
        }}
      >
        {card.posterSrc ? renderPoster({ src: card.posterSrc, width: poster.width, height: poster.height }) : slideInitials(card.club || card.title)}
      </div>
      <div style={{ display: "flex", flexDirection: "column", justifyContent: "center", gap: 5 * scale, flex: 1, minWidth: 0 }}>
        <p style={{ ...detail, fontWeight: 700 }}>{card.club}</p>
        <p style={{ ...clampText(2), fontSize: 26 * scale, fontWeight: 700, lineHeight: 1.15, maxHeight: 60 * scale }}>{card.title}</p>
        {card.when ? <p style={detail}>{card.when}</p> : null}
        {card.location ? <p style={detail}>{card.location}</p> : null}
      </div>
    </div>
  );
}

/**
 * The outro: the scrape's other events, or the school's site. The slide of new
 * positions after it draws its recruiting posts the same way.
 *
 * It shares the cover's colours, doodles and logo, and shows each event as a
 * miniature card in a two-column grid; any events that do not fit are counted
 * in the grid's last cell.
 */
export function OutroSlideTemplate({ model, renderPoster = renderSlidePoster }: { model: OutroSlideModel; renderPoster?: PosterRenderer }) {
  const { primary, secondary } = model.colors;
  const layout = outroGridLayout(model.cards.length + (model.hiddenCount > 0 ? 1 : 0));

  return (
    <div style={{ ...slideFrame, backgroundColor: primary, color: secondary, overflow: "hidden" }}>
      <CoverDoodleField icons={model.doodleIcons} />

      <div
        style={{
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          padding: `${COVER_MARGIN}px ${COVER_MARGIN}px 0 ${COVER_MARGIN}px`,
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 10, maxWidth: COVER_CONTENT_WIDTH - COVER_LOGO_SIZE }}>
          <div style={{ display: "flex", fontSize: 56, fontWeight: 700, lineHeight: 1.05 }}>{model.headline}</div>
          {model.subline ? <div style={{ display: "flex", fontSize: 32, fontWeight: 500, lineHeight: 1.2 }}>{model.subline}</div> : null}
        </div>
        <CoverLogo src={model.logoSrc} />
      </div>

      {model.cards.length ? (
        // A short list is centred in the grid area rather than hanging from its top.
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
            position: "absolute",
            top: OUTRO_GRID_TOP,
            left: COVER_MARGIN,
            width: COVER_CONTENT_WIDTH,
            height: OUTRO_GRID_HEIGHT,
          }}
        >
          <div style={{ display: "flex", flexWrap: "wrap", gap: OUTRO_GRID_GAP }}>
            {model.cards.map((card, index) => <OutroCard key={index} card={card} colors={model.colors} layout={layout} renderPoster={renderPoster} />)}
            {model.hiddenCount > 0 ? (
              <div style={{ ...outroCell(layout), flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 6 * layout.scale }}>
                <div style={{ display: "flex", fontSize: 56 * layout.scale, fontWeight: 700, lineHeight: 1 }}>{model.moreLabel}</div>
                <div style={{ display: "flex", fontSize: 22 * layout.scale, fontWeight: 500, color: LIGHT.mutedForeground }}>{model.siteName}</div>
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", flex: 1, alignItems: "center", justifyContent: "center", padding: `0 ${COVER_MARGIN}px ${COVER_MARGIN}px` }}>
          <div
            style={{
              display: "flex",
              padding: "36px 56px",
              backgroundColor: LIGHT.surface,
              color: LIGHT.foreground,
              borderRadius: 28,
              fontSize: 64,
              fontWeight: 700,
              lineHeight: 1.1,
            }}
          >
            {model.siteName}
          </div>
        </div>
      )}

      {/* Pinned to the corner the cover's footer uses. */}
      {model.cards.length ? (
        <div style={{ display: "flex", position: "absolute", left: COVER_MARGIN, bottom: COVER_MARGIN, fontSize: 30, fontWeight: 700 }}>
          {model.siteLine}
        </div>
      ) : null}
    </div>
  );
}
