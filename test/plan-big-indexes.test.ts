import { parsePlanTexts } from '../src/plan/parser';
import { declaredOrder, layerIndex, subregionsByParent, subregionsOf } from '../src/plan/layers';
import { mapNodeToElement, nodeElementIndex } from '../src/c4/applyLayout';
import { toId } from '../src/names';
import { planContainersNamedBy, ScannedContainerIndex, scannedContainerFor } from '../src/plan/standIn';
import type { Plan, PlanElement } from '../src/types';

// b1187: the lookups that replaced per-element scans in check and view (big plans grew faster than linear).
// Each must answer exactly what the scan it replaced answered.

const PLAN = [
  "model {",
  "  shop = system 'Shop' {",
  "    api = container 'Api' {",
  "      lower = subregion 'Lower' {",
  "        b = component 'B'",
  "      }",
  "      upper = subregion 'Upper' {",
  "        a = component 'A'",
  "      }",
  "    }",
  "    web = container 'Web'",
  "    db = container 'Db'",
  "  }",
  "  pay = system 'Pay Hub' {",
  "    web = container 'Web 2'",
  "  }",
  "}",
].join('\n');
// a second file, read first: its subregion of shop.api sorts above the ones in a.c4 (file order, then line)
const PLAN2 = [
  "extend shop.api {",
  "  top = subregion 'Top' {",
  "    c = component 'C'",
  "  }",
  "}",
].join('\n');

const plan: Plan = parsePlanTexts('/repo', new Map([['0.c4', PLAN2], ['a.c4', PLAN]]));

// the scans the lookups replaced (before b1187)
const scanSubregions = (p: Plan, fqn: string): PlanElement[] =>
  p.elements.filter((e) => e.kind === 'subregion' && e.parent === fqn).sort(declaredOrder(p));

describe('b1187 subregionsByParent', () => {
  it('groups every subregion under its parent, in plan.elements order', () => {
    const groups = subregionsByParent(plan);
    expect([...groups.keys()]).toEqual(['shop.api']);
    expect(groups.get('shop.api')!.map((e) => e.id)).toEqual(
      plan.elements.filter((e) => e.kind === 'subregion').map((e) => e.id),
    );
  });

  it('subregionsOf with and without the groups equals the old scan, in declaration order', () => {
    const groups = subregionsByParent(plan);
    for (const c of ['shop.api', 'shop.web', 'pay.web', 'nope']) {
      const want = scanSubregions(plan, c).map((e) => e.id);
      expect(subregionsOf(plan, c).map((e) => e.id)).toEqual(want);
      expect(subregionsOf(plan, c, groups).map((e) => e.id)).toEqual(want);
    }
    expect(subregionsOf(plan, 'shop.api').map((e) => e.id)).toEqual(['shop.api.top', 'shop.api.lower', 'shop.api.upper']);
  });

  it('subregionsOf returns a fresh array: sorting or changing it leaves the groups alone', () => {
    const groups = subregionsByParent(plan);
    subregionsOf(plan, 'shop.api', groups).reverse();
    expect(subregionsOf(plan, 'shop.api', groups).map((e) => e.id)).toEqual(['shop.api.top', 'shop.api.lower', 'shop.api.upper']);
  });

  it('layerIndex ranks components by their subregion in the stack', () => {
    const idx = layerIndex(plan);
    expect(idx.stacks.get('shop.api')!.map((e) => e.id)).toEqual(['shop.api.top', 'shop.api.lower', 'shop.api.upper']);
    expect(['shop.api.top.c', 'shop.api.lower.b', 'shop.api.upper.a'].map((id) => idx.place(id)?.rank)).toEqual([0, 1, 2]);
  });
});

