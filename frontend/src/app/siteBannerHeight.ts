/** How far `index.css` moves the navigation, and the page below it, down while the strip shows. */
export const SITE_BANNER_HEIGHT_PROPERTY = "--site-banner-height";
/** The strip's `data-slot`, which the script below finds it by. */
export const SITE_BANNER_SLOT = "site-banner";

/** The strip's height as the page reserves it: whole pixels, so nothing below it lands on a half one. */
export function siteBannerHeight(strip: Element): string {
  return `${Math.ceil(strip.getBoundingClientRect().height)}px`;
}

/**
 * Runs right after the strip in the server's HTML, before the first paint, and
 * reserves the strip's real height. Only the browser knows it: the copy wraps
 * by window, language and partner. Without this the navigation was drawn at
 * index.css's guess, then jumped up to the strip once the page woke up. From
 * then on `SiteBannerStrip` keeps the same property up to date.
 */
export const siteBannerHeightInitScript = `
(function() {
  var strip = document.querySelector('[data-slot="${SITE_BANNER_SLOT}"]');
  if (!strip) return;
  document.documentElement.style.setProperty(
    "${SITE_BANNER_HEIGHT_PROPERTY}",
    Math.ceil(strip.getBoundingClientRect().height) + "px"
  );
})();
`;
