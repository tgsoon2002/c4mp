import { buildViewModel } from '../src/view/model';
import { Plan, Container, ViewNode } from '../src/types';
import { findNode, fn, outline, planFrom, snapshotFor } from './helpers/viewModelBuild';

// P14-T5b: plan `root_files` (technology 'Unknown') + scanned `_root` fallback are one map box.

function c4Text(rootTech: string): string {
  return [
    'model {',
    "  repo_copy = system 'Repo' {",
    `    root_files = container 'Root' {`,
    `      technology '${rootTech}'`,
    "      scripts = component 'Scripts' {",
    '        link ../scripts/run.ts#runAll',
    '      }',
    '    }',
    '  }',
    '}',
  ].join('\n');
}

const scan = (plan: Plan, containers: Container[]) => snapshotFor(plan, {
  meta: { repoPath: '/test/lts', repoName: 'Lts' }, containers, outlines: [outline('scripts/run.ts', [fn('runAll', 1, 5)])],
});

const ROOT: Container = { id: '_root', name: 'Lts (loose files)', path: '.', tech: 'Unknown', manifest: null } as unknown as Container;
const WEB: Container = { id: 'web', name: 'Web', path: 'web', tech: 'Node.js', manifest: 'package.json' };

function containers(m: { root: ViewNode }): ViewNode[] {
  return m.root.children.filter((c) => c.kind === 'container');
}

describe('plan root_files + scanned _root merge (P14-T5b)', () => {
  it('(a) technology Unknown: one container node with the plan id and origin both', () => {
    const plan = planFrom(c4Text('Unknown'));
    const m = buildViewModel(scan(plan, [ROOT]), 's', plan);
    const cs = containers(m);
    expect(cs.map((c) => c.id)).toEqual(['repo_copy.root_files']);
    expect(cs[0].name).toBe('Root');
    expect(cs[0].origin?.kind).toBe('both');
    expect(m.root.children.some((c) => c.id === '_root')).toBe(false);
  });

  it('(b) technology Node.js: the scanned _root holds no code, so only the plan container is drawn (Phase 34 F1)', () => {
    const plan = planFrom(c4Text('Node.js'));
    const m = buildViewModel(scan(plan, [ROOT]), 's', plan);
    expect(containers(m).map((c) => c.id).sort()).toEqual(['repo_copy.root_files']);
  });

  it('(c) no scanned _root: plan root_files stays a plan-only node; a scanned container with no code is not drawn (Phase 34 F1)', () => {
    const plan = planFrom(c4Text('Unknown'));
    const m = buildViewModel(scan(plan, [WEB]), 's', plan);
    expect(containers(m).map((c) => c.id).sort()).toEqual(['repo_copy.root_files']);
    expect(findNode(m.root, 'repo_copy.root_files')!.origin?.kind).toBe('plan');
  });

  it('(d) components of the plan container still sit under the merged node', () => {
    const plan = planFrom(c4Text('Unknown'));
    const m = buildViewModel(scan(plan, [ROOT]), 's', plan);
    const merged = findNode(m.root, 'repo_copy.root_files')!;
    expect(merged.children.map((c) => c.id)).toEqual(['repo_copy.root_files.scripts']);
  });

  it('(e) the Snapshot still contains the container with id _root', () => {
    const plan = planFrom(c4Text('Unknown'));
    const snap = scan(plan, [ROOT]);
    buildViewModel(snap, 's', plan);
    expect(snap.containers.some((c) => c.id === '_root')).toBe(true);
  });
});

