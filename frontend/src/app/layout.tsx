import type { Metadata, Viewport } from "next";
import googleAnalytics from "../../../backend/controlbox/google_analytics.json";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import { AppShell } from "@/app/app-shell";
import { ClientProviders } from "@/app/client-providers";
import { buildingTable } from "@/shared/campus/buildingTables.server";
import { GoogleAnalytics } from "@/app/GoogleAnalytics";
import { SiteBanner } from "@/app/SiteBanner";
import { siteBannerHeightInitScript } from "@/app/siteBannerHeight";
import {
  getRequestHostnameSchoolStatus,
  getRequestSchool,
  getSchoolDirectoryForPage,
} from "@/shared/api/schools.server";
import { sessionInitScript } from "@/features/auth/lib/sessionInitScript";
import { STORAGE_KEYS } from "@/shared/constants/storageKeys";
import { getSchoolThemeStyle } from "@/shared/lib/schoolBranding";
import { BRAND_DESCRIPTION, BRAND_SHARE_IMAGE } from "@/shared/lib/seo";
import "../index.css";
import "@/styles/motion.css";

// Satoshi ships as a single variable file per style, so one declaration covers
// every weight the UI asks for. Self-hosted rather than fetched: the licence
// requires it, and it removes a third-party request from the critical path.
const satoshi = localFont({
  src: "../../public/fonts/WEB/fonts/Satoshi-Variable.woff2",
  weight: "300 900",
  style: "normal",
  variable: "--font-satoshi",
  display: "swap",
});

// Italic text appears in one place (the door list), so its 43 KB face is not
// preloaded on every page; `.font-italic-satoshi` downloads it where it is used.
const satoshiItalic = localFont({
  src: "../../public/fonts/WEB/fonts/Satoshi-VariableItalic.woff2",
  weight: "300 900",
  style: "italic",
  variable: "--font-satoshi-italic",
  display: "swap",
  preload: false,
});

const themeInitScript = `
(function() {
  try {
    var themeKey = ${JSON.stringify(STORAGE_KEYS.THEME)};
    var themeCookie = document.cookie
      .split('; ')
      .find(function(cookie) { return cookie.indexOf(themeKey + '=') === 0; });
    var cookieTheme = themeCookie
      ? decodeURIComponent(themeCookie.slice(themeKey.length + 1))
      : null;
    var localTheme = localStorage.getItem(themeKey);
    if (localTheme) {
      try { localTheme = JSON.parse(localTheme); } catch (error) {}
    }
    var savedTheme = cookieTheme || localTheme;
    var isDark = savedTheme === 'dark' ||
      (savedTheme !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', isDark);
  } catch (error) {
    document.documentElement.classList.toggle(
      'dark',
      window.matchMedia('(prefers-color-scheme: dark)').matches
    );
  }
  requestAnimationFrame(function() {
    requestAnimationFrame(function() {
      document.documentElement.classList.remove('no-transitions');
    });
  });
})();
`;

const BRAND_TITLE = "Wat2Do: Club Events, Free Food & Parties on Campus";

export const metadata: Metadata = {
  metadataBase: new URL("https://wat2do.io"),
  title: BRAND_TITLE,
  description: BRAND_DESCRIPTION,
  authors: [{ name: "Wat2Do" }],
  robots: {
    index: false,
    follow: true,
  },
  applicationName: "Wat2Do",
  manifest: "/manifest.json",
  // Square raster icons: the wide wordmark SVG was squeezed and cropped as an icon.
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "16x16 32x32 48x48" },
      { url: "/icon-192.png", type: "image/png", sizes: "192x192" },
      { url: "/icon-512.png", type: "image/png", sizes: "512x512" },
    ],
    apple: { url: "/apple-touch-icon.png", sizes: "180x180" },
  },
  openGraph: {
    type: "website",
    title: BRAND_TITLE,
    description: BRAND_DESCRIPTION,
    url: "https://wat2do.io",
    siteName: "Wat2Do",
    locale: "en_US",
    images: [BRAND_SHARE_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title: BRAND_TITLE,
    description: BRAND_DESCRIPTION,
    images: [BRAND_SHARE_IMAGE],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  colorScheme: "light dark",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fafafa" },
    { media: "(prefers-color-scheme: dark)", color: "#0f0f0f" },
  ],
};

/** When this HTML is drawn: the layout renders once for each document, on the server alone. */
const drawnAtMs = () => Date.now();

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  const initialSchool = await getRequestSchool();
  const hostnameSchoolStatus = await getRequestHostnameSchoolStatus();
  const initialSchools = await getSchoolDirectoryForPage(initialSchool).catch(
    (error: unknown) => {
      console.error("Failed to preload the school directory:", error);
      return undefined;
    },
  );
  const school = initialSchools?.find((school) => school.slug === initialSchool);

  return (
    <html
      lang={school?.language ?? "en"}
      className={`no-transitions ${satoshi.variable} ${satoshiItalic.variable}`}
      style={getSchoolThemeStyle(school)}
      suppressHydrationWarning
    >
      <head>
        <script
          id="theme-init"
          dangerouslySetInnerHTML={{ __html: themeInitScript }}
        />
        <script
          id="session-init"
          dangerouslySetInnerHTML={{ __html: sessionInitScript }}
        />
      </head>
      <body>
        {/* Inside the providers so the strip's own controls can be translated;
            it is still a server component, rendered on the server as a child. */}
        <ClientProviders
          initialSchool={initialSchool}
          initialSchools={initialSchools}
          initialBuildings={buildingTable(initialSchool)}
          renderedAtMs={drawnAtMs()}
        >
          <SiteBanner school={school} />
          <script
            id="site-banner-height-init"
            dangerouslySetInnerHTML={{ __html: siteBannerHeightInitScript }}
          />
          <AppShell hostnameSchoolStatus={hostnameSchoolStatus}>{children}</AppShell>
        </ClientProviders>
        {process.env.NODE_ENV === "production" && googleAnalytics.measurement_id ? (
          <GoogleAnalytics measurementId={googleAnalytics.measurement_id} />
        ) : null}
      </body>
    </html>
  );
}
