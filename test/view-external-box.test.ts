import * as fs from 'fs';
import * as path from 'path';
import { buildView } from '../src/page/html';
import { runViewerScripts } from './helpers/viewer-harness';
import type { OpCall } from './helpers/viewer-harness';
import type { ViewModel, ViewNode } from '../src/types';
import { allNodes, findNode } from './helpers/viewModelBuild';
import { copyFixture } from './helpers/fixtures';

// EXT-3 (b330, K6): an external that holds containers is its own grey box BESIDE our system at C1, its services inside it,
// the relations crossing between the two boxes as arrows, and no status word on the services. Fixture test/fixtures/external-cloud:
// the shop (web, api, mailer) and an outside cloud provider (external `cloud`) with five services (storage, cdn, db, dns, mail);
// eight plan relations go from the shop's containers to the cloud's services.
const SERVICES = ['cloud.cdn', 'cloud.db', 'cloud.dns', 'cloud.mail', 'cloud.storage'];
const CROSSING = [
  'shop.api>cloud.db', 'shop.api>cloud.mail', 'shop.api>cloud.storage', 'shop.mailer>cloud.mail', 'shop.mailer>cloud.storage',
  'shop.web>cloud.cdn', 'shop.web>cloud.dns', 'shop.web>cloud.storage',
];
const EPS = 1e-6;
const right = (r: { x: number; w: number }) => r.x + r.w;
const bottom = (r: { y: number; h: number }) => r.y + r.h;
const overlap = (a: ViewNode, b: ViewNode) =>
  Math.min(right(a), right(b)) > Math.max(a.x, b.x) + EPS && Math.min(bottom(a), bottom(b)) > Math.max(a.y, b.y) + EPS;

let model: ViewModel;
let html: string;
beforeAll(() => {
  const dir = copyFixture('external-cloud', 'c4mp-external-box-');
  fs.mkdirSync(path.join(dir, '.git'));
  ({ model, html } = buildView({ repo: dir }));
});

const byId = (id: string): ViewNode => findNode(model.root, id)!;
const ourSystem = (): ViewNode => model.root.children.find((n) => n.kind === 'system')!;

describe('EXT-3 (b330): the view model lays the cloud provider out beside the shop', () => {
  it('the C1 holder holds our system and the cloud; the cloud holds its five services', () => {
    expect(model.root.kind).toBe('context');
    expect(model.root.children.map((n) => n.kind)).toEqual(['system', 'external']);
    expect(byId('cloud').children.map((n) => n.id).sort()).toEqual(SERVICES);
  });

  it('the cloud box is right of the system, overlapping it nowhere; never larger than it; the holder frames both', () => {
    const sys = ourSystem();
    const cloud = byId('cloud');
    expect(overlap(cloud, sys)).toBe(false);
    expect(cloud.x).toBeGreaterThan(right(sys));
    expect(cloud.y).toBeCloseTo(sys.y, 9);
    expect(cloud.w).toBeLessThanOrEqual(sys.w + EPS);
    expect(cloud.h).toBeLessThanOrEqual(sys.h + EPS);
    expect(right(model.root)).toBeCloseTo(right(cloud), 9);
    for (const n of allNodes(sys)) expect(overlap(n, cloud)).toBe(false);
  });

  it('every service (and what it holds) is inside the cloud box; the services do not overlap each other', () => {
    const cloud = byId('cloud');
    for (const c of allNodes(cloud).slice(1)) {
      expect(c.x).toBeGreaterThanOrEqual(cloud.x - EPS);
      expect(c.y).toBeGreaterThanOrEqual(cloud.y + (cloud.headerH ?? 0) - EPS);
      expect(right(c)).toBeLessThanOrEqual(right(cloud) + EPS);
      expect(bottom(c)).toBeLessThanOrEqual(bottom(cloud) + EPS);
    }
    const services = SERVICES.map(byId);
    services.forEach((a, i) => services.slice(i + 1).forEach((b) => expect(overlap(a, b)).toBe(false)));
  });

  it('eight relations cross from the shop to the services, each ending on the service itself', () => {
    const cross = model.edges.filter((e) => e.from.startsWith('shop.') && e.to.startsWith('cloud.')).map((e) => `${e.from}>${e.to}`).sort();
    expect(cross).toEqual(CROSSING);
  });
});

