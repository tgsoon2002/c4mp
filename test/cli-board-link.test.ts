import * as fs from 'fs';
import type { BoardFile } from '../src/types';
import { todayIso } from '../src/board/dates';
import { runBoardCli as run, makeBoardRepo } from './helpers/boardHarness';
import { boardItem, oneBoardFile } from './helpers/boardItems';
import { readJson } from './helpers/tmp';

// P16-B16: `c4mp board link` / `unlink` (in-process).

const UID_API = '3f2a7c1e-0000-4000-8000-00000000aaaa';
const UID_AUTH1 = '3f2a7c1e-0000-4000-8000-00000000bbbb';
const UID_AUTH2 = '3f2a7c1e-0000-4000-8000-00000000cccc';
const GONE = '3f2a7c1e-0000-4000-8000-00000000dead';

const PLAN = `specification {
  element system
  element container
  element component
}

model {
  app = system 'App' {
    api = container 'API' {
      technology 'Node'
      metadata { uid '${UID_API}' }
      auth = component 'Auth' {
        metadata { uid '${UID_AUTH1}' }
      }
    }
    web = container 'Web' {
      technology 'Node'
      auth = component 'Auth' {
        metadata { uid '${UID_AUTH2}' }
      }
    }
    worker = container 'Worker' {
      technology 'Node'
    }
  }
}
`;

const BOARD = oneBoardFile([boardItem('b1'), boardItem('b2', { links: [UID_API, GONE] })]);
/** A repo with BOARD and PLAN (or no plan). */
const makeRepo = (withPlan = true) => makeBoardRepo('c4mp-b16-', BOARD, { plan: withPlan ? PLAN : false });
const read = (file: string): BoardFile => readJson<BoardFile>(file);
const links = (file: string, id: string) => read(file).boards[0].items.find((i) => i.id === id)!.links;

describe('c4mp board link', () => {
  it('dry run shows the change and writes nothing; --yes stores the uid found by fqn', async () => {
    const { root: repo, file } = makeRepo();
    const before = fs.readFileSync(file, 'utf8');
    const dry = await run(['link', 'b1', 'app.api', '--repo', repo]);
    expect(dry.code).toBe(0);
    expect(dry.stdout).toContain(`links: (none) -> ${UID_API}`);
    expect(dry.stdout).toContain('dry run: nothing written');
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    const yes = await run(['link', 'b1', 'app.api', '--repo', repo, '--yes']);
    expect(yes.code).toBe(0);
    expect(links(file, 'b1')).toEqual([UID_API]);
    expect(read(file).boards[0].items[0].updated).toBe(todayIso());
  });

  it('prints the updated line only when the date changes', async () => {
    const { root: repo, file } = makeRepo();
    const first = await run(['link', 'b1', UID_API, '--repo', repo]);
    expect(first.stdout).toContain(`  updated: (none) -> ${todayIso()}`);
    const f = read(file);
    f.boards[0].items[0].updated = todayIso();
    fs.writeFileSync(file, JSON.stringify(f));
    const same = await run(['link', 'b1', UID_API, '--repo', repo]);
    expect(same.stdout).toContain('links:');
    expect(same.stdout).not.toContain('updated:');
    const un = await run(['unlink', 'b2', UID_API, '--repo', repo]);
    expect(un.stdout).toContain(`  updated: (none) -> ${todayIso()}`);
  });

  it('linking twice leaves one entry and says nothing to change', async () => {
    const { root: repo, file } = makeRepo();
    await run(['link', 'b1', UID_API, '--repo', repo, '--yes']);
    const again = await run(['link', 'b1', UID_API, '--repo', repo, '--yes']);
    expect(again.code).toBe(0);
    expect(again.stdout).toBe('nothing to change');
    expect(links(file, 'b1')).toEqual([UID_API]);
  });

  it('an ambiguous target exits 1 and lists the uids; nothing is written', async () => {
    const { root: repo, file } = makeRepo();
    const before = fs.readFileSync(file, 'utf8');
    const r = await run(['link', 'b1', 'Auth', '--repo', repo, '--yes']);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("matches 2 elements, use a uid:");
    expect(r.stdout).toContain(UID_AUTH1);
    expect(r.stdout).toContain(UID_AUTH2);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  it('an element without a uid is refused with the ids hint', async () => {
    const { root: repo, file } = makeRepo();
    const before = fs.readFileSync(file, 'utf8');
    const r = await run(['link', 'b1', 'app.worker', '--repo', repo, '--yes']);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('run c4mp plan ids to give every element a uid');
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  it('no match exits 1 with suggestions; unknown item and missing plan exit 1', async () => {
    const { root: repo } = makeRepo();
    const none = await run(['link', 'b1', 'zzzz', '--repo', repo, '--yes']);
    expect(none.code).toBe(1);
    expect(none.stdout).toContain("no element matches 'zzzz'");
    const item = await run(['link', 'b99', 'app.api', '--repo', repo, '--yes']);
    expect(item.code).toBe(1);
    expect(item.stderr).toContain("no item 'b99'");
    const bare = makeRepo(false);
    const noPlan = await run(['link', 'b1', 'app.api', '--repo', bare.root, '--yes']);
    expect(noPlan.code).toBe(1);
    expect(noPlan.stdout).toContain('no .c4 files found');
  });
});

describe('c4mp board unlink', () => {
  it('removes only that uid', async () => {
    const { root: repo, file } = makeRepo();
    const r = await run(['unlink', 'b2', 'app.api', '--repo', repo, '--yes']);
    expect(r.code).toBe(0);
    expect(links(file, 'b2')).toEqual([GONE]);
  });

  it('can remove a dead link by its uid (the plan no longer has it), even without a plan', async () => {
    const { root: repo, file } = makeRepo(false);
    const r = await run(['unlink', 'b2', GONE, '--repo', repo, '--yes']);
    expect(r.code).toBe(0);
    expect(links(file, 'b2')).toEqual([UID_API]);
  });

  it('exits 1 when the item is not linked to that element', async () => {
    const { root: repo, file } = makeRepo();
    const before = fs.readFileSync(file, 'utf8');
    const r = await run(['unlink', 'b1', 'app.api', '--repo', repo, '--yes']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('is not linked to');
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });
});