describe('b1187 nodeElementIndex (mapNodeToElement lookups)', () => {
  // the scan mapNodeToElement did before b1187, for the exact and system steps
  const scanExact = (p: Plan, id: string, kind?: string) => p.elements.find((e) => e.id === id && (!kind || e.kind === kind));
  const scanSystems = (p: Plan, id: string) => p.elements.filter((e) => e.kind === 'system' && (toId(e.id) === id || toId(e.title) === id));

  it('byId, containersByLocalId and systemsByKey hold what the scans found, in plan order', () => {
    const idx = nodeElementIndex(plan);
    for (const e of plan.elements) expect(idx.byId.get(e.id)![0]).toBe(scanExact(plan, e.id));
    expect(idx.containersByLocalId.get('web')!.map((e) => e.id)).toEqual(['pay.web', 'shop.web']);
    expect(idx.containers.map((e) => e.id)).toEqual(plan.elements.filter((e) => e.kind === 'container').map((e) => e.id));
    for (const key of ['shop', 'pay', 'pay-hub', 'nope']) {
      expect((idx.systemsByKey().get(key) ?? []).map((e) => e.id)).toEqual(scanSystems(plan, key).map((e) => e.id));
    }
  });

  it('mapNodeToElement answers as before: exact (with kind), local id, ambiguous, system by title, none', () => {
    const idOf = (id: string, kind?: string) => {
      const m = mapNodeToElement(plan, id, kind);
      return 'element' in m ? m.element.id : `reason:${m.reason}`;
    };
    expect(idOf('shop.api', 'container')).toBe('shop.api');
    expect(idOf('shop.api', 'component')).toMatch(/^reason:no plan element/);
    expect(idOf('db', 'container')).toBe('shop.db');
    expect(idOf('web', 'container')).toBe('reason:ambiguous: pay.web, shop.web all have local id "web"');
    expect(idOf('pay-hub', 'system')).toBe('pay');
    expect(idOf('shop')).toBe('shop');
    expect(idOf('missing')).toMatch(/^reason:no plan element/);
  });

  it('is cached per elements array and rebuilt when its length changes', () => {
    const p: Plan = parsePlanTexts('/repo', new Map([['a.c4', PLAN]]));
    const first = nodeElementIndex(p);
    expect(nodeElementIndex(p)).toBe(first);
    const extra: PlanElement = { ...p.elements.find((e) => e.id === 'shop.db')!, id: 'shop.cache', title: 'Cache' };
    p.elements.push(extra);
    expect(nodeElementIndex(p)).not.toBe(first);
    const m = mapNodeToElement(p, 'cache', 'container');
    expect('element' in m && m.element.id).toBe('shop.cache');
  });
});

describe('b1206 ScannedContainerIndex (claim-mode container match)', () => {
  // ids that hit every step of the one rule: exact, localId, generated c4Id (one, several, '_root', leading digit), none
  const POOL = ['api', 'app.api', 'helix-core', 'helix_core', 'helix.core', 'a-b', 'a.b', 'a_b', '_root', 'root_files', '9lives', 'c_9lives', 'web', 'x'];
  const FQNS = ['app.api', 'app.web', 'app.helix_core', 'helix.helix_core', 'app.root_files', 'app.a_b', 'app.c_9lives', 'x', 'app.x', 'app.nope', 'nope', 'shop.tauri'];
  let seed = 1206;
  const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const pick = (k: number) => Array.from({ length: k }, () => POOL[rand(POOL.length)]);

  it('find equals scannedContainerFor over the same ids (with and without byLink, duplicates included)', () => {
    for (let round = 0; round < 300; round++) {
      const ids = pick(rand(8));
      const byLink = new Map(FQNS.filter(() => rand(3) === 0).map((f) => [f, POOL[rand(POOL.length)]] as [string, string]));
      const index = new ScannedContainerIndex(ids);
      for (const fqn of FQNS) {
        expect([fqn, ids, index.find(fqn)]).toEqual([fqn, ids, scannedContainerFor(fqn, ids)]);
        expect([fqn, ids, index.find(fqn, byLink)]).toEqual([fqn, ids, scannedContainerFor(fqn, ids, byLink)]);
      }
    }
  });

  it('kept in step with a Map (add, delete, re-add) it answers as scannedContainerFor over the map keys', () => {
    for (let round = 0; round < 100; round++) {
      const keys = new Map<string, true>();
      const index = new ScannedContainerIndex();
      for (let step = 0; step < 20; step++) {
        const id = POOL[rand(POOL.length)];
        if (rand(3) === 0) { if (keys.delete(id)) index.delete(id); }
        else if (!keys.has(id)) { keys.set(id, true); index.add(id); }
        for (const fqn of FQNS) expect(index.find(fqn)).toBe(scannedContainerFor(fqn, keys.keys()));
      }
    }
  });

  it('planContainersNamedBy equals the scan mapNodeToElement did (scannedContainerFor per plan container)', () => {
    const p: Plan = parsePlanTexts('/repo', new Map([['a.c4', [
      'model {',
      "  a = system 'A' {",
      "    helix_core = container 'H'",
      "    web = container 'W'",
      "    root_files = container 'R'",
      "    c_9lives = container 'N'",
      "    a_b = container 'AB'",
      '  }',
      "  b = system 'B' {",
      "    web = container 'W2'",
      "    helix_core = container 'H2'",
      '  }',
      '}',
    ].join('\n')]]));
    const idx = nodeElementIndex(p);
    for (const id of [...POOL, 'a.web', 'b.helix_core', 'a', 'b', 'nope']) {
      const scan = idx.containers.filter((e) => scannedContainerFor(e.id, [id]) !== null).map((e) => e.id);
      expect([id, planContainersNamedBy(id, idx.byId, idx.containersByLocalId, idx.containers).map((e) => e.id)]).toEqual([id, scan]);
    }
    expect(planContainersNamedBy('helix-core', idx.byId, idx.containersByLocalId, idx.containers).map((e) => e.id)).toEqual(['a.helix_core', 'b.helix_core']);
  });
});