const EXTERNAL = '#22AA02', EXT_LINE = '#33AA03', ACTOR_INK = '#44AA04', C2 = '#55AA05';
const COLORS: Record<string, string> = { '--external': EXTERNAL, '--external-line': EXT_LINE, '--actor-ink': ACTOR_INK, '--c2': C2 };

function load(): { w: any; frame: () => { ops: OpCall[]; text: string[] } } {
  const getComputedStyle = () => ({ getPropertyValue: (k: string) => COLORS[k] ?? '#888888' });
  const h = runViewerScripts(html, { extraIds: ['btn-gear', 'settings-pop'], globals: { getComputedStyle, location: { href: 'file:///x.html#arch', hash: '#arch' } } });
  const w = h.sandbox.window as any;
  h.frames.runToCompletion();
  for (let i = 0; i < 60; i++) h.frames.flush();
  const frame = () => {
    h.opLog.length = 0;
    h.fillTextLog.length = 0;
    w.C4PM_MAP.draw();
    return { ops: h.opLog.slice(), text: h.fillTextLog.slice() };
  };
  return { w, frame };
}
const vnode = (w: any, id: string) => w.C4PM_STATE.nodeById[id];
const inside = (a: any, b: any) => a.x >= b.x - 0.5 && a.y >= b.y - 0.5 && a.x + a.w <= b.x + b.w + 0.5 && a.y + a.h <= b.y + b.h + 0.5;

describe('EXT-3 (b330): the viewer at the C1 Fit', () => {
  it('our system and the cloud box are open; each service is a closed box drawn inside the cloud box', () => {
    const { w, frame } = load();
    frame();
    const CAM = w.C4PM_CAM;
    expect(CAM.openness(vnode(w, 'cloud'))).toBe(1);
    expect(CAM.openness(w.C4PM_DATA.root.children.find((c: any) => c.kind === 'system'))).toBe(1);
    for (const id of SERVICES) {
      expect(vnode(w, id)._tv).toBe(0);
      expect(inside(vnode(w, id)._R, vnode(w, 'cloud')._R)).toBe(true);
    }
  });

  it('eight arrows cross from the shop box to the services', () => {
    const { w, frame } = load();
    frame();
    const top = (n: any) => { while (n.parent && n.parent.kind !== 'context') n = n.parent; return n.id; };
    const cross = w.C4PM_RENDER.edges.visibleEdges().filter((e: any) => top(e.A) !== top(e.B)).map((e: any) => `${e.A.id}>${e.B.id}`).sort();
    expect(cross).toEqual(CROSSING);
  });

  it('the services are grey external boxes with the external dashed line; no status word on them (K6)', () => {
    const { w, frame } = load();
    const f = frame();
    // the cloud region's tint + five services, in the external colour; the services' dashed outlines in the external line colour
    expect(f.ops.filter((o) => o.op === 'fill' && o.style === EXTERNAL).length).toBeGreaterThanOrEqual(1 + SERVICES.length);
    expect(f.ops.filter((o) => o.op === 'stroke' && o.style === EXT_LINE)).toHaveLength(SERVICES.length);
    for (const id of SERVICES) expect(w.C4PM_RENDER.text.tagsFor(vnode(w, id))).toEqual([]);
    // the services carry done / in-progress / planned statuses in the plan; only the shop's Mailer (in progress) shows a pill
    expect(f.text.filter((t) => t === 'In progress')).toHaveLength(1);
    expect(f.text).not.toContain('Done');
    expect(f.text).not.toContain('Planned');
  });

  it('the tree: each service row has the external chip colour (lt-tag-held) and no planned flag', () => {
    const { w } = load();
    const rows = (w.document.getElementById('left').querySelectorAll('.lt-row') as any[]).filter((r) => SERVICES.includes(r.dataset.id));
    expect(rows).toHaveLength(SERVICES.length);
    for (const r of rows) {
      const tag = r.querySelector('.lt-tag');
      expect(tag.className).toBe('lt-tag lt-tag-container lt-tag-held');
      expect(r.querySelectorAll('.lt-flag')).toHaveLength(0);
    }
  });
});
