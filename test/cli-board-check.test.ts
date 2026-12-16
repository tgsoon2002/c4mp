import * as path from 'path';
import { toId } from '../src/names';
import { runCli } from './helpers/runCli';
import { makeBoardRepo } from './helpers/boardHarness';
import { boardItem, oneBoardFile as boardOf } from './helpers/boardItems';

// P16-B9: `c4pm check` runs the board rules through boardForView (the same function the page uses).
// Real CLI (child process), like the other cli-*.test.ts files.

const check = (repo: string, extra: string[] = []) => runCli(['check', '--repo', repo, ...extra]);

/** A valid plan with no findings of its own. */
const PLAN = `specification {
  element system
  element container
  element component
}

model {
  app = system 'App' {
    api = container 'API' { technology 'Node' }
  }
}
`;

const item = (over: Record<string, unknown>) => boardItem('b1', { title: 'T', ...over });

describe('c4pm check: board rules (P16-B9)', () => {
  const make = (board: unknown = null) => makeBoardRepo('c4pm-b9-', board, { plan: PLAN }).root;

  it('a dead link is reported, and --fail-on warning turns it into exit 1', () => {
    const repo = make(boardOf([item({ links: ['00000000-0000-4000-8000-000000000000'] })]));
    const r = check(repo);
    expect(r.stdout).toContain('board-dead-link');
    expect(r.status).toBe(0);                                  // default fail-on is critical: a warning does not fail
    expect(check(repo, ['--fail-on', 'warning']).status).toBe(1);
  });

  it('a broken board file surfaces as a board-parse warning', () => {
    const r = check(make('{ not json'));
    expect(r.stdout).toContain('board-parse');
    expect(r.stdout).toContain('board.json');
  });

  it('--min-severity warning hides the info-level board rules; --format json stays an array of findings', () => {
    const repo = make(boardOf([item({ links: ['x'], due: '2000-01-01' })]));   // board-overdue is info
    expect(check(repo).stdout).toContain('board-overdue');
    const quiet = check(repo, ['--min-severity', 'warning', '--format', 'json']);
    const parsed = JSON.parse(quiet.stdout);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed.map((f: { rule: string }) => f.rule)).toContain('board-dead-link');
    expect(parsed.map((f: { rule: string }) => f.rule)).not.toContain('board-overdue');
  });

  it('a repo without a board file prints exactly what it printed before (no board lines, same exit)', () => {
    const a = make();
    const b = make(boardOf([item({})]));
    const noBoard = check(a);
    const cleanBoard = check(b);
    expect(noBoard.stdout).not.toMatch(/board-/);
    // the header shows the temp folder name and the project id (the sole project folder, F2): normalise both, everything else must match byte for byte
    const norm = (out: string, repo: string) =>
      out.split(path.basename(repo)).join('<repo>').split(toId(path.basename(repo))).join('<repo>');
    expect(norm(cleanBoard.stdout, b)).toBe(norm(noBoard.stdout, a));
    expect(cleanBoard.status).toBe(noBoard.status);
  });
});
