/**
 * `c4mp release list|show` (b1373 R7, spec 2.7), read-only, and `release mark` (R11, dry run unless --yes). Text on
 * stdout, errors on stderr as `error: <code>: <message>`, `--json` = one JSON object. Exit 0 or 1.
 */
import type { Command } from 'commander';
import { addExamples, addRepo } from '../cliHelp';
import { formatJson } from '../query/format';
import { listReleases, NO_RELEASES, showRelease, ShownRelease } from '../query/release';
import { ReleaseMarkRequest, setReleaseMark } from '../services/releaseMarks';
import type { C4pmConfig, ReleaseItemView, ViewRelease, ViewReleases } from '../types';
import { cmdError, emitError, emitResult, runAction } from './common';
import type { Opts } from './common';

interface Deps { buildCliConfig: (opts: Record<string, unknown>) => Partial<C4pmConfig> }

const count = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

function itemCount(r: ViewRelease): string {
  if (r.status === 'past') return count(r.items.length, 'item');
  const skip = r.items.filter(i => i.mark === 'skip').length;
  return `${r.items.length - skip} in, ${skip} skip${r.mentioned ? `, ${r.mentioned.length} mentioned not done` : ''}`;
}

function formatList(all: ViewReleases): string {
  const width = Math.max(...all.releases.map(r => r.key.length), 0);
  const lines = all.releases.map(r => [
    r.key.padEnd(width), r.status.padEnd(7), (r.date ?? '-').padEnd(10), itemCount(r),
    ...(r.tag ? [`tag ${r.tag.name}`] : []), ...(r.key.startsWith('board:') || r.status === 'planned' ? [r.title] : []),
  ].join('  '));
  if (all.commitsLeft) lines.push(`${count(all.commitsLeft, 'older commit')} not listed`);
  return [...lines, ...all.problems.map(p => `problem: ${p}`)].join('\n');
}

function itemLine(i: ReleaseItemView): string {
  return [
    `  ${i.ref}`, ...(i.status ? [i.status] : []), i.title, `[${i.from.join(', ')}]`,
    ...(i.mark ? [i.mark] : []), ...(i.plannedIn ? [`planned in ${i.plannedIn}`] : []), ...(i.commits ? [i.commits.join(' ')] : []),
  ].join('  ');
}

function formatShow(r: ShownRelease): string {
  const out = [[r.title, r.status, r.date ?? '-', ...(r.tag ? [`tag ${r.tag.name}`] : [])].join('  ')];
  if (r.boardItem) out.push(`board item: ${r.boardItem}`);
  if (r.url) out.push(`page: ${r.url}`);
  if (r.status === 'next') {
    const cut = r.cut.kind === 'none' ? 'no past release' : `${r.cut.kind} ${(r.cut.kind === 'notes-commit' ? r.cut.ref!.slice(0, 8) : r.cut.ref) ?? ''}`.trim() + (r.cut.date ? ` (${r.cut.date.slice(0, 10)})` : '');
    out.push(`branch: ${r.branch ?? '-'}  since: ${cut}`);
    if (r.commitsLeft) out.push(`${count(r.commitsLeft, 'older commit')} not listed`);
  }
  for (const s of r.sections) out.push('', s.heading || 'Notes', ...s.lines.map(l => `  ${l}`.trimEnd()));
  out.push('', `items (${r.status === 'past' ? r.items.length : itemCount(r)}):`, ...r.items.map(itemLine));
  if (r.mentioned) out.push('', 'mentioned by commits, not done:', ...r.mentioned.map(itemLine));
  if (r.targets.length) out.push('', 'publishes to:', ...r.targets.map(t => `  ${t.label ?? t.id}  ${t.kind}  ${t.where}`));
  return [...out, ...r.problems.map(p => `problem: ${p}`)].join('\n');
}

function runList(opts: Opts, deps: Deps): number {
  const all = listReleases(opts.repo as string, deps.buildCliConfig(opts));
  if (opts.json) {
    console.log(formatJson({ ok: true, command: 'release list', ...(all ?? { releases: [], note: NO_RELEASES }) }));
  } else {
    console.log(all ? formatList(all) : NO_RELEASES);
  }
  return 0;
}

function runShow(key: string, opts: Opts, deps: Deps): number {
  const release = showRelease(opts.repo as string, deps.buildCliConfig(opts), key);
  if ('code' in release) return emitError(opts, 'release show', cmdError('not-found', release.message));
  console.log(opts.json ? formatJson({ ok: true, command: 'release show', ...release }) : formatShow(release));
  return 0;
}

export function registerReleaseCommands(program: Command, deps: Deps): void {
  const release = program.command('release')
    .description('The releases of the repo: past ones, the next one and the planned ones. Only `mark` writes');
  addExamples(release, ['c4mp release list', 'c4mp release show next']);

  const list = addRepo(release.command('list'))
    .description('One line per release (next, planned, past): key, status, date, items (in/skip before it is out), tag. Read from the release notes file, the releases board, git tags and this branch. Writes nothing')
    .option('--json', 'print one JSON object instead of text')
    .action((opts: Opts) => runAction(opts, 'release list', () => runList(opts, deps)));
  addExamples(list, ['c4mp release list --repo .', 'c4mp release list --repo . --json']);

  const show = addRepo(release.command('show <release>'))
    .description('One release: its notes, items with their marks, targets and problems. <release> is a version, next, or a releases-board item id. Writes nothing')
    .option('--json', 'print one JSON object instead of text')
    .action((key: string, opts: Opts) => runAction(opts, 'release show', () => runShow(key, opts, deps)));
  addExamples(show, ['c4mp release show next --repo .', 'c4mp release show 1.2.0 --repo . --json']);

  const mark = addRepo(release.command('mark <release> <item> <mark>'))
    .description('Mark one item in or out of a release that is not out yet, or clear the mark (no mark = in). <release> is next or a version; <item> is b<id>, commit:<sha> or target:<id> (a releases.targets id); <mark> is in, skip or clear. Changes one line of plan/release-marks.txt. Dry run unless --yes')
    .option('--yes', 'write the change; without it only the diff is printed')
    .option('--json', 'print one JSON object instead of text')
    .action((key: string, item: string, value: ReleaseMarkRequest['mark'], opts: Opts) => runAction(opts, 'release mark', () =>
      emitResult(opts, setReleaseMark(opts.repo as string, { release: key, item, mark: value }, { yes: opts.yes === true }))));
  addExamples(mark, ['c4mp release mark next b12 skip --repo .', 'c4mp release mark 1.3.0 target:tap skip --repo . --yes']);
}
