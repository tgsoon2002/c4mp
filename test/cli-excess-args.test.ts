import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Command } from 'commander';
import { refuseExcessArguments } from '../src/cli/common';
import { runCli, SPAWN_TIMEOUT_MS } from './helpers/runCli';

// b1095: words after a command's operands are a usage error (exit 1), not silently ignored.

describe('refuseExcessArguments (commander wiring)', () => {
  function build(): { program: Command; ran: string[] } {
    const ran: string[] = [];
    const program = new Command().exitOverride().configureOutput({ writeErr: () => undefined });
    program.command('one').action(() => { ran.push('one'); });
    const grp = program.command('grp');
    grp.command('sub <x>').action(() => { ran.push('sub'); });
    program.command('own').action(() => { ran.push('own'); });
    refuseExcessArguments(program, new Set(['own']));
    return { program, ran };
  }

  it('refuses extra words on a command and on a sub-command', () => {
    const { program, ran } = build();
    expect(() => program.parse(['node', 'c4mp', 'one', 'extra'])).toThrow(/too many arguments/);
    expect(() => program.parse(['node', 'c4mp', 'grp', 'sub', 'a', 'b'])).toThrow(/too many arguments/);
    expect(ran).toEqual([]);
  });

  it('runs a command with exactly its operands, and leaves a self-checked command alone', () => {
    const { program, ran } = build();
    program.parse(['node', 'c4mp', 'one']);
    program.parse(['node', 'c4mp', 'grp', 'sub', 'a']);
    program.parse(['node', 'c4mp', 'own', 'whatever']);
    expect(ran).toEqual(['one', 'sub', 'own']);
  });
});

describe('the built CLI refuses excess arguments', () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach(d => fs.rmSync(d, { recursive: true, force: true })));

  it('exits 1 with too many arguments; the same command without the extra word exits 0', () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-b1095-'));
    dirs.push(repo);
    fs.mkdirSync(path.join(repo, '.git'));
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
    for (const args of [['status', 'extra-arg'], ['check', 'foo'], ['plan', 'show', 'a', 'b']]) {
      const r = runCli([...args, '--repo', repo]);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/too many arguments/);
    }
    expect(runCli(['status', '--repo', repo]).status).toBe(0);
    // languages reports extra words with its own message
    const l = runCli(['languages', 'add', 'a', 'b', '--repo', repo]);
    expect(l.status).toBe(1);
    expect(l.stderr).toMatch(/too many arguments for 'c4mp languages add'/);
  }, SPAWN_TIMEOUT_MS);
});
