import * as fs from 'fs';
import * as path from 'path';
import { buildView } from '../src/page/html';
import { generatePlan } from '../src/services/planGenerate';
import { runCheck } from '../src/query/check';
import { mapNodeToElement } from '../src/c4/applyLayout';
import { containerLinkMatches, scannedContainerFor } from '../src/plan/standIn';
import { requireProject } from '../src/outputs';
import { INTERNAL_DIR } from '../src/paths';
import { parsePlanTexts } from '../src/plan/parser';
import type { ViewNode } from '../src/types';
import { allNodes } from './helpers/viewModelBuild';
import { tmpDir, makeTree } from './helpers/tmp';
import { gitInit, gitCommit } from './helpers/gitRepo';

// b1174: after `plan generate` the plan's containers are the scanned ones. Generate writes c4Id(folder id)
// ('core-lib' -> core_lib, '_root' -> root_files); the one container rule (scannedContainerFor) matches that id, so the
// map draws N containers, not N scanned + N 'planned (no code yet)' twins.

const containersOf = (repo: string): ViewNode[] => allNodes(buildView({ repo }).model.root).filter((n) => n.kind === 'container');

/** Folder mode: no git, a .c4mp anchor (as after `c4mp init`); two hyphenated packages and a loose root file (_root). */
function folderRepo(): string {
  const root = tmpDir('c4mp-b1174-folder-');
  fs.mkdirSync(path.join(root, INTERNAL_DIR));
  return makeTree(root, {
    'core-lib/package.json': JSON.stringify({ name: 'core-lib' }),
    'core-lib/src/users.ts': 'export function getUser(id: number): number { return id; }\n',
    'web-app/package.json': JSON.stringify({ name: 'web-app' }),
    'web-app/src/page.ts': "import { getUser } from '../../core-lib/src/users';\nexport function show(): number { return getUser(1); }\n",
    'tool.ts': 'export function tool(): number { return 1; }\n',
  });
}

/** A git repo whose one container is named after its hyphenated package (the ladder's 'Stress Fixture'). */
function gitRepo(): string {
  const root = gitInit(tmpDir('c4mp-b1174-git-'));
  makeTree(root, {
    'package.json': JSON.stringify({ name: 'stress-fixture' }),
    'src/alpha/a.ts': 'export const a = 1;\n',
    'src/beta/b.ts': "import { a } from '../alpha/a';\nexport const b = a + 1;\n",
  });
  gitCommit(root, 'init');
  return root;
}

describe('b1174: plan generate containers merge with the scanned ones', () => {
  for (const [name, make] of [['folder mode', folderRepo], ['git repo', gitRepo]] as const) {
    it(`${name}: N containers before and after plan generate, none plan-only; the generated uid reaches the node`, () => {
      const repo = make();
      const before = containersOf(repo);
      expect(before.length).toBeGreaterThan(0);
      expect(before.some((c) => /[-]|^_root$/.test(c.id))).toBe(true);   // an id generate rewrites (c4Id)

      generatePlan(repo, {});
      const after = containersOf(repo);
      expect(after.map((c) => c.id).sort()).toEqual(before.map((c) => c.id).sort());
      expect(after.filter((c) => c.planOnly)).toEqual([]);
      expect(after.every((c) => c.origin?.kind !== 'plan')).toBe(true);
      expect(after.every((c) => typeof c.uid === 'string' && c.uid !== '')).toBe(true);
      expect(allNodes(buildView({ repo }).model.root).filter((n) => n.planOnly)).toEqual([]);

      // a second run changes nothing
      generatePlan(repo, {});
      expect(containersOf(repo).map((c) => c.id).sort()).toEqual(before.map((c) => c.id).sort());
    });
  }

  it('folder mode: check finds no plan-unmatched component after plan generate', () => {
    const repo = folderRepo();
    generatePlan(repo, {});
    const findings = runCheck(repo, {}, {})!.findings;
    expect(findings.filter((f) => f.rule === 'plan-unmatched')).toEqual([]);
  });
});

describe('scannedContainerFor (the one container rule)', () => {
  it('exact id, else localId, else the one id whose c4Id is the localId', () => {
    expect(scannedContainerFor('app.api', ['app.api', 'api'])).toBe('app.api');
    expect(scannedContainerFor('app.api', ['x', 'api'])).toBe('api');
    expect(scannedContainerFor('helix.helix_core', ['helix-core', 'helix-view'])).toBe('helix-core');
    expect(scannedContainerFor('app.root_files', ['_root', 'api'])).toBe('_root');
    expect(scannedContainerFor('app.a_b', ['a-b', 'a.b'])).toBeNull();   // two ids give a_b: no match
    expect(scannedContainerFor('app.web', ['api'])).toBeNull();
  });

  it('mapNodeToElement: a scanned container node id finds the generated plan container', () => {
    const text = "model {\n  helix = system 'helix' {\n    helix_core = container 'Helix Core' {\n    }\n  }\n}\n";
    const plan = parsePlanTexts('/repo', new Map([['a.c4', text]]));
    const m = mapNodeToElement(plan, 'helix-core', 'container');
    expect('element' in m && m.element.id).toBe('helix.helix_core');
    expect('reason' in mapNodeToElement(plan, 'helix-core', 'component')).toBe(true);
  });
});

