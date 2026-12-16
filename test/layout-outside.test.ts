import { layoutTree } from '../src/view/layoutTree';
import { layoutView } from '../src/view/layout';
import { holderSystem, holderSystems } from '../src/view/arrangeOutside';
import { BEAN, EXT_BOX, OUT_GAP, OUT_ITEM_GAP, OUT_MIN_W, PERSON_BOX, SLOT, SYS_GAP } from '../src/view/arrange';
import { buildViewModel } from '../src/view/model';
import type { Plan, PlanElement, Snapshot, ViewEdge, ViewNode } from '../src/types';
import { viewNode as mk, allNodes as all } from './helpers/viewModelBuild';
import { resetLogCache } from '../src/log';

// C1 B1 (b831): a C1 holder root (kind 'context') is laid out like the demo: the system as the layout root, persons in a row
// above it, externals in a row below it, the holder's rect the union (src/view/arrangeOutside.ts placeOutside).

const edge = (from: string, to: string): ViewEdge => ({ from, to, weight: 1 });
const EPS = 1e-6;
const cx = (r: { x: number; w: number }) => r.x + r.w / 2;
const right = (r: { x: number; w: number }) => r.x + r.w;
const bottom = (r: { y: number; h: number }) => r.y + r.h;
const overlap = (a: ViewNode, b: ViewNode) =>
  Math.min(right(a), right(b)) > Math.max(a.x, b.x) + EPS && Math.min(bottom(a), bottom(b)) > Math.max(a.y, b.y) + EPS;

/** sys > k0 (k0.a > k0.a.f), k1 (k1.a), k2 (k2.a): 3 containers, laid out 2 + 1 (k2 centred in the second row). */
const system = (): ViewNode => mk('sys', 'system', [
  mk('k0', 'container', [mk('k0.a', 'component', [mk('k0.a.f', 'function')])]),
  mk('k1', 'container', [mk('k1.a', 'component')]),
  mk('k2', 'container', [mk('k2.a', 'component')]),
]);
const holder = (persons: string[], below: string[], belowKind: ViewNode['kind'] = 'external'): ViewNode =>
  mk('__c1__', 'context', [...persons.map((p) => mk(p, 'person')), system(), ...below.map((e) => mk(e, belowKind))]);
const node = (root: ViewNode, id: string): ViewNode => all(root).find((n) => n.id === id)!;
const sysOf = (root: ViewNode): ViewNode => holderSystem(root)!;
const unit = (root: ViewNode): number => sysOf(root).w / SLOT.w;

function laidOut(persons: string[], below: string[], edges: ViewEdge[], belowKind?: ViewNode['kind']): ViewNode {
  const root = holder(persons, below, belowKind);
  layoutTree(root, { edges });
  return root;
}

