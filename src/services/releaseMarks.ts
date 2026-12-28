/**
 * The write of one include / skip mark into plan/release-marks.txt (b1373 R11, spec 2.4). It changes only the line of
 * that release and item (add, replace or remove); every other line and every `# note` stays byte for byte, so the file
 * is never rebuilt from the parsed marks. Dry run unless `yes`. With `expectStamp` (c4mp serve, b1411) a marks file
 * changed since the page read it is refused (`changed`) before anything else.
 */
import * as fs from 'fs';
import * as path from 'path';
import { unifiedDiff } from '../c4/textDiff';
import { CMD_NAME, DATA_DIR } from '../constants';
import { requireProject } from '../outputs';
import { showRelease, ShownRelease } from '../query/release';
import { compareMarkKeys, formatReleaseMarks, parseReleaseMarks, RELEASE_MARKS_FILE } from '../release/marks';
import { marksStamp, releaseMarksFile } from '../release/readLocal';
import { openProject } from '../scan/project';
import type { C4pmConfig, ReleaseMark } from '../types';
import { writeAtomic } from '../util/fsAtomic';
import { withProjectWriteLock } from '../util/writeLock';
import { cmdError, CmdError, WriteReport } from './planState';
import { writeLockProjectDir } from './repoWriteLock';

export interface ReleaseMarkRequest {
  release: string;                  // a version, 'next' or a releases-board item id
  item: string;                     // 'b12', 'commit:<sha>' or 'target:<id>'
  mark: ReleaseMark | 'clear';
}

const MARKS = ['in', 'skip', 'clear'];

/** The mark one line of the file holds, or null for a comment, a blank or a line that does not parse. */
function markOf(line: string): { release: string; item: string; mark: ReleaseMark } | null {
  for (const [release, items] of parseReleaseMarks(line, RELEASE_MARKS_FILE).marks) {
    for (const [item, mark] of items) return { release, item, mark };
  }
  return null;
}

/**
 * The file text after the change. A set mark replaces the `in|skip` word of the line that wins (the last one), else
 * adds a line before the first mark that sorts after it. `clear` removes every line of that release and item.
 */
