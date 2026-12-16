import { buildViewModel } from '../src/view/model';
import { mapNodeToElement } from '../src/c4/applyLayout';
import type { ViewNode } from '../src/types';
import { planFrom, snapshotFor, container, fn, outline, allNodes } from './helpers/viewModelBuild';

// b27: the system fqn equals the container's scan id ('files-demo'), so a node id lookup matches the system first.
const SYSTEM_UID = '2035e9a9-0000-4000-8000-000000000001';
const CONTAINER_UID = '272fa911-0000-4000-8000-000000000002';
const C4_TEXT = [
  'model {',
  "  files-demo = system 'Files Demo' {",
  '    metadata {',
  `      uid '${SYSTEM_UID}'`,
  "      status 'live'",
  '    }',
  "    files-demo = container 'Files Demo' {",
  '      metadata {',
  `        uid '${CONTAINER_UID}'`,
  "        status 'wip'",
  '      }',
  "      core = component 'Core' {",
  '        link src/util.ts#formatDate',
  '      }',
  '    }',
  '  }',
  '}',
].join('\n');

const findKind = (root: ViewNode, kind: string) => allNodes(root).find((n) => n.kind === kind);

describe('container node keeps its own plan element when the system shares its id (b27)', () => {
  const plan = planFrom(C4_TEXT, 'arch.c4');

  it('mapNodeToElement with a kind picks the element of that kind', () => {
    const idOf = (kind?: string) => {
      const m = mapNodeToElement(plan, 'files-demo', kind);
      return 'element' in m ? m.element.id : m.reason;
    };
    expect(idOf('system')).toBe('files-demo');
    expect(idOf('container')).toBe('files-demo.files-demo');
    expect(idOf()).toBe('files-demo'); // no kind: unchanged
  });

  it('claim-mode view model: container and system get their own uid and meta', () => {
    const snap = snapshotFor(plan, {
      meta: { repoName: 'files-demo' }, containers: [container('files-demo', 'files-demo')],
      outlines: [outline('src/util.ts', [fn('formatDate', 1, 5)], 10)],
    });
    const model = buildViewModel(snap, 's', plan);
    const sys = findKind(model.root, 'system')!;
    const con = findKind(model.root, 'container')!;
    expect(sys.uid).toBe(SYSTEM_UID);
    expect(con.uid).toBe(CONTAINER_UID);
    expect(con.uid).not.toBe(sys.uid);
    expect(con.meta?.status).toBe('wip');
    expect(sys.meta?.status).toBe('live');
  });
});