describe('C1 B1 (b831): placeOutside, the demo rules', () => {
  it('a person sits above the system, centred over the container it uses; its bubble is its rect', () => {
    const root = laidOut(['p'], [], [edge('p', 'k1')]);
    const p = node(root, 'p');
    const sys = sysOf(root);
    const u = unit(root);
    expect(cx(p)).toBeCloseTo(cx(node(root, 'k1')), 6);
    expect(p.w).toBeCloseTo(PERSON_BOX.w * u, 6);
    expect(p.h).toBeCloseTo(PERSON_BOX.h * u, 6);
    expect(bottom(p)).toBeCloseTo(sys.y - OUT_GAP * u, 6);
    expect(p.bubble).toEqual({ x: p.x, y: p.y, w: p.w, h: p.h });
    expect(p.scale).toBe(sys.scale);
  });

  it('a relation to a deep component or function counts as its container; one on the system centres over the system', () => {
    const deep = laidOut(['deep'], [], [edge('deep', 'k0.a.f')]);
    expect(cx(node(deep, 'deep'))).toBeCloseTo(cx(node(deep, 'k0')), 6);
    const whole = laidOut(['whole'], [], [edge('whole', 'sys')]);
    expect(cx(node(whole, 'whole'))).toBeCloseTo(cx(sysOf(whole)), 6);
  });

  it('a person using two containers is centred over both (the union of their boxes)', () => {
    const root = laidOut(['p'], [], [edge('p', 'k0'), edge('p', 'k1')]);
    const k0 = node(root, 'k0');
    const k1 = node(root, 'k1');
    expect(cx(node(root, 'p'))).toBeCloseTo((k0.x + right(k1)) / 2, 6);
  });

  it('two persons on one container do not overlap: the later one moves right, both stay in the row', () => {
    const root = laidOut(['a', 'b'], [], [edge('a', 'k2'), edge('b', 'k2')]);
    const a = node(root, 'a');
    const b = node(root, 'b');
    expect(overlap(a, b)).toBe(false);
    expect(a.x).toBeLessThan(b.x);
    expect(b.x - right(a)).toBeGreaterThanOrEqual(OUT_ITEM_GAP * unit(root) - EPS);
    expect(a.y).toBe(b.y);
  });

  it('the row order follows the wanted centres, not the plan order', () => {
    const root = laidOut(['right', 'left'], [], [edge('right', 'k1'), edge('left', 'k0')]);
    expect(node(root, 'left').x).toBeLessThan(node(root, 'right').x);
  });

  it('a person or external with no relation goes at the end of its row, in plan order', () => {
    const root = laidOut(['lone1', 'p', 'lone2'], ['x', 'e'], [edge('p', 'k0'), edge('k1', 'e')]);
    const xs = (ids: string[]) => ids.map((id) => node(root, id).x);
    const [p, l1, l2] = xs(['p', 'lone1', 'lone2']);
    expect(p).toBeLessThan(l1);
    expect(l1).toBeLessThan(l2);
    const [e, x] = xs(['e', 'x']);
    expect(e).toBeLessThan(x);
  });

  it('a row with no relation at all is centred on the system; an edge between two outside items is not used', () => {
    const root = laidOut(['p'], ['e'], [edge('p', 'e')]);
    const sys = sysOf(root);
    expect(cx(node(root, 'p'))).toBeCloseTo(cx(sys), 6);
    expect(cx(node(root, 'e'))).toBeCloseTo(cx(sys), 6);
  });

  it('an external sits below the system, centred under the container that talks to it (either direction)', () => {
    const root = laidOut([], ['e'], [edge('k0.a', 'e')]);
    const sys = sysOf(root);
    const u = unit(root);
    const e = node(root, 'e');
    expect(cx(e)).toBeCloseTo(cx(node(root, 'k0')), 6);
    const back = laidOut([], ['f'], [edge('f', 'k1')]);
    expect(cx(node(back, 'f'))).toBeCloseTo(cx(node(back, 'k1')), 6);
    expect(e.y).toBeCloseTo(bottom(sys) + OUT_GAP * u, 6);
    expect(e.w).toBeCloseTo(EXT_BOX.w * u, 6);
    expect(e.h).toBeCloseTo(EXT_BOX.h * u, 6);
  });

  it('many externals under one container: the row narrows to the system width, then wraps below; never inside the system', () => {
    const ids = Array.from({ length: 9 }, (_, i) => `e${i}`);
    const root = laidOut([], ids, ids.map((id) => edge('k2', id)));
    const sys = sysOf(root);
    const u = unit(root);
    const items = ids.map((id) => node(root, id));
    const rows = [...new Set(items.map((n) => n.y))].sort((a, b) => a - b);
    expect(rows.length).toBeGreaterThan(1);
    for (const n of items) {
      expect(n.w).toBeGreaterThanOrEqual(OUT_MIN_W * u - EPS);
      expect(n.w).toBeLessThan(EXT_BOX.w * u);
      expect(n.y).toBeGreaterThanOrEqual(bottom(sys) + OUT_GAP * u - EPS);
      expect(n.x).toBeGreaterThanOrEqual(sys.x - EPS);
      expect(right(n)).toBeLessThanOrEqual(right(sys) + EPS);
    }
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) expect(overlap(items[i], items[j])).toBe(false);
    // row 0 is nearest the system; rows are one item height + the gap apart
    expect(rows[1] - rows[0]).toBeCloseTo(EXT_BOX.h * u + OUT_ITEM_GAP * u, 6);
    // a row that fits keeps the full width (3 persons: 3 x 76 + 2 x 20 <= 300); 2 externals (2 x 150 + 20 > 300) narrow to fit
    const three = laidOut(['a', 'b', 'c'], [], []);
    expect(node(three, 'a').w).toBeCloseTo(PERSON_BOX.w * unit(three), 6);
    const two = laidOut([], ['a', 'b'], [edge('k2', 'a'), edge('k2', 'b')]);
    expect(node(two, 'a').w).toBeCloseTo((SLOT.w - OUT_ITEM_GAP) / 2 * unit(two), 6);
    expect(node(two, 'a').y).toBe(node(two, 'b').y);
  });

  it('a row pushed right by overlaps is pushed back so it never passes the system right edge', () => {
    const root = laidOut(['a', 'b', 'c'], [], [edge('a', 'k1'), edge('b', 'k1'), edge('c', 'k1')]);
    const sys = sysOf(root);
    expect(right(node(root, 'c'))).toBeLessThanOrEqual(right(sys) + EPS);
    expect(node(root, 'a').x).toBeLessThan(node(root, 'b').x);
  });

  // p42 (b1230, K Q1 2026-12-09; revises b837): a second 'system' is an OWN system, in the middle row beside ours, never below
  it('a second system among the holder children is an own system: right of ours, top-aligned, never in the row below', () => {
    const root = holder([], []);
    root.children.push(mk('other', 'system'));
    layoutTree(root, { edges: [edge('k0', 'other')] });
    expect(holderSystem(root)!.id).toBe('sys');
    const sys = sysOf(root);
    const other = node(root, 'other');
    expect(other.y).toBe(sys.y);
    expect(other.x).toBeCloseTo(right(sys) + SYS_GAP * unit(root), 9);
  });

  it('EXT-3 (b330): an external that holds containers is a box BESIDE the system, its containers inside it; its bubble is its rect', () => {
    const root = holder([], ['e']);
    const cloud = mk('cloud', 'external', [mk('cloud.db', 'container', [mk('cloud.db.t', 'component')]), mk('cloud.q', 'container')]);
    root.children.push(cloud);
    layoutTree(root, { edges: [edge('k1', 'cloud.db'), edge('k0', 'e')] });
    const sys = sysOf(root);
    const u = unit(root);
    expect(cloud.x).toBeGreaterThanOrEqual(right(sys) + OUT_GAP * u - EPS);   // right of the system ...
    expect(cloud.x).toBeGreaterThanOrEqual(right(node(root, 'e')) + OUT_GAP * u - EPS);   // ... and of the row below
    expect(cloud.y).toBeCloseTo(sys.y, 9);   // top-aligned with the system
    expect(cloud.w).toBeLessThanOrEqual(sys.w + EPS);   // never larger than our system
    expect(cloud.h).toBeLessThanOrEqual(sys.h + EPS);
    expect(cloud.w).toBeGreaterThan(EXT_BOX.w * u);   // larger than a closed external of the row
    expect(cloud.bubble).toEqual({ x: cloud.x, y: cloud.y, w: cloud.w, h: cloud.h });
    expect(cloud.headerH).toBeGreaterThan(0);
    for (const c of all(cloud).slice(1)) {
      expect(c.x).toBeGreaterThanOrEqual(cloud.x - EPS);
      expect(c.y).toBeGreaterThanOrEqual(cloud.y - EPS);
      expect(right(c)).toBeLessThanOrEqual(right(cloud) + EPS);
      expect(bottom(c)).toBeLessThanOrEqual(bottom(cloud) + EPS);
    }
    for (const n of root.children) if (n !== cloud) expect(overlap(n, cloud)).toBe(false);
    expect(right(root)).toBeCloseTo(right(cloud), 9);   // the holder frames it
    // the closed external of the row is placed as before: below the system, centred under k0
    expect(node(root, 'e').y).toBeCloseTo(bottom(sys) + OUT_GAP * u, 9);
  });

  it('EXT-3 (b330): two externals that hold containers stack in the side column in holder order', () => {
    const root = holder([], []);
    const a = mk('a', 'external', [mk('a.x', 'container')]);
    const b = mk('b', 'external', [mk('b.x', 'container'), mk('b.y', 'container')]);
    root.children.push(a, b);
    layoutTree(root, { edges: [] });
    expect(a.x).toBeCloseTo(b.x, 9);
    expect(b.y).toBeCloseTo(bottom(a) + OUT_ITEM_GAP * unit(root), 9);
    expect(overlap(a, b)).toBe(false);
    expect(bottom(root)).toBeCloseTo(Math.max(bottom(sysOf(root)), bottom(b)), 9);
  });

  it('the holder rect is the union of the system and every outside item; nothing overlaps the system', () => {
    const root = laidOut(['p', 'q'], ['e', 'f', 'g'], [edge('p', 'k0'), edge('q', 'k2'), edge('k0', 'e'), edge('k1', 'f')]);
    const items = root.children;
    expect(root.x).toBeCloseTo(Math.min(...items.map((n) => n.x)), 9);
    expect(root.y).toBeCloseTo(Math.min(...items.map((n) => n.y)), 9);
    expect(right(root)).toBeCloseTo(Math.max(...items.map(right)), 9);
    expect(bottom(root)).toBeCloseTo(Math.max(...items.map(bottom)), 9);
    expect(root.headerH).toBeUndefined();
    const sys = sysOf(root);
    for (const n of items) if (n !== sys) expect(overlap(n, sys)).toBe(false);
  });

  it('without edges (applySavedLayout path) every row is centred and nothing throws', () => {
    const root = holder(['p'], ['e']);
    layoutTree(root, { saved: true });
    expect(cx(node(root, 'p'))).toBeCloseTo(cx(sysOf(root)), 6);
    expect(cx(node(root, 'e'))).toBeCloseTo(cx(sysOf(root)), 6);
  });

  it('a root that is not a holder is laid out as before (holderSystem is null)', () => {
    const plain = system();
    expect(holderSystem(plain)).toBeNull();
    expect(holderSystem(mk('__c1__', 'context'))).toBeNull();   // a context with no system child: laid out as a plain root
  });
});

