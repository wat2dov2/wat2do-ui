/**
 * Runs in <head> and shows a first load's streamed content as soon as the
 * whole document has been parsed and the content's first-screen images have
 * loaded, instead of waiting out React's reveal throttle.
 *
 * React reveals each streamed boundary (a loading.tsx page) in batches no
 * sooner than 300 ms after the last paint, and the top bar always paints
 * first, so a club page whose bytes had all arrived and been parsed still
 * waited behind its skeleton for that long (on a phone, content about 200 ms
 * after the document ended). Once the document is parsed, React's pending
 * batch (`$RB`) holds every boundary it will reveal, so it is revealed with
 * React's own `$RV`, which is what React's timer calls. It waits for the
 * eager (first-screen) images inside, so the page never appears with grey
 * placeholders that fill in a moment later; React's timer still reveals
 * everything at its usual time if they take longer. It never adds a reveal,
 * only brings one forward. If React stops using `$RB` and `$RV` this does
 * nothing; the unit test that reads the installed instruction set fails first.
 */
export const revealWhenParsedScript = `
document.addEventListener("DOMContentLoaded", function() {
  var batch = window.$RB;
  if (!batch || !batch.length || typeof window.$RV !== "function") return;
  var pending = [];
  for (var i = 1; i < batch.length; i += 2) {
    var images = batch[i].querySelectorAll('img[loading="eager"]');
    for (var j = 0; j < images.length; j++) if (!images[j].complete) pending.push(images[j]);
  }
  var left = pending.length;
  function reveal() { if (batch.length) window.$RV(batch); }
  function settled() { if (--left === 0) reveal(); }
  if (left === 0) return reveal();
  for (var k = 0; k < pending.length; k++) {
    pending[k].addEventListener("load", settled, { once: true });
    pending[k].addEventListener("error", settled, { once: true });
  }
});
`;