// b1194: a plan container named apart from the scanned one ('tauri (core crate)' vs the scan's 'Tauri') but whose folder link
// points at the scanned container's folder is that container (the link step of the one rule), not a 'planned (no code yet)' twin.
describe('b1194: plan containers match the scanned ones by folder link', () => {
  const UID_CORE = '11111111-1111-4111-8111-111111111111';
  const planText = (containers: { id: string; title: string; link: string; uid: string }[], relation: string): string => [
    'model {',
    "  app = system 'App' {",
    ...containers.flatMap((c, i) => [
      `    ${c.id} = container '${c.title}' {`,
      `      link ${c.link}`,
      '      metadata {',
      `        uid '${c.uid}'`,
      '      }',
      ...(relation && i === 0 ? [`      -> ${relation} 'uses'`] : []),
      '    }',
    ]),
    '  }',
    '}',
    '',
  ].join('\n');
  const writePlan = (repo: string, text: string): void => {
    const planDir = requireProject(repo).planDir;
    fs.mkdirSync(planDir, { recursive: true });
    fs.writeFileSync(path.join(planDir, 'architecture.c4'), text);
  };

  it('folder mode: differently named, folder-linked plan containers are the scanned ones (uid, relation, check)', () => {
    const repo = folderRepo();
    const before = containersOf(repo);
    writePlan(repo, planText([
      { id: 'core', title: 'core (library)', link: '../../../../core-lib/', uid: UID_CORE },
      { id: 'web', title: '@acme/web', link: '../../../../web-app/', uid: '22222222-2222-4222-8222-222222222222' },
    ], 'app.web'));
    const view = buildView({ repo }).model;
    const after = allNodes(view.root).filter((n) => n.kind === 'container');
    expect(after.map((c) => c.id).sort()).toEqual(before.map((c) => c.id).sort());
    expect(after.filter((c) => c.planOnly)).toEqual([]);
    expect(after.find((c) => c.id === 'core-lib')?.uid).toBe(UID_CORE);
    expect(view.relations).toEqual([expect.objectContaining({ from: 'core-lib', to: 'web-app' })]);
    expect(runCheck(repo, {}, {})!.findings.filter((f) => f.rule === 'plan-unmatched')).toEqual([]);
  });

  it('git repo: a plan container linking the repo root folder is the root container', () => {
    const repo = gitRepo();
    const before = containersOf(repo);
    expect(before).toHaveLength(1);
    writePlan(repo, planText([{ id: 'fixture', title: 'Fixture app', link: '../../../../', uid: UID_CORE }], ''));
    const after = containersOf(repo);
    expect(after.map((c) => c.id)).toEqual(before.map((c) => c.id));
    expect(after.filter((c) => c.planOnly)).toEqual([]);
    expect(after[0].uid).toBe(UID_CORE);
  });

  it('ambiguous links match nothing; a container matched by name is not offered again', () => {
    const scanned = [{ id: 'core-lib', path: 'core-lib' }, { id: 'web-app', path: 'web-app' }, { id: '_root', path: '.' }];
    const plan = (body: string) => parsePlanTexts('/repo', new Map([['a.c4', `model {\n  app = system 'App' {\n${body}  }\n}\n`]]));
    // two plan containers link one folder: neither
    expect(containerLinkMatches(plan("    a = container 'A' {\n      link core-lib/\n    }\n    b = container 'B' {\n      link core-lib/\n    }\n"), scanned)).toEqual(new Map());
    // one plan container links two scanned folders: none
    expect(containerLinkMatches(plan("    a = container 'A' {\n      link core-lib/\n      link web-app/\n    }\n"), scanned)).toEqual(new Map());
    // web_app matches 'web-app' by name, so 'w' linking web-app/ gets nothing; 'c' gets core-lib; a file link is no folder link
    const m = containerLinkMatches(plan("    web_app = container 'Web' {\n    }\n    w = container 'W' {\n      link web-app/\n    }\n    c = container 'C' {\n      link ./core-lib/\n    }\n    f = container 'F' {\n      link tool.ts\n    }\n"), scanned);
    expect(m).toEqual(new Map([['app.c', 'core-lib']]));
    expect(scannedContainerFor('app.c', ['core-lib', 'web-app'], m)).toBe('core-lib');
    expect(scannedContainerFor('app.c', ['core-lib', 'web-app'])).toBeNull();   // no byLink: the name steps only
    const node = mapNodeToElement(plan("    c = container 'C' {\n      link core-lib/\n    }\n"), 'core-lib', 'container', new Map([['app.c', 'core-lib']]));
    expect('element' in node && node.element.id).toBe('app.c');
  });
});