function changeLine(text: string, release: string, item: string, mark: ReleaseMark | 'clear'): string {
  const lines = text.split(/(?<=\n)/).filter(l => l !== '');
  const marks = lines.map(markOf);
  const same = marks.flatMap((m, i) => m?.release === release && m.item === item ? [i] : []);
  if (mark === 'clear') return lines.filter((_, i) => !same.includes(i)).join('');
  const at = same.at(-1);
  if (at !== undefined) {
    lines[at] = lines[at].replace(/^(\s*\S+\s+\S+\s+)(?:in|skip)/, `$1${mark}`);
    return lines.join('');
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const after = marks.findIndex(m => !!m && (compareMarkKeys(m.release, release) || compareMarkKeys(m.item, item)) > 0);
  if (after < 0 && lines.length && !lines[lines.length - 1].endsWith('\n')) lines[lines.length - 1] += eol;
  lines.splice(after < 0 ? lines.length : after, 0, `${release} ${item} ${mark}${eol}`);
  return lines.join('');
}

/** Why no mark of this release may change, else null. */
function releaseRefusal(shown: ShownRelease): CmdError | null {
  const name = shown.version ?? shown.key;
  if (shown.status === 'past') return cmdError('invalid', `release mark: release ${name} is already released`);
  if (name !== 'next' && !shown.version) {
    return cmdError('invalid', `release mark: release ${name} has no version yet; put one in the title of its releases-board item`);
  }
  return null;
}

/** Why the release does not take this item or target, else null. */
function refusal(shown: ShownRelease, item: string, targetIds: string[]): CmdError | null {
  const name = shown.version ?? shown.key;
  if (item.startsWith('target:')) {
    return targetIds.includes(item.slice('target:'.length)) ? null : cmdError('not-found',
      `release mark: ${item} is not in releases.targets (${targetIds.length ? `ids: ${targetIds.join(', ')}` : 'none configured'})`);
  }
  if ([...shown.items, ...(shown.mentioned ?? [])].some(i => i.ref === item)) return null;
  return cmdError('not-found', `release mark: ${item} is not in release ${name}; 'c4mp release show ${name}' lists its items`);
}

export function setReleaseMark(
  repoRoot: string, req: ReleaseMarkRequest, opts: { yes: boolean; expectStamp?: string; cli?: Partial<C4pmConfig> },
): WriteReport & { stamp?: string } {
  const repo = path.resolve(repoRoot);
  const cli = opts.cli ?? {};
  const report: WriteReport & { stamp?: string } = {
    ok: true, command: 'release mark', dryRun: !opts.yes, written: false, target: null, files: [],
    findings: { new: [], fixed: [] }, notes: [], error: null,
  };
  const fail = (error: CmdError): WriteReport => ({ ...report, ok: false, error });
  if (!MARKS.includes(req.mark)) return fail(cmdError('invalid', `release mark: '${req.mark}' is not in, skip or clear`));
  // a mark never starts a project: checked before the write lock, which would make the project folder
  if (!fs.existsSync(requireProject(repo).internalDir)) {
    return fail(cmdError('no-plan', `No ${DATA_DIR} found for ${repo}. To create the project folder, run: ${CMD_NAME} init --repo ${repo}`));
  }

  const run = (): WriteReport & { stamp?: string } => {
    const { config, project } = openProject(repo, cli);
    const file = releaseMarksFile(repo, config, project);
    const exists = !!file && fs.existsSync(file);
    const before = exists ? fs.readFileSync(file!, 'utf8') : '';
    if (opts.expectStamp !== undefined && opts.expectStamp !== marksStamp(exists ? before : null)) {
      return fail(cmdError('changed', 'release mark: the marks file changed since this page loaded; reload, then mark again'));
    }
    const found = showRelease(repo, cli, req.release);
    const shown = 'code' in found ? null : found;
    const name = shown ? shown.version ?? shown.key : req.release.replace(/^v/i, '');
    // `clear` always removes a line that is there, also of a release that is out or gone, or of an item no longer listed
    const stale = req.mark === 'clear' && changeLine(before, name, req.item, req.mark) !== before;
    if ('code' in found && !stale) return fail(cmdError('not-found', found.message));
    const closed = shown && releaseRefusal(shown);
    if (closed && !stale) return fail(closed);
    const unlisted = shown && refusal(shown, req.item, (config.releases?.targets ?? []).map(t => t.id));
    if (unlisted && req.mark !== 'clear') return fail(unlisted);
    if (!file) return fail(cmdError('no-plan', 'release mark: no plan folder for the marks file; run c4mp init'));

    const start = exists || req.mark === 'clear' ? before : formatReleaseMarks(new Map());
    const next = changeLine(start, name, req.item, req.mark);
    report.headline = `release mark ${name} ${req.item} ${req.mark}`;
    if (next === before) return { ...report, notes: [req.mark === 'clear' ? 'nothing to clear' : 'nothing to change'], stamp: opts.expectStamp };

    const shownPath = path.relative(project?.anchor ?? repo, file).split(path.sep).join('/');
    report.files = [{ file: shownPath, diff: unifiedDiff(shownPath, before, next) }];
    if (!shown) report.notes.push(`removed a mark for release ${name}: no such release`);
    else if (closed) report.notes.push(`removed a mark for release ${name}, which is already released`);   // the only closed release a line can name
    else if (unlisted) report.notes.push(`removed a mark for an item not in release ${name}`);
    else if (req.mark !== 'clear' && shown.mentioned?.some(i => i.ref === req.item)) {
      report.notes.push(`${req.item} is not done yet; the mark takes effect once it is done`);
    }
    if (!exists) report.notes.push(`new file; to merge marks of two branches without conflicts add to .gitattributes: ${shownPath} merge=union`);
    if (opts.yes) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      writeAtomic(file, next);
      report.written = true;
      // the stamp of the file as this write left it, so a serve page can mark again before serve has rebuilt
      if (opts.expectStamp !== undefined) return { ...report, stamp: marksStamp(next) };
    }
    return report;
  };
  // the read and the write are one step under the project write lock, so two marks cannot lose each other
  return opts.yes ? withProjectWriteLock(writeLockProjectDir(repo), run) : run();
}
