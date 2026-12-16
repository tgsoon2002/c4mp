import { buildViewModel } from '../src/view/model';
import { Plan, ViewNode } from '../src/types';
import { allNodes, findNode, fn, outline, planFrom, snapshotFor } from './helpers/viewModelBuild';

// P14-T8: ViewNode.uid copied from the plan element's `uid` metadata (optional, ids untouched).
const UID_SYS = '00000000-0000-4000-8000-000000000001';
const UID_WEB = '00000000-0000-4000-8000-000000000002';
const UID_AUTH = '00000000-0000-4000-8000-000000000003';

function c4Text(withUid: boolean, withLinks: boolean): string {
  const meta = (u: string): string[] => (withUid ? [`metadata { uid '${u}' }`] : []);
  return [
    'model {',
    "  app = system 'Claim App' {",
    ...meta(UID_SYS),
    "    web = container 'Web' {",
    ...meta(UID_WEB),
    "      auth = component 'Auth' {",
    ...meta(UID_AUTH),
    ...(withLinks ? ['        link ../src/util.ts#formatDate'] : []),
    '      }',
    '    }',
    '  }',
    '}',
  ].join('\n');
}

// Folder mode (no #fn links): a folder component must own the file; its id is a folder id, not a plan fqn.
const scan = (plan: Plan) => snapshotFor(plan, {
  outlines: [outline('src/util.ts', [fn('formatDate', 1, 5)])],
  components: plan.elements.some((e) => e.kind === 'component' && e.links?.length) ? [] : [{ id: 'web/src', name: 'Src', containerId: 'web', path: 'src', files: ['src/util.ts'] }],
});
const strip = (nodes: ViewNode[]) => nodes.map(({ uid: _u, ...rest }) => rest);

describe('ViewNode.uid (P14-T8)', () => {
  const plan = planFrom(c4Text(true, true));
  const model = buildViewModel(scan(plan), 's', plan);

  it('claim mode: system, container, component carry the plan uid', () => {
    expect(model.root.uid).toBe(UID_SYS);
    expect(findNode(model.root, 'web')!.uid).toBe(UID_WEB);
    expect(findNode(model.root, 'app.web.auth')!.uid).toBe(UID_AUTH);
  });

  it('slice, file and function nodes have no uid', () => {
    const others = allNodes(model.root).filter((n) => !['system', 'container', 'component'].includes(n.kind));
    expect(others.length).toBeGreaterThan(0);
    for (const n of others) expect('uid' in n).toBe(false);
  });

  it('plan without uids: model equals the one with uids once uid is stripped; no node has key uid', () => {
    const planNo = planFrom(c4Text(false, true));
    const modelNo = buildViewModel(scan(planNo), 's', planNo);
    expect(allNodes(modelNo.root).some((n) => 'uid' in n)).toBe(false);
    expect(strip(allNodes(model.root)).map((n) => ({ ...n, children: undefined, planBlock: undefined, origin: undefined }))).toEqual(
      strip(allNodes(modelNo.root)).map((n) => ({ ...n, children: undefined, planBlock: undefined, origin: undefined }))
    );
  });

  it('ambiguous container local id: no uid, no throw', () => {
    const text = [
      'model {',
      "  a = system 'A' {",
      "    web = container 'Web' {",
      `      metadata { uid '${UID_WEB}' }`,
      '    }',
      '  }',
      "  b = system 'B' {",
      "    web = container 'Web' {",
      `      metadata { uid '${UID_AUTH}' }`,
      '    }',
      '  }',
      '}',
    ].join('\n');
    const p = planFrom(text);
    let m: ReturnType<typeof buildViewModel> | undefined;
    expect(() => { m = buildViewModel(scan(p), 's', p); }).not.toThrow();
    expect(findNode(m!.root, 'web')!.uid).toBeUndefined();
  });

  it('folder-mode plan (no #fn links) with uids: system and container nodes get uid', () => {
    const p = planFrom(c4Text(true, false));
    const m = buildViewModel(scan(p), 's', p);
    expect(m.root.uid).toBe(UID_SYS);
    expect(findNode(m.root, 'web')!.uid).toBe(UID_WEB);
  });
});