describe('C1 B1 (b831): the system subtree is the same as with no actors (C2/C3 unchanged)', () => {
  it('layoutTree: every rect, bubble, header and scale of the system subtree equals the plain system layout', () => {
    const edges = [edge('k0.a', 'k1.a'), edge('k1.a', 'k2.a'), edge('p', 'k0'), edge('k1', 'e')];
    const withActors = laidOut(['p'], ['e'], edges);
    const alone = system();
    layoutTree(alone, { edges });
    const shape = (n: ViewNode) => all(n).map((c) => ({ id: c.id, x: c.x, y: c.y, w: c.w, h: c.h, bubble: c.bubble, headerH: c.headerH, scale: c.scale }));
    expect(shape(sysOf(withActors))).toEqual(shape(alone));
  });

  const el = (id: string, kind: string, over: Partial<PlanElement> = {}): PlanElement => ({
    id, kind, title: id, description: null, technology: null, links: [], metadata: {}, parent: null,
    source: { file: 'arch.c4', line: 1 }, ...over,
  });
  const rel = (s: string) => {
    const [from, to] = s.split('>');
    return { from, to, label: null, source: { file: 'arch.c4', line: 9 } };
  };
  const link = (fn: string) => [{ raw: `./h.ts#${fn}`, path: 'h.ts', name: fn, lines: null, title: null }];
  const claimComp = (id: string, containerId: string, fn: string) => ({
    id, name: id, containerId, path: 'h.ts', files: [], mode: 'claim' as const,
    claims: [{ kind: 'function' as const, path: 'h.ts', fn, elementId: id, claimIndex: 0 }], source: 'arch.c4', meta: {},
  });
  const snapshot = (): Snapshot => ({
    schemaVersion: 2,
    meta: { tool: 'c4pm@test', repoPath: '/test/repo', repoName: 'app', createdAt: '2026-01-01T00:00:00.000Z', git: null },
    system: { id: 'app', name: 'app' },
    containers: [
      { id: 'web', name: 'Web', path: 'web', tech: 'Node.js', manifest: null },
      { id: 'api', name: 'Api', path: 'api', tech: 'Node.js', manifest: null },
    ],
    components: [claimComp('app.web.handler', 'web', 'on'), claimComp('app.api.store', 'api', 'put')],
    files: [], componentEdges: [{ from: 'app.web.handler', to: 'app.api.store', weight: 3 }], fileEdges: [], externals: [],
    stats: { containers: 2, components: 2, files: 0, codeElements: 0, componentEdges: 1, unresolvedImports: 0 },
  });
  const SYSTEM = [
    el('app', 'system'),
    el('app.web', 'container', { parent: 'app' }),
    el('app.api', 'container', { parent: 'app' }),
    el('app.web.handler', 'component', { parent: 'app.web', links: link('on') }),
    el('app.api.store', 'component', { parent: 'app.api', links: link('put') }),
  ];
  const planOf = (withActors: boolean): Plan => ({
    files: ['arch.c4'],
    elements: withActors ? [el('buyer', 'person'), ...SYSTEM, el('mail', 'external')] : SYSTEM,
    relations: (withActors ? ['app.web.handler>app.api.store', 'buyer>app.web.handler', 'app.api.store>mail'] : ['app.web.handler>app.api.store']).map(rel),
    issues: [],
  });

  it('layoutView on a real model: the system subtree is equal in world units (not only relative), the system at the origin', () => {
    const withActors = layoutView(buildViewModel(snapshot(), 's', planOf(true)));
    const alone = layoutView(buildViewModel(snapshot(), 's', planOf(false)));
    expect(withActors.root.kind).toBe('context');
    expect(alone.root.kind).toBe('system');
    const sys = holderSystem(withActors.root)!;
    const shape = (n: ViewNode) => all(n).map((c) => ({ id: c.id, x: c.x, y: c.y, w: c.w, h: c.h, bubble: c.bubble, headerH: c.headerH, scale: c.scale }));
    expect(shape(sys)).toEqual(shape(alone.root));
    expect(sys.x).toBe(0);
    expect(sys.y).toBe(0);
    // the persons above, the external below, the holder their union
    const buyer = withActors.root.children.find((n) => n.id === 'buyer')!;
    const mail = withActors.root.children.find((n) => n.id === 'mail')!;
    expect(bottom(buyer)).toBeLessThan(sys.y);
    expect(mail.y).toBeGreaterThan(bottom(sys));
    expect(withActors.root.y).toBe(buyer.y);
    expect(bottom(withActors.root)).toBe(bottom(mail));
  });

  it('saved layouts: a saved container slot inside the system still applies; a saved slot on the system or a person is ignored (logged), no autoLayout on them', () => {
    const run = (saved: boolean) => {
      const m = buildViewModel(snapshot(), 's', planOf(true));
      if (saved) {
        const sys = holderSystem(m.root)!;
        sys.savedLayout = { rx: 10, ry: 10, rw: 300, rh: 150 };   // an export from when the context was a laid-out root (B2)
        m.root.children.find((n) => n.id === 'buyer')!.savedLayout = { rx: 5, ry: 5, rw: 300, rh: 150 };
        sys.children[0].savedLayout = { rx: 400, ry: 200, rw: 300, rh: 150 };
      }
      return m;
    };
    const prev = process.env.C4PM_DEBUG;
    process.env.C4PM_DEBUG = 'layout';
    resetLogCache();
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);   // debug lines go to stderr (b745)
    try {
      const plain = layoutView(run(false));
      const saved = layoutView(run(true));
      const lines = spy.mock.calls.map((c) => String(c[0]));
      expect(lines.some((s) => s.startsWith('[layout] root savedLayout ignored') && s.includes('"app"'))).toBe(true);
      expect(lines.some((s) => s.startsWith('[layout] outside savedLayout ignored') && s.includes('"buyer"'))).toBe(true);
      const sysP = holderSystem(plain.root)!;
      const sysS = holderSystem(saved.root)!;
      const moved = sysS.children[0];
      expect({ x: moved.x, y: moved.y }).not.toEqual({ x: sysP.children[0].x, y: sysP.children[0].y });   // the saved slot applied
      expect(moved.autoLayout).toBeDefined();
      expect(sysS.autoLayout).toBeUndefined();
      expect(saved.root.children.find((n) => n.id === 'buyer')!.autoLayout).toBeUndefined();
      expect({ x: sysS.x, y: sysS.y }).toEqual({ x: 0, y: 0 });
    } finally {
      spy.mockRestore();
      if (prev === undefined) delete process.env.C4PM_DEBUG;
      else process.env.C4PM_DEBUG = prev;
      resetLogCache();
    }
  });

  const withBank = (): Plan => {
    const p = planOf(true);
    return {
      ...p,
      elements: [...p.elements, el('bank', 'system', { title: 'Bank' }), el('bank.ledger', 'container', { parent: 'bank', title: 'Ledger' }),
        el('bank.cards', 'container', { parent: 'bank', title: 'Cards' })],
      relations: [...p.relations, rel('app.api.store>bank'), rel('app.web.handler>bank.ledger')],
    };
  };
  const shape = (n: ViewNode) => all(n).map((c) => ({ id: c.id, x: c.x, y: c.y, w: c.w, h: c.h, bubble: c.bubble, headerH: c.headerH, scale: c.scale }));
  /** `n`'s subtree with every rect relative to `n` (x, y minus n's), for "laid out the same, only shifted". */
  const relShape = (n: ViewNode) => all(n).map((c) => ({ id: c.id, x: c.x - n.x, y: c.y - n.y, w: c.w, h: c.h, scale: c.scale }));
  const expectSameShape = (a: ViewNode, b: ViewNode) => {
    const [ra, rb] = [relShape(a), relShape(b)];
    expect(ra.map((r) => r.id)).toEqual(rb.map((r) => r.id));
    ra.forEach((r, i) => (['x', 'y', 'w', 'h', 'scale'] as const).forEach((k) => expect(r[k]).toBeCloseTo(rb[i][k]!, 9)));
  };

  // b837 -> p42 (b1230, K Q1): another plan system (bank) is an OWN system: beside ours, laid out as a root, not squeezed below
  it('another plan system: right of ours, top-aligned, laid out like a root (its containers inside it); our system subtree unchanged', () => {
    const banked = layoutView(buildViewModel(snapshot(), 's', withBank()));
    const plain = layoutView(buildViewModel(snapshot(), 's', planOf(true)));
    expect(banked.root.children.map((n) => n.id)).toEqual(['buyer', 'app', 'bank', 'mail']);
    expect(holderSystems(banked.root).map((n) => n.id)).toEqual(['app', 'bank']);
    const sys = holderSystem(banked.root)!;
    expect(sys.id).toBe('app');
    expect(shape(sys)).toEqual(shape(holderSystem(plain.root)!));
    const bank = node(banked.root, 'bank');
    expect(bank.y).toBe(0);
    expect(bank.x).toBeCloseTo(right(sys) + SYS_GAP * (sys.w / SLOT.w), 9);
    for (const other of banked.root.children) if (other !== bank) expect(overlap(bank, other)).toBe(false);
    // the same layout as the bank laid out alone as a root, only shifted
    const alone = buildViewModel(snapshot(), 's', withBank()).root.children.find((n) => n.id === 'bank')!;
    layoutTree(alone, { saved: true });
    expectSameShape(bank, alone);
    for (const c of all(bank).slice(1)) {
      expect(c.x).toBeGreaterThanOrEqual(bank.x - EPS);
      expect(c.y).toBeGreaterThanOrEqual(bank.y - EPS);
      expect(right(c)).toBeLessThanOrEqual(right(bank) + EPS);
      expect(bottom(c)).toBeLessThanOrEqual(bottom(bank) + EPS);
    }
    const mail = node(banked.root, 'mail');
    expect(mail.y).toBeCloseTo(Math.max(bottom(sys), bottom(bank)) + OUT_GAP * (sys.w / SLOT.w), 9);
    expect(bottom(banked.root)).toBeCloseTo(Math.max(...banked.root.children.map(bottom)), 9);   // the holder still frames them all
  });

  it('p42 saved layouts: a saved container slot inside a second own system applies relative to that system (moves with it)', () => {
    const run = (saved: boolean) => {
      const m = buildViewModel(snapshot(), 's', withBank());
      const bank = m.root.children.find((n) => n.id === 'bank')!;
      // p42 L5b (b1238): a saved slot on the bank itself now moves it (next test); this one saves only the inner container
      if (saved) bank.children[0].savedLayout = { rx: 400, ry: 200, rw: 300, rh: 150 };
      return { m, bank };
    };
    const plain = layoutView(run(false).m);
    const { m, bank } = run(true);
    layoutView(m);
    const ledgerP = node(plain.root, 'bank.ledger');
    const bankP = node(plain.root, 'bank');
    const ledger = bank.children[0];
    expect(ledger.x - bank.x).not.toBeCloseTo(ledgerP.x - bankP.x, 3);   // the saved slot applied
    expect({ x: bank.x, y: bank.y }).toEqual({ x: bankP.x, y: bankP.y });   // the system itself stays in the row
    // p42 L5b: a second own system is a box now (movable): the saved container grew it, so it carries its auto size
    expect(bank.autoLayout).toMatchObject({ rw: bankP.w / bankP.scale!, rh: bankP.h / bankP.scale! });
    expect(ledger.autoLayout).toBeDefined();
    // relative to the system: the same as the bank laid out alone as a root with the same saved slot
    const alone = run(true).bank;
    layoutTree(alone, { saved: true });
    expectSameShape(bank, alone);
  });

  // p42 L5b (b1238, K 2026-12-10): own systems are movable. A saved slot on another own system (holder frame: world units
  // from the C1 origin, scale 1; rx,ry = the SLOT centred on it) moves it; ours stays the anchor at the origin.
  it('p42 L5b: a saved slot on a second own system moves it there (subtree with it), autoLayout set; ours and the outside rules stay', () => {
    const run = (save: { rx: number; ry: number } | null) => {
      const m = buildViewModel(snapshot(), 's', withBank());
      const bank = m.root.children.find((n) => n.id === 'bank')!;
      if (save) bank.savedLayout = { ...save, rw: 1, rh: 1 };   // rw,rh are not read for a system
      return layoutView(m);
    };
    const plain = run(null);
    const moved = run({ rx: 60, ry: 400 });
    const [bankP, bank] = [plain, moved].map((m) => node(m.root, 'bank'));
    expect(cx(bank)).toBeCloseTo(60 + SLOT.w / 2, 9);
    expect(bank.y + bank.h / 2).toBeCloseTo(400 + SLOT.h / 2, 9);
    expectSameShape(bank, bankP);                                                   // only shifted
    expect(bank.autoLayout).toBeDefined();
    expect(bank.autoLayout!.rx).toBeCloseTo(cx(bankP) - SLOT.w / 2, 9);              // the row place, holder frame
    expect(shape(holderSystem(moved.root)!)).toEqual(shape(holderSystem(plain.root)!));   // ours unchanged, at the origin
    expect(holderSystem(moved.root)!.autoLayout).toBeUndefined();
    const sys = holderSystem(moved.root)!;
    const mail = node(moved.root, 'mail');
    expect(mail.y).toBeCloseTo(Math.max(bottom(sys), bottom(bank)) + OUT_GAP * (sys.w / SLOT.w), 9);   // the group is the union
    expect(bottom(moved.root)).toBeCloseTo(Math.max(...moved.root.children.map(bottom)), 9);
  });
});

