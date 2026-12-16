import * as fs from 'fs';
import * as path from 'path';
import { captureCli } from './cliCapture';
import { registerBoardCommands } from '../../src/cli/board';
import { boardFileFor } from '../../src/board/load';
import { requireProject } from '../../src/outputs';
import { tmpDir, makeTree } from './tmp';
import { boardItem } from './boardItems';
import type { BoardFile } from '../../src/types';

/** In-process runner of `c4pm board ...` (registerBoardCommands only). */
export const runBoardCli = captureCli(registerBoardCommands, ['board']);

export const PLAN_WITH_UIDS = [
  'model {',
  "  app = system 'App' {",
  "    api = container 'Api' { metadata { uid 'u-api' status 'in-progress' owner 'K' } }",
  "    web = container 'Web' { metadata { uid 'u-web' } }",
  '  }',
  '}',
  '',
].join('\n');

const item = boardItem;

/** Two boards, nesting, dependsOn (also across boards), a custom group, an overdue item and a dead link. */
export const START_BOARD = {
  schemaVersion: 1,
  boards: [
    { id: 'main', name: 'Main',
      groups: [{ id: 'planned', name: 'Planned', status: 'planned' }, { id: 'triage', name: 'Needs triage' }],
      items: [
        item('b1', { kind: 'feature', owner: 'K', links: ['u-api', 'u-gone'], due: '2020-01-01' }),
        item('b2', { parent: 'b1', dependsOn: ['b3'], links: ['u-api'] }),
        item('b3', { parent: 'b1' }),
        item('b4', { group: 'triage' }),
        item('b5'),
      ] },
    { id: 'other', name: 'Other', items: [item('b6', { dependsOn: ['b5'], links: ['u-web'] })] },
  ],
};

export interface BoardRepo { root: string; file: string; text: () => string; data: () => BoardFile }

/**
 * Tmp repo (tmpDir, so removed after the test file; `.git` marker) with a plan in the plan folder (PLAN_WITH_UIDS:
 * uids u-api, u-web; `plan`: other plan text, or false for an empty plan folder) and, unless `board` is null,
 * `board/board.json` (a string is written as is: broken-file tests). text() / data() read the board file back.
 */
export function makeBoardRepo(prefix: string, board: unknown = START_BOARD, opts: { plan?: string | false } = {}): BoardRepo {
  const root = tmpDir(prefix);
  fs.mkdirSync(path.join(root, '.git'));
  const project = requireProject(root);
  fs.mkdirSync(project.planDir, { recursive: true });
  if (opts.plan !== false) makeTree(project.planDir, { 'a.c4': opts.plan ?? PLAN_WITH_UIDS });
  const file = boardFileFor(project);
  if (board !== null) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof board === 'string' ? board : JSON.stringify(board, null, 2) + '\n');
  }
  const text = () => fs.readFileSync(file, 'utf8');
  return { root, file, text, data: () => JSON.parse(text()) as BoardFile };
}
