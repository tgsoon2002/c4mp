// Page-script waits for the real-Chrome view tests (b1327, b1328). Each returns text for a script that runs inside the viewer
// page. They replace a fixed timer ("measure 1500 ms after load") that under load could fire before the first real draw.
//
// What "drawn" means here: each poll asks for one draw (window.C4PM_STATE.draw; headless Chrome under --virtual-time-budget runs
// no animation frames, and a draw before the camera or canvas exist returns without drawing) and checks that map.draws (b1248)
// went up and document.fonts.ready resolved. Waiting on map.draws alone was not enough (b1327: a draw ran with no text yet), so
// `texts` also asks for at least one fillText in the draw (window.__texts, logged by the test's TEXTS snippet, reset per poll).

/** A script fragment that defines `__whenDrawn(go, max)`: calls go() once the map has drawn (see above), polling every 100 ms,
 * at most `max` times (default 100), then calls go() anyway so the assertions, not the wait, report what is wrong. Put it once
 * in the script, then replace `setTimeout(function(){ ... }, 1500)` by `__whenDrawn(function(){ ... })`. */
export const WHEN_DRAWN = `var __whenDrawn = function(go, max){
  var tries = 0, fontsOk = false;
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function(){ fontsOk = true; }); else fontsOk = true;
  (function poll(){
    var S = window.C4PM_STATE, M = S && S.map, ok = false;
    if (M && S.draw) { var from = M.draws; S.draw(performance.now()); ok = M.draws > from && fontsOk; }
    if (ok || ++tries > (max || 100)) go(); else setTimeout(poll, 100);
  })();
};`;

/** Body of a page function that returns a promise: waits until the map has drawn, then runs `after` (code that may call
 * done(value)). With `fit`, first clicks #btn-fit. With `texts`, the draw must also have written text (needs the test's TEXTS
 * snippet, which logs fillText into window.__texts). */
function afterDrawn(after: string, fit: boolean, texts: boolean, settled = false): string {
  return `
${fit ? "document.getElementById('btn-fit').click();" : ''}
return new Promise(function(done){ var tries = 0, fontsOk = false, M = window.C4PM_STATE.map;
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function(){ fontsOk = true; }); else fontsOk = true;
  (function poll(){ var from = M.draws; ${texts ? 'window.__texts = [];' : ''} window.C4PM_STATE.draw(performance.now());
    if ((M.draws > from && ${texts ? 'window.__texts.length > 0 && ' : ''}${settled ? '!M.animating && ' : ''}fontsOk) || ++tries > 300) { ${after} } else setTimeout(poll, 100); })(); });`;
}

/** b1327: click Fit, then wait (bounded poll, 100 ms steps, 300 tries; under --virtual-time-budget the steps can pass faster than real work under load, hence the many tries) until a real frame with text is drawn and the fonts are
 * ready; `after` is the code run then (it calls done(value)). Needs the TEXTS snippet in the page head. */
export const afterFit = (after: string): string => afterDrawn(after, true, true);

/** Like afterFit without the Fit click and without the text condition: for a page script that changed something (a theme)
 * and measures the next real draw, once the openness easing has settled (map.animating, set by a draw that still eases, is false). */
export const afterDraw = (after: string): string => afterDrawn(after, false, false, true);
