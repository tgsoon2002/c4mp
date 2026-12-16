import * as fs from 'fs';
import * as path from 'path';

// Wrap (not replace) every child_process spawner so a test can count calls; behaviour stays the real one.
jest.mock('child_process', () => {
  const actual = jest.requireActual('child_process');
  const wrap: Record<string, unknown> = {};
  for (const name of ['execFileSync', 'execSync', 'spawnSync', 'spawn', 'execFile', 'exec', 'fork']) wrap[name] = jest.fn(actual[name]);
  return { ...actual, ...wrap };
});

import * as childProcess from 'child_process';
import { boardFileFor } from '../src/board/load';
import { todayIso } from '../src/board/dates';
import { initProject } from '../src/init';
import { projectIdFor, tryResolveProject, requireProject, configOptsFor } from '../src/outputs';
import { readMeta } from '../src/history/meta';
import { runCli, SPAWN_TIMEOUT_MS } from './helpers/runCli';
import { runBoardCli } from './helpers/boardHarness';
import { boardItem, oneBoardFile } from './helpers/boardItems';
import { makeTree, readJson, tmpDir } from './helpers/tmp';

// b407 (PROF-FIX, parent b217): a plain board write (board set / board link --yes) runs no git subprocess.
// PROF-1 (b316) found readMeta's 4 git calls behind projectIdFor, 3x per board link; b624 made projectIdFor git-free
// (readRepoIdentity). These tests pin it: a child_process spy in-process, and a failing fake git on PATH for the CLI.

const UID_API = '3f2a7c1e-0000-4000-8000-00000000aaaa';
const PLAN = `specification {
  element system
  element container
}

model {
  app = system 'App' {
    api = container 'API' {
      metadata { uid '${UID_API}' }
    }
  }
}
`;

let tmp: string;
beforeEach(() => { tmp = tmpDir('c4mp-b407-'); });

/** A repo with a .git folder (so git would be tried), a .c4mp project, a plan and a board with b1. */
function makeRepo(): { repo: string; file: string } {
  const repo = makeTree(path.join(tmp, 'repo'), { 'package.json': JSON.stringify({ name: 'demo-app' }), 'src/architecture.c4': PLAN });
  fs.mkdirSync(path.join(repo, '.git'));
  initProject(repo);
  const file = boardFileFor(tryResolveProject(repo)!);
  makeTree(path.dirname(file), { [path.basename(file)]: JSON.stringify(oneBoardFile([boardItem('b1')])) });
  return { repo, file };
}

const SPAWNERS = ['execFileSync', 'execSync', 'spawnSync', 'spawn', 'execFile', 'exec', 'fork'] as const;

/** Counts calls to every child_process spawner from now on (calls pass through); stop() fills calls as 'name cmd args'. */
function spyChildProcess(): { calls: string[]; stop: () => void } {
  const cp = childProcess as unknown as Record<string, jest.Mock>;
  for (const name of SPAWNERS) cp[name].mockClear();
  const calls: string[] = [];
  const collect = () => {
    for (const name of SPAWNERS) for (const a of cp[name].mock.calls) calls.push(`${name} ${String(a[0])} ${JSON.stringify(a[1] ?? [])}`);
  };
  return { calls, stop: collect };
}

describe('b407: board writes run no git', () => {
  it('the spy sees git calls: readMeta (git info) still calls git', () => {
    const { repo } = makeRepo();
    const spy = spyChildProcess();
    try {
      readMeta(repo);
    } finally {
      spy.stop();
    }
    expect(spy.calls.some((c) => c.includes('rev-parse'))).toBe(true);
  });

  it('projectIdFor, tryResolveProject, requireProject and configOptsFor call no child process', () => {
    const { repo } = makeRepo();
    const spy = spyChildProcess();
    let id: string;
    try {
      id = projectIdFor(repo);
      expect(tryResolveProject(repo)).not.toBeNull();
      requireProject(repo);
      configOptsFor(repo);
    } finally {
      spy.stop();
    }
    expect(id).toBe('demo-app');
    expect(spy.calls).toEqual([]);
  });

  it('board set --yes and board link --yes (in-process) call no child process; output unchanged', async () => {
    const { repo, file } = makeRepo();
    const spy = spyChildProcess();
    let set: { code: number; stdout: string };
    let link: { code: number; stdout: string };
    try {
      set = await runBoardCli(['set', 'b1', '--owner', 'kim', '--repo', repo, '--yes']);
      link = await runBoardCli(['link', 'b1', 'app.api', '--repo', repo, '--yes']);
    } finally {
      spy.stop();
    }
    expect(spy.calls).toEqual([]);
    expect(set.code).toBe(0);
    expect(set.stdout).toBe(["set b1 (board 'main'):", '  owner: (none) -> kim', `  updated: (none) -> ${todayIso()}`, 'updated b1'].join('\n'));
    expect(link.code).toBe(0);
    expect(link.stdout).toBe(["link b1 (board 'main'):", `  links: (none) -> ${UID_API}`, 'linked b1 to ' + UID_API].join('\n'));
    const b1 = readJson(file).boards[0].items[0];
    expect(b1.owner).toBe('kim');
    expect(b1.links).toEqual([UID_API]);
  });

  // The CLI as a child process, with a git on PATH that logs each call and fails: the count must stay 0.
  (process.platform === 'win32' ? it.skip : it)('the CLI board set / link --yes run no git (failing fake git on PATH logs 0 calls)', () => {
    const { repo, file } = makeRepo();
    const bin = path.join(tmp, 'fakebin');
    const callLog = path.join(tmp, 'git-calls.txt');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho "$*" >> "${callLog}"\nexit 1\n`, { mode: 0o755 });
    fs.writeFileSync(callLog, '');
    const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` };
    const set = runCli(['board', 'set', 'b1', '--owner', 'kim', '--repo', repo, '--yes'], { env, timeout: SPAWN_TIMEOUT_MS });
    const link = runCli(['board', 'link', 'b1', 'app.api', '--repo', repo, '--yes'], { env, timeout: SPAWN_TIMEOUT_MS });
    expect(set.status).toBe(0);
    expect(set.stdout).toBe(`set b1 (board 'main'):\n  owner: (none) -> kim\n  updated: (none) -> ${todayIso()}\nupdated b1\n`);
    expect(link.status).toBe(0);
    expect(link.stdout).toBe(`link b1 (board 'main'):\n  links: (none) -> ${UID_API}\nlinked b1 to ${UID_API}\n`);
    expect(fs.readFileSync(callLog, 'utf8')).toBe('');
    expect(readJson(file).boards[0].items[0].links).toEqual([UID_API]);
    // control: the fake git is the one the CLI would run (a command that needs git info logs calls)
    runCli(['history', 'src/architecture.c4', '--repo', repo], { env, timeout: SPAWN_TIMEOUT_MS });
    expect(fs.readFileSync(callLog, 'utf8')).not.toBe('');
  }, SPAWN_TIMEOUT_MS * 3);
});
