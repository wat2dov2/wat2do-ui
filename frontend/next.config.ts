import discoveryCache from "../backend/controlbox/discovery_cache.json" with { type: "json" };
import eventChats from "../backend/controlbox/event_chats.json" with { type: "json" };
import eventDiscovery from "../backend/controlbox/event_discovery.json" with { type: "json" };
import openApi from "./src/shared/generated/openapi.json" with { type: "json" };
import { getServerApiBaseUrl } from "./src/shared/services/serverApi";
import type { NextConfig } from "next";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const apiUrl = getServerApiBaseUrl();
const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const instagramCoverLogoSvg = readFileSync(
  fileURLToPath(
    new URL("./public/instagram-cover-logo.svg", import.meta.url),
  ),
  "utf8",
);
const clubCategoryDoodleDirectory = fileURLToPath(
  new URL("./public/icons/club-categories/", import.meta.url),
);
const clubCategoryDoodleSvgs = Object.fromEntries(
  readdirSync(clubCategoryDoodleDirectory)
    .filter((file) => file.endsWith(".svg"))
    .map((file) => [
      `/icons/club-categories/${file}`,
      readFileSync(
        fileURLToPath(
          new URL(
            `./public/icons/club-categories/${file}`,
            import.meta.url,
          ),
        ),
        "utf8",
      ),
    ]),
);
const rawPromoterProgram = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL("../backend/controlbox/promoter_program.json", import.meta.url),
    ),
    "utf8",
  ),
) as {
  enabled: boolean;
  rate_cents: number;
  landing_confirmation_seconds: number;
  payout_day_of_month: number;
  quiet_poster_days: number;
  tos_version: string;
  discord_invite_url: string;
  approved_templates: Array<{
    id: string;
    name: string;
    asset_path: string;
    eligible_school: string;
    print_size: "us-letter";
    orientation: "portrait";
    qr_placement: {
      x: number;
      y: number;
      width: number;
      height: number;
    };
    preview_description: string;
    available_for_creation: boolean;
  }>;
};
const publicPromoterProgram = {
  enabled: rawPromoterProgram.enabled,
  rateCents: rawPromoterProgram.rate_cents,
  landingConfirmationSeconds:
    rawPromoterProgram.landing_confirmation_seconds,
  payoutDayOfMonth: rawPromoterProgram.payout_day_of_month,
  quietPosterDays: rawPromoterProgram.quiet_poster_days,
  discordInviteUrl: rawPromoterProgram.discord_invite_url,
  approvedTemplates: rawPromoterProgram.approved_templates.map((template) => ({
    id: template.id,
    name: template.name,
    assetPath: template.asset_path,
    eligibleSchool: template.eligible_school,
    printSize: template.print_size,
    orientation: template.orientation,
    qrPlacement: template.qr_placement,
    previewDescription: template.preview_description,
    availableForCreation: template.available_for_creation,
  })),
};
// Next drops a trailing slash before rewriting, but every backend route that
// ends in one (a router's collection root) must keep it. They are read from the
// generated OpenAPI schema, so a new router can never be left out.
const apiCollectionPaths = Object.keys(openApi.paths)
  .filter((path) => path !== "/" && path.endsWith("/"))
  .map((path) => path.slice(1, -1));

// Public pages render the same HTML for every visitor of a school's site (the
// server reads only the host, never cookies or auth), so CloudFront, which keys
// each copy by host, keeps one for cdn_ttl_seconds and then answers with it for
// cdn_stale_while_revalidate_seconds more while it renders a fresh one in the
// background, so a visitor rarely waits for a render. Next keeps a Cache-Control
// set here on a dynamic page instead of its own no-store. Browsers still ask
// every visit.
const publicPageCacheControl = `public, max-age=0, s-maxage=${discoveryCache.cdn_ttl_seconds}, stale-while-revalidate=${discoveryCache.cdn_stale_while_revalidate_seconds}`;
const cdnCachedPages = [
  "/events",
  "/events/:id(\\d+)",
  "/clubs",
  "/clubs/:id(\\d+)",
  "/positions",
  "/about",
  "/schools",
  "/support-local",
];

