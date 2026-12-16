import * as path from 'path';
import { runSnapshot } from '../src/pipeline';
import { parsePlan } from '../src/plan/parser';
import { checkPlan } from '../src/c4/check';
import { isUnderExternal } from '../src/plan/kinds';
import { planById } from '../src/plan/layers';
import { attachTests } from '../src/c4/testAttach';
import { extractClaims, resolveOwnership } from '../src/c4/ownership';
import type { Plan, PlanFinding } from '../src/types';

// b329 EXT-2b (K6): the check decides needs-code by ancestry. Fixture: an app (shop: web, api with orders and reports,
// mailer) plus an outside cloud provider (external `cloud`) with five services: storage, cdn, db (with a component and a
// planned function), dns, mail (with a test to write). The shop's elements keep their findings; the cloud's get none.
const ROOT = path.join(__dirname, 'fixtures/external-cloud');
const STATUS_RULES = ['missing-code', 'planned-not-built', 'plan-unmatched', 'no-tests', 'stub-in-done', 'late', 'planned-but-built', 'planned-built-update-status', 'missing-signature'];

let plan: Plan;
let findings: PlanFinding[];
beforeAll(() => {
  plan = parsePlan(ROOT, ['plan.c4']);
  const snapshot = runSnapshot({ repo: ROOT, write: false, quiet: true, plan });
  findings = checkPlan(plan, snapshot, ROOT, { sprint: 'S9', tests: { noTests: true } });
});

const statusFindings = (f: PlanFinding[]) => f.filter(x => STATUS_RULES.includes(x.rule)).map(x => `${x.rule} ${x.id}`);

describe('isUnderExternal', () => {
  it.each([
    ['cloud.storage', true], ['cloud.db', true], ['cloud.db.replica', true], ['cloud.db.replica.failover', true],
    ['cloud', false], ['shop', false], ['shop.api', false], ['shop.api.orders.refund', false], ['nope', false],
  ])('%s -> %s', (id, under) => {
    expect(isUnderExternal(id as string, planById(plan))).toBe(under);
  });

  it('a parent cycle stops', () => {
    const byId = new Map([['a', { kind: 'container', parent: 'b' }], ['b', { kind: 'component', parent: 'a' }]]);
    expect(isUnderExternal('a', byId)).toBe(false);
  });
});

describe('check: an external subtree gets no needs-code, planned or unmatched finding (b329)', () => {
  it('the shop still gets its own: missing-code, planned-not-built, plan-unmatched', () => {
    expect(statusFindings(findings)).toEqual([
      'missing-code shop.api.reports',
      'missing-code shop.mailer',
      'plan-unmatched shop.api.orders',
      'planned-not-built shop.api.orders.refund',
      'planned-not-built shop.api.reports',
    ]);
  });

  it('no status finding names a cloud service', () => {
    expect(statusFindings(findings).filter(s => s.includes(' cloud'))).toEqual([]);
  });

  it('plan-unmatched counts the shop component only', () => {
    const f = findings.find(x => x.rule === 'plan-unmatched');
    expect(f?.message).toBe('2 plan components match no scanned node (link a folder the scan finds): shop.api.orders, shop.api.reports');
  });

  it('without the external the same services get the findings (the ancestry is the cause)', () => {
    const asOurs: Plan = { ...plan, elements: plan.elements.map(e => (e.id === 'cloud' ? { ...e, kind: 'system' } : e)) };
    const snapshot = runSnapshot({ repo: ROOT, write: false, quiet: true, plan: asOurs });
    const ours = statusFindings(checkPlan(asOurs, snapshot, ROOT)).filter(s => s.includes(' cloud'));
    expect(ours).toEqual(expect.arrayContaining([
      'missing-code cloud.storage', 'missing-code cloud.cdn', 'missing-code cloud.db', 'missing-code cloud.mail',
      'missing-code cloud.db.replica', 'planned-not-built cloud.db.replica.failover', 'planned-not-built cloud.mail',
    ]));
    expect(checkPlan(asOurs, snapshot, ROOT).find(x => x.rule === 'plan-unmatched')?.message).toContain('cloud.db.replica');
  });
});

describe('test tree: a container an external holds hangs under the external (b663)', () => {
  it('cloud.db is under cloud (an external root beside the system), the shop containers under the system', () => {
    const claimPlan = parsePlan(ROOT, ['claim/claim.c4']);
    const snapshot = runSnapshot({ repo: ROOT, write: false, quiet: true, plan: claimPlan, collectCalls: 'tests' });
    const ownership = resolveOwnership(extractClaims(claimPlan), snapshot.files, snapshot.fileEdges);
    const { tree } = attachTests({ snapshot, plan: claimPlan, ownership, tests: undefined });
    expect(snapshot.components.find(c => c.id === 'cloud.db.replica')?.containerId).toBe('cloud.db');
    expect([tree.parentOf('cloud.db'), tree.kindOf('cloud.db'), tree.kindOf('cloud'), tree.parentOf('cloud')]).toEqual(['cloud', 'container', 'external', null]);
    expect(tree.parentOf('cloud.db.replica')).toBe('cloud.db');
    expect(tree.childrenOf(tree.systemId)).not.toContain('cloud.db');
    expect(tree.kindOf(tree.parentOf('shop.api.orders')!)).toBe('container');
    expect(tree.parentOf(tree.parentOf('shop.api.orders')!)).toBe(tree.systemId);
  });
});
