import { loadQueryContext } from '../src/query/context';
import { findElements, outlineFile } from '../src/query/find';
import { explainOwner, ownerOf } from '../src/query/owner';
import { showPlanElement } from '../src/query/planShow';
import { showTarget } from '../src/query/show';
import { getModel } from '../src/query/elements';
import { collectItems } from '../src/query/showElement';
import { inProgressItemFor } from '../editors/vscode/src/codeLensModel';
import { fileModel, parseOutline } from '../editors/vscode/src/side/fileSection';
import { CtxMemory, routeMessage } from '../editors/vscode/src/side/router';
import { copyFixture } from './helpers/fixtures';
import { runCli } from './helpers/runCli';
import { makeTree, tmpDir } from './helpers/tmp';

// b1281: the owner id of a file or function is the plan's fqn wherever a plan component stands behind it, in a plan that
// links folders (folder mode, what `plan generate` writes) as in one that links functions (claim mode).

const SERVICE = 'api/src/services/orderService.ts';

/** The sample fixture with a generated plan; `claim` adds one function link, which turns claim mode on. */
function generated(claim: boolean): string {
  const dir = copyFixture('sample', 'c4mp-owner-plan-id-');
  const run = (...args: string[]): void => {
    const r = runCli([...args, '--repo', dir]);
    if (r.status !== 0) throw new Error(`${args.join(' ')}: ${r.stderr}`);
  };
  run('init');
  run('plan', 'generate');
  if (claim) run('plan', 'link', 'sample_shop.api.models', 'api/src/models/order.ts#makeOrder', '--yes');
  return dir;
}

describe.each([['folder links only', false], ['one function link', true]])('owner id in a generated plan: %s', (_name, claim) => {
  let dir: string;
  beforeAll(() => { dir = generated(claim); });

  it('every query gives the fqn of the plan component', () => {
    const ctx = loadQueryContext(dir);
    expect(ctx.claimMode).toBe(claim);
    const services = { id: 'sample_shop.api.services', title: 'Services', kind: 'component' };
    expect(ownerOf(ctx, SERVICE)).toEqual(services);
    expect(outlineFile(ctx, SERVICE).elements[0].owner).toEqual(services);
    expect(showTarget(ctx, `${SERVICE}#OrderService`).owner).toEqual(services);
    expect(findElements(ctx, { query: 'OrderService.create' }).results[0].owner).toEqual(services);
    expect(ownerOf(ctx, 'api/src/server.ts').id).toBe('sample_shop.api.root_files');   // folder id api/_root
    expect(explainOwner(ctx, SERVICE, 'OrderService').mode).toBe(claim ? 'claim' : 'folder-mode');
    for (const f of ctx.snapshot.files) expect(ctx.plan!.elements.map((e) => e.id)).toContain(ownerOf(ctx, f.file).id);
  });

  it('plan show <file>, <file>#name and <file>:LINE find the owner', () => {
    const ctx = loadQueryContext(dir);
    for (const target of [SERVICE, `${SERVICE}#OrderService.create`, `${SERVICE}:7`]) {
      const shown = showPlanElement(ctx, target);
      expect(shown.el.id).toBe('sample_shop.api.services');
      expect(shown.forFile?.owner.id).toBe(shown.el.id);
    }
    const cli = runCli(['plan', 'show', SERVICE, '--repo', dir]);
    expect(cli.status).toBe(0);
    expect(cli.stdout).toContain('is owned by Services (sample_shop.api.services)');
  });
});

// The VS Code code line and side bar: outline owner -> `plan show <owner id>` uid -> the in-progress item that links it.
it('folder links only: the owner id of the outline leads the extension to the component and its board item', () => {
  const dir = generated(false);
  const run = (...args: string[]): string => {
    const r = runCli([...args, '--repo', dir]);
    if (r.status !== 0) throw new Error(`${args.join(' ')}: ${r.stderr}`);
    return r.stdout;
  };
  run('board', 'add', '--board', 'main', '--title', 'Ann works on services', '--kind', 'task', '--status', 'in-progress', '--yes');
  run('board', 'link', 'b1', 'sample_shop.api.services', '--yes');
  const owner = fileModel(parseOutline(run('outline', SERVICE, '--json', '--with', 'callers,items')), []).owner!;
  expect(routeMessage({ c4mp: 'reveal', id: owner.id }, new CtxMemory(), 0)).toEqual({ t: 'reveal', id: 'sample_shop.api.services' });
  const uid = JSON.parse(run('plan', 'show', owner.id, '--json')).uid as string;
  expect(inProgressItemFor(run('board', 'list', '--json'), uid)).toBe('b1');
});

it('folder mode: a component no plan element stands for keeps its folder id, and the model ids do not change', () => {
  const plan = [
    'specification {', '  element system', '  element container', '  element component', '}',
    'model {', "  app = system 'App' {", "    api = container 'Api' {", "      svc = component 'Services' {",
    '        link ../api/src/services/', '      }', '    }', '  }', '}', '',
  ].join('\n');
  const dir = copyFixture('sample', 'c4mp-owner-plan-id-');
  makeTree(dir, { 'c4/arch.c4': plan });
  const ctx = loadQueryContext(dir);
  expect(ctx.claimMode).toBe(false);
  expect(ownerOf(ctx, SERVICE).id).toBe('app.api.svc');
  expect(ownerOf(ctx, 'api/src/models/order.ts')).toEqual({ id: 'api/models', title: 'Models', kind: 'component' });
  expect(() => showPlanElement(ctx, 'api/src/models/order.ts')).toThrow('no component owns');
  const ids = collectItems(getModel(ctx).root).map((c) => c.node.id);
  expect(ids).toEqual(expect.arrayContaining(['api/services', 'api/models']));
  expect(ctx.snapshot.files.find((f) => f.file === SERVICE)!.componentId).toBe('api/services');
});

it('no plan: the folder id', () => {
  const dir = tmpDir('c4mp-owner-plan-id-');
  makeTree(dir, { 'package.json': '{"name":"x"}', 'src/a/a.ts': 'export const f = () => 1;\n' });
  const ctx = loadQueryContext(dir);
  expect(ctx.plan).toBeNull();
  expect(ownerOf(ctx, 'src/a/a.ts').id).toBe(ctx.snapshot.files.find((f) => f.file === 'src/a/a.ts')!.componentId);
});