/** What imageRenderer.server.ts reads from disk while it draws. */
const imageRendererFiles = [
  "./public/fonts/slides/*.ttf",
  "./node_modules/@resvg/resvg-wasm/index_bg.wasm",
];
/** What an event's shared pictures read from disk: the faces Pango draws them in, the list that names them, and the mark. */
const eventPictureFiles = [
  "./public/fonts/slides/*.ttf",
  "./public/fonts/slides/fonts.conf",
  "./public/images/brand/wat2do-primary-white.svg",
];

const nextConfig: NextConfig = {
  experimental: { testProxy: process.env.PLAYWRIGHT_TEST === "1" },
  htmlLimitedBots: /.*/,
  output: "standalone",
  // Images are served as stored: the backend saves each poster's thumbnail at
  // upload (frontend/src/shared/utils/media.ts), so nothing is resized per view.
  images: { unoptimized: true },
  env: {
    NEXT_PUBLIC_EVENT_CHATS: JSON.stringify({
      open: eventChats.open,
      maximum_body_length: eventChats.maximum_body_length,
      minimum_name_length: eventChats.minimum_name_length,
      maximum_name_length: eventChats.maximum_name_length,
      read_only_after_days: eventChats.read_only_after_days,
      delete_after_days: eventChats.delete_after_days,
      slow_mode_seconds: eventChats.slow_mode_seconds,
      reactions: eventChats.reactions,
      typing_seconds: eventChats.typing_seconds,
      ping_seconds: eventChats.stream.ping_seconds,
    }),
    NEXT_PUBLIC_EVENT_DISCOVERY: JSON.stringify({
      new_event_window_hours: eventDiscovery.new_event_window_hours,
      starts_in_window_hours: eventDiscovery.starts_in_window_hours,
      event_without_end_visibility_minutes: eventDiscovery.event_without_end_visibility_minutes,
      initial_render_count: eventDiscovery.initial_render_count,
      server_feed_page_size: eventDiscovery.server_feed_page_size,
      campus_events_per_day: eventDiscovery.campus_events_per_day,
      varsity_games_with_clubs: eventDiscovery.varsity_games_with_clubs,
      highlights: eventDiscovery.highlights,
      views: eventDiscovery.views,
    }),
    NEXT_PUBLIC_INSTAGRAM_COVER_LOGO_SVG: instagramCoverLogoSvg,
    NEXT_PUBLIC_CLUB_CATEGORY_DOODLE_SVGS: JSON.stringify(
      clubCategoryDoodleSvgs,
    ),
    NEXT_PUBLIC_PROMOTER_PROGRAM: JSON.stringify(publicPromoterProgram),
  },
  // The image routes read their fonts (and the slide renderer its resvg wasm
  // binary) from disk at request time, so dependency tracing cannot see them
  // and the standalone image would ship without them.
  outputFileTracingIncludes: {
    "/api/render-instagram-slide": imageRendererFiles,
    "/events/\\[id\\]/share.jpg": eventPictureFiles,
    "/events/\\[id\\]/story.jpg": eventPictureFiles,
    "/og-image.png": ["./public/fonts/slides/*.ttf"],
  },
  reactStrictMode: true,
  skipTrailingSlashRedirect: true,
  turbopack: {
    root: repositoryRoot,
  },
  generateBuildId: () => process.env.APP_VERSION || "development",
  async headers() {
    return cdnCachedPages.map((source) => ({
      source,
      headers: [{ key: "Cache-Control", value: publicPageCacheControl }],
    }));
  },
  // The root's redirect to the events feed is src/app/route.ts, which also sets its cache header.
  async redirects() {
    return [
      // Settings moved into the profile page; emails already sent still link /settings?tab=notifications.
      { source: "/settings", destination: "/profile", permanent: true },
    ];
  },
  async rewrites() {
    return [
      ...apiCollectionPaths.map((path) => ({
        source: `/api/${path}/`,
        destination: `${apiUrl}/${path}/`,
      })),
      {
        source: "/api/:path*",
        destination: `${apiUrl}/:path*`,
      },
    ];
  },
  allowedDevOrigins: ["127.0.0.1", "localhost", "wat2do.localhost", "*.wat2do.localhost"],
};

export default nextConfig;
