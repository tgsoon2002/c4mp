import { loadViewer } from './helpers/viewer-harness';
import { loadSample } from './helpers/nav-view';

// Viewer polish (Dec 12), the parts a fake page can show. Layout and colours are checked in real Chrome
// (viewer-polish-chrome.test.ts).

/** A matchMedia stand-in: `matches` per query, and the change listeners the page added, per query. */
function fakeMedia(matches: Record<string, boolean> = {}) {
  const listeners: Record<string, Array<(e: unknown) => void>> = {};
  const matchMedia = (q: string) => ({
    matches: !!matches[q],
    addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === 'change') (listeners[q] ??= []).push(fn); },
    removeEventListener: () => {},
  });
  return { matchMedia, listeners, matches };
}

describe('b780: theme System follows an OS light/dark switch while the page is open', () => {
  it('the map redraws when the OS colour scheme changes', () => {
    const media = fakeMedia();
    const h = loadViewer(loadSample(), { globals: { matchMedia: media.matchMedia } });
    h.frames.runToCompletion();
    const listeners = media.listeners['(prefers-color-scheme: dark)'] ?? [];
    expect(listeners.length).toBeGreaterThan(0);
    h.fillTextLog.length = 0;
    listeners.forEach(fn => fn({ matches: true }));
    h.frames.runToCompletion();
    expect(h.fillTextLog.length).toBeGreaterThan(0);   // a draw ran (it reads the colours from CSS again)
  });
});

describe('b781: an IO app frame grows to fit its header', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function frameW(title: string | null): any {
    const m = loadSample();
    if (title !== null) m.nav!.groups[1].title = title;   // the one-screen 'Shop mobile app' frame
    const h = loadViewer(m, { hash: '#io' });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = h.sandbox.window as any;
    const fr = w.C4PM_IOVIEW.rect(m.nav!.groups[1].fqn);
    return { frame: fr, mobile: fr.w, web: w.C4PM_IOVIEW.rect(m.nav!.groups[0].fqn).w, screen: w.C4PM_IOVIEW.rect(m.nav!.groups[1].entries[0].fqn) };
  }

  it('a long title widens its frame (the frame alone), the screen inside keeps its size', () => {
    const short = frameW('M'), long = frameW('Shop mobile app for returning customers');
    expect(long.mobile).toBeGreaterThan(short.mobile);
    expect(long.web).toBe(short.web);
    expect({ w: long.screen.w, h: long.screen.h }).toEqual({ w: short.screen.w, h: short.screen.h });
  });

  it('the width grows with the title length (about the header font per character), and the content stays centred', () => {
    const a = frameW('Shop mobile app for returning customers'), b = frameW('Shop mobile app for returning customers and their friends');
    expect(b.mobile).toBeGreaterThan(a.mobile);
    for (const r of [a, b]) expect(Math.abs((r.screen.x + r.screen.w / 2) - (r.frame.x + r.frame.w / 2))).toBeLessThan(0.01);
  });
});

describe('b893: prefers-reduced-motion: the camera jumps, a region opens at once, glows are steady', () => {
  const RM = '(prefers-reduced-motion: reduce)';
  function dive(reduce: boolean) {
    const media = fakeMedia({ [RM]: reduce });
    const h = loadViewer(loadSample(), { globals: { matchMedia: media.matchMedia } });
    h.frames.runToCompletion();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = h.sandbox.window as any;
    const map = w.C4PM_STATE.map;
    const n = w.C4PM_STATE.data.root.children.find((c: { children?: unknown[] }) => c.children && c.children.length);
    const before = { ...map.cam };
    w.C4PM_MAP.flyTo(n.id);
    const afterCall = { ...map.cam };
    h.frames.flush();   // one frame
    return { w, map, before, afterCall, animating: map.animating };
  }

  it('reduced: flyTo sets the final camera at once and the first frame leaves nothing easing', () => {
    const r = dive(true);
    expect(r.afterCall).not.toEqual(r.before);
    expect(r.animating).toBe(false);
    expect(r.w.C4PM_CAM.reduceMotion()).toBe(true);
    expect([0, 300, 1234, 99999].map(t => r.w.C4PM_CAM.pulse(t))).toEqual([1, 1, 1, 1]);
  });

  it('no preference: flyTo animates (the camera is unchanged until the frames run) and the glow pulses', () => {
    const r = dive(false);
    expect(r.afterCall).toEqual(r.before);
    expect(r.w.C4PM_CAM.reduceMotion()).toBe(false);
    r.map.still = false;   // b1248: an idle map (still) returns the mid value
    const p = [0, 300, 1234].map(t => r.w.C4PM_CAM.pulse(t));
    expect(new Set(p).size).toBe(3);
    p.forEach(v => { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1); });
  });

  it('b1248: an idle (still) map returns the mid value 0.5 and marks a glow drawn; reduced motion stays 1 and marks none', () => {
    const r = dive(false);
    r.map.still = true;
    r.map.pulsed = false;
    expect([0, 300, 1234].map(t => r.w.C4PM_CAM.pulse(t))).toEqual([0.5, 0.5, 0.5]);
    expect(r.map.pulsed).toBe(true);
    const rm = dive(true);
    rm.map.still = true;
    rm.map.pulsed = false;
    expect(rm.w.C4PM_CAM.pulse(300)).toBe(1);
    expect(rm.map.pulsed).toBe(false);
  });
});
