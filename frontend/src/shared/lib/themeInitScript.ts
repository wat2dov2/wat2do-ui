import { STORAGE_KEYS } from "@/shared/constants/storageKeys";

/** The browser's own bar around the page, in each theme's `--background` (functional-tokens.css). */
export const BROWSER_BAR_COLORS = { light: "#fafafa", dark: "#000000" } as const;

/**
 * Runs in <head> before the first paint. Dark is the look of everyone who has
 * not chosen a theme, whatever their device prefers, so the server's `<html>`
 * already carries `dark` and only a saved light choice takes it off.
 *
 * It also writes the page's one `theme-color` tag, which `useDarkMode` keeps up
 * to date. Next's `viewport` does not own that tag: it draws its tags again on
 * every navigation, which would put a light page back under a dark bar.
 */
export const themeInitScript = `
(function() {
  var savedTheme = null;
  try {
    var themeCookie = document.cookie
      .split('; ')
      .find(function(cookie) { return cookie.indexOf('${STORAGE_KEYS.THEME}=') === 0; });
    savedTheme = themeCookie
      ? decodeURIComponent(themeCookie.slice('${STORAGE_KEYS.THEME}='.length))
      : null;
    if (!savedTheme) {
      savedTheme = localStorage.getItem('${STORAGE_KEYS.THEME_CHOICE}');
      try { savedTheme = JSON.parse(savedTheme); } catch (error) {}
    }
  } catch (error) {}
  var root = document.documentElement;
  var isLight = savedTheme === 'light';
  if (isLight) root.classList.remove('dark');
  var browserBar = document.createElement('meta');
  browserBar.name = 'theme-color';
  browserBar.content = isLight ? '${BROWSER_BAR_COLORS.light}' : '${BROWSER_BAR_COLORS.dark}';
  document.head.appendChild(browserBar);
  requestAnimationFrame(function() {
    requestAnimationFrame(function() {
      root.classList.remove('no-transitions');
    });
  });
})();
`;