describe('p42 (b1230): own systems side by side at C1', () => {
  /** sys (ours, 3 containers) + `others` own systems after it; persons and externals around them. */
  const row = (others: ViewNode[], persons: string[] = [], below: string[] = []): ViewNode => {
    const root = holder(persons, below);
    root.children.splice(persons.length + 1, 0, ...others);
    return root;
  };
  const two = (): ViewNode => mk('two', 'system', [mk('t0', 'container', [mk('t0.a', 'component')]), mk('t1', 'container')]);

  it('two systems: ours at the origin exactly as alone, the second SYS_GAP to its right, top-aligned, laid out like a root', () => {
    const root = row([two()]);
    layoutTree(root, { edges: [] });
    const alone = system();
    layoutTree(alone, { edges: [] });
    const sys = sysOf(root);
    expect(all(sys).map((c) => [c.id, c.x, c.y, c.w, c.h, c.scale])).toEqual(all(alone).map((c) => [c.id, c.x, c.y, c.w, c.h, c.scale]));
    const t = node(root, 'two');
    expect(holderSystems(root)).toEqual([sys, t]);
    expect(t.y).toBe(0);
    expect(t.x).toBeCloseTo(right(sys) + SYS_GAP * unit(root), 9);
    const twoAlone = two();
    layoutTree(twoAlone, { edges: [] });
    expect(t.w).toBeCloseTo(twoAlone.w, 9);
    expect(t.h).toBeCloseTo(twoAlone.h, 9);
    expect(node(root, 't0').x - t.x).toBeCloseTo(node(twoAlone, 't0').x, 9);
    expect(t.headerH).toBeGreaterThan(0);   // drawn as an open system, not squeezed like an external
  });

  // p42 L5b (b1238, K 2026-12-10): was "keeps its one-slot size and its bean" (300 x 150, bean centred: drawn lower than
  // the row top, wider than a narrow system of ours); now a closed box BEAN x u at the row top, its bubble its rect
  it('three systems in one row; an empty planned system is a closed box BEAN x u at the row top, not bigger than ours', () => {
    const root = row([two(), mk('three', 'system')]);
    layoutTree(root, { edges: [] });
    const [sys, t, e] = holderSystems(root);
    expect([sys.id, t.id, e.id]).toEqual(['sys', 'two', 'three']);
    const u = unit(root);
    expect(t.x).toBeCloseTo(right(sys) + SYS_GAP * u, 9);
    expect(e.x).toBeCloseTo(right(t) + SYS_GAP * u, 9);
    for (const s of [sys, t, e]) expect(s.y).toBe(0);
    expect(e.w).toBeCloseTo(BEAN.w * u, 9);
    expect(e.h).toBeCloseTo(BEAN.h * u, 9);
    expect(e.w).toBeLessThan(sys.w);
    expect(e.h).toBeLessThan(sys.h);
    expect(e.bubble).toEqual({ x: e.x, y: 0, w: e.w, h: e.h });   // drawn closed (no children): the bubble, top-aligned
    expect(e.headerH).toBeUndefined();
    expect(right(root)).toBeCloseTo(right(e), 9);   // the holder frames the smaller box
  });

  it('an external is centred under the second system\'s container; a person above it; rows from the group top and bottom', () => {
    const root = row([two()], ['p'], ['e']);
    layoutTree(root, { edges: [edge('p', 't1'), edge('t0.a', 'e')] });
    const u = unit(root);
    const t = node(root, 'two');
    const sys = sysOf(root);
    const p = node(root, 'p');
    const e = node(root, 'e');
    expect(cx(p)).toBeCloseTo(cx(node(root, 't1')), 6);
    expect(cx(e)).toBeCloseTo(cx(node(root, 't0')), 6);
    expect(cx(e)).toBeGreaterThan(right(sys));
    expect(bottom(p)).toBeCloseTo(Math.min(sys.y, t.y) - OUT_GAP * u, 9);
    expect(e.y).toBeCloseTo(Math.max(bottom(sys), bottom(t)) + OUT_GAP * u, 9);
    for (const n of [p, e]) for (const s of [sys, t]) expect(overlap(n, s)).toBe(false);
  });

  it('a person related to both systems is centred over the whole row; an unrelated row is centred on the group', () => {
    const root = row([two()], ['both', 'lone'], ['x']);
    layoutTree(root, { edges: [edge('both', 'k0'), edge('both', 't1')] });
    const t = node(root, 'two');
    const sys = sysOf(root);
    expect(cx(node(root, 'both'))).toBeCloseTo((node(root, 'k0').x + right(node(root, 't1'))) / 2, 6);
    expect(cx(node(root, 'x'))).toBeCloseTo((sys.x + right(t)) / 2, 6);
  });

  // p42 L5b (b1238): was "stay within the group" (each row pushed back inside [group left, right(t)]); a row wider than
  // the system it talks to is now centred on that system, so it may pass the group's right edge (the holder grows)
  it('the row width is the group: many externals under the second system, each row centred on it, wider than ours alone', () => {
    const ids = Array.from({ length: 9 }, (_, i) => `e${i}`);
    const root = row([two()], [], ids);
    layoutTree(root, { edges: ids.map((id) => edge('t1', id)) });
    const sys = sysOf(root);
    const t = node(root, 'two');
    const items = ids.map((id) => node(root, id));
    const group = right(t) - sys.x;
    for (const y of new Set(items.map((n) => n.y))) {
      const r = items.filter((n) => n.y === y);
      const [x0, x1] = [Math.min(...r.map((n) => n.x)), Math.max(...r.map(right))];
      expect(x1 - x0).toBeLessThanOrEqual(group + EPS);                 // never wider than the group
      if (x1 - x0 > t.w + EPS) expect((x0 + x1) / 2).toBeCloseTo(cx(t), 6);   // wider than its system: centred on it
    }
    expect(Math.max(...items.map(right))).toBeGreaterThan(right(t));
    expect(Math.min(...items.map((n) => n.x))).toBeGreaterThan(sys.x);
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) expect(overlap(items[i], items[j])).toBe(false);
    expect(right(root)).toBeCloseTo(Math.max(...root.children.map(right)), 9);
    expect(root.x).toBeCloseTo(Math.min(...root.children.map((n) => n.x)), 9);
  });

  it('p42 L5b: 4 externals of a narrow first system spread both sides centred on it, not under the second; the holder grows left', () => {
    const narrow = mk('sys', 'system', Array.from({ length: 4 }, (_, i) => mk(`n${i}`, 'container')));   // 2 x 2: narrower than 2 wide
    const wide = mk('wide', 'system', Array.from({ length: 6 }, (_, i) => mk(`w${i}`, 'container')));
    const ids = ['a', 'b', 'c', 'd'];
    const root = mk('__c1__', 'context', [narrow, wide, ...ids.map((id) => mk(id, 'external'))]);
    layoutTree(root, { edges: ids.map((id, i) => edge(`n${i % 2}`, id)) });
    const items = ids.map((id) => node(root, id));
    const [x0, x1] = [Math.min(...items.map((n) => n.x)), Math.max(...items.map(right))];
    expect(x1 - x0).toBeGreaterThan(narrow.w);                          // the row is wider than its system
    expect((x0 + x1) / 2).toBeCloseTo(cx(narrow), 6);                    // centred on it: both sides
    expect(x0).toBeLessThan(narrow.x);                                    // left of the group's x
    expect(root.x).toBeCloseTo(x0, 9);                                    // the holder grows to fit
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) expect(overlap(items[i], items[j])).toBe(false);
    expect(new Set(items.map((n) => n.y)).size).toBe(1);
  });

  it('p42 L5b: a saved slot moves the second system; the third keeps its row place; its external follows it; ours is the anchor', () => {
    const build = (saved: boolean) => {
      const root = row([two(), mk('three', 'system')], [], ['e']);
      if (saved) {
        node(root, 'two').savedLayout = { rx: -100, ry: 300, rw: 1, rh: 1 };
        node(root, 'sys').savedLayout = { rx: 500, ry: 500, rw: 1, rh: 1 };   // ours: ignored (the anchor)
      }
      layoutTree(root, { saved: true, edges: [edge('t0.a', 'e')] });
      return root;
    };
    const [plain, moved] = [build(false), build(true)];
    const t = node(moved, 'two');
    expect(cx(t)).toBeCloseTo(-100 + SLOT.w / 2, 9);
    expect(t.y + t.h / 2).toBeCloseTo(300 + SLOT.h / 2, 9);
    expect(node(moved, 't0').x - t.x).toBeCloseTo(node(plain, 't0').x - node(plain, 'two').x, 9);
    expect(node(moved, 'sys')).toMatchObject({ x: 0, y: 0 });
    const [e3, p3] = [node(moved, 'three'), node(plain, 'three')];
    expect({ x: e3.x, y: e3.y, w: e3.w, h: e3.h }).toEqual({ x: p3.x, y: p3.y, w: p3.w, h: p3.h });
    const e = node(moved, 'e');
    expect(cx(e)).toBeCloseTo(cx(node(moved, 't0')), 6);                       // follows the moved system
    expect(e.y).toBeCloseTo(bottom(t) + OUT_GAP * unit(moved), 9);              // below the group (the moved one is lowest)
    expect(moved.x).toBeCloseTo(Math.min(...moved.children.map((n) => n.x)), 9);
  });

  it('one system: every holder child keeps today\'s rect (numbers measured before p42, with EXT-3 b330 from origin 8074655a)', () => {
    const root = mk('__c1__', 'context', [mk('p', 'person'), mk('q', 'person'), system(), mk('e', 'external'), mk('f', 'external'),
      mk('cloud', 'external', [mk('cloud.db', 'container')])]);
    layoutTree(root, { edges: [edge('p', 'k0'), edge('q', 'k2'), edge('k0', 'e'), edge('k1', 'f'), edge('k2', 'cloud.db')] });
    // EXT-3 (b330): `cloud` (an external that holds a container) is its own box beside the system, top-aligned with it.
    const today: Record<string, number[]> = {
      __c1__: [0, -73.51485148514851, 482.1528806423949, 293.76237623762376],
      p: [35.79207920792078, -73.51485148514851, 62.07920792079207, 49.009900990099005],
      q: [114.2079207920792, -73.51485148514851, 62.07920792079207, 49.009900990099005],
      e: [0, 174.5049504950495, 114.35643564356435, 45.74257425742574],
      f: [130.69306930693068, 174.5049504950495, 114.35643564356435, 45.74257425742574],
      cloud: [269.55445544554453, 0, 212.59842519685037, 150],
      'cloud.db': [287.2709908786154, 43.7007874015748, 177.16535433070865, 88.58267716535433],
    };
    for (const [id, r] of Object.entries(today)) {
      const n = node(root, id);
      [n.x, n.y, n.w, n.h].forEach((v, i) => expect(v).toBeCloseTo(r[i], 9));
    }
    expect(sysOf(root)).toMatchObject({ x: 0, y: 0 });
  });
  it('EXT-3 (b330) with p42: an external that holds containers sits beside the row of own systems, top-aligned; persons above, plain externals below', () => {
    const root = mk('__c1__', 'context', [mk('p', 'person'), system(), mk('two', 'system', [mk('t0', 'container')]), mk('e', 'external'),
      mk('cloud', 'external', [mk('cloud.db', 'container')])]);
    layoutTree(root, { edges: [edge('p', 'k0'), edge('k0', 'e'), edge('t0', 'cloud.db')] });
    const [sys, two, cloud, e, p] = ['sys', 'two', 'cloud', 'e', 'p'].map((id) => node(root, id));
    const u = unit(root);
    expect(holderSystems(root).map((n) => n.id)).toEqual(['sys', 'two']);
    expect(two.x).toBeGreaterThanOrEqual(right(sys) - EPS);                      // the row: two right of ours
    expect(two.y).toBeCloseTo(sys.y, 9);
    const groupRight = Math.max(right(sys), right(two));
    expect(cloud.x).toBeGreaterThanOrEqual(groupRight + OUT_GAP * u - EPS);       // beside the whole row, not squeezed under it
    expect(cloud.y).toBeCloseTo(sys.y, 9);                                       // top-aligned with the row
    expect(cloud.w).toBeLessThanOrEqual(sys.w + EPS);                            // never larger than our system
    const db = node(root, 'cloud.db');
    expect(db.x).toBeGreaterThanOrEqual(cloud.x - EPS);
    expect(right(db)).toBeLessThanOrEqual(right(cloud) + EPS);
    expect(bottom(p)).toBeLessThanOrEqual(sys.y + EPS);                          // persons above
    expect(e.y).toBeGreaterThanOrEqual(Math.max(bottom(sys), bottom(two)) - EPS); // plain externals below
    const top = root.children;
    for (let i = 0; i < top.length; i++) for (let j = i + 1; j < top.length; j++) expect(overlap(top[i], top[j])).toBe(false);
    expect(root.x + root.w).toBeCloseTo(Math.max(...top.map(right)), 9);
  });
});
