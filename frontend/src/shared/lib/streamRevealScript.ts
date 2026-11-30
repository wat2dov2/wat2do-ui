/**
 * Runs in <head> before React's streaming scripts and lets each part of a
 * streamed page show on the next frame once it has arrived.
 *
 * React reveals server-streamed content in batches no closer together than
 * 300 ms after the last paint, which it records as the global `$RT`. A first
 * load paints the top bar long before the page's content is parsed, so the
 * content waited behind its loading skeleton for those 300 ms even when every
 * byte had already arrived (and a phone waited twice: the skeleton's own reveal,
 * then the content's). With `$RT` never set, React reveals each batch on the
 * next animation frame instead (`$RC` in react-dom's Fizz instruction set).
 * If React stops reading `$RT`, this does nothing; the unit test that reads the
 * installed instruction set fails first.
 */
export const streamRevealScript = `
Object.defineProperty(window, "$RT", { configurable: true, get: function() {}, set: function() {} });
`;
