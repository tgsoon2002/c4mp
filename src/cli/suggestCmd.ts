/**
 * b332 (SUG-2, F7 b222): `c4mp plan suggest [element]`: link candidates for the unlinked plan elements (the SUG-1 scorer,
 * src/c4/suggestLinks.ts) as a readable list, `--json` (every candidate with score and reasons) or `--ops` (the best
 * candidate per element at or above --min-score as a `plan apply` ops file). Read-only: one plan load and one scan
 * (services/planSuggest.ts); never writes the plan. Accepting = `plan apply` of the
 * printed ops file. A separate subcommand, not `plan link --suggest`: plan link takes two required arguments
 * (<target> <path>), which a suggest run does not have, and its options (--yes, --title, --force) write.
 */
import type { Command } from 'commander';
import { addExamples, addRepo, addScanOptions } from '../cliHelp';
import { NO_PLAN_MESSAGE, cmdError, emitError, runAction, withQuietLogs } from './common';
import type { CmdError, Opts, PlanEditDeps } from './common';
import { registerPlanCommand } from './planGroup';
import { positiveInt } from './graphOut';
import { DEFAULT_SUGGEST_TOP, planSuggestService } from '../services/planSuggest';
import type { SuggestResult } from '../services/planSuggest';

/** Candidates per element when --top is not given. */
export const DEFAULT_TOP = DEFAULT_SUGGEST_TOP;

/** --min-score as a number in 0..1 (default 0), or the error. */
function parseMinScore(raw: unknown): number | CmdError {
  if (raw === undefined) return 0;
  const n = Number(raw);
  return typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(n) && n >= 0 && n <= 1
    ? n : cmdError('invalid', `--min-score must be a number from 0 to 1, got '${String(raw)}'`);
}

/** One suggest run: check --min-score and --top, then the service (one plan load, one scan). Null = no plan. */
export function suggestRun(element: string | undefined, opts: Opts, deps: PlanEditDeps): SuggestResult | null | CmdError {
  const minScore = parseMinScore(opts.minScore);
  if (typeof minScore !== 'number') return minScore;
  const top = opts.top === undefined ? DEFAULT_TOP : positiveInt('--top', opts.top);
  if (typeof top !== 'number') return top;
  return planSuggestService(opts.repo as string, deps.buildCliConfig(opts), { ...(element !== undefined ? { element } : {}), top, minScore });
}

/** The suggest command line that prints the ops file, for the accept hint (the same element, --min-score, --repo). */
function opsCommandOf(element: string | undefined, opts: Opts, repoGiven: boolean): { suggest: string; repo: string } {
  const quote = (s: string): string => (/^[\w./:@-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
  const repo = repoGiven ? ` --repo ${quote(String(opts.repo))}` : '';
  const parts = ['c4mp plan suggest', ...(element !== undefined ? [quote(element)] : []), '--ops'];
  if (opts.minScore !== undefined) parts.push(`--min-score ${String(opts.minScore)}`);
  return { suggest: parts.join(' ') + repo, repo };
}

/**
 * The readable list: per element its id, kind and title, then its candidates (score, path, reasons); then how many ops
 * the ops file would hold and the command line that accepts them.
 */
export function formatSuggestions(result: SuggestResult, accept: { suggest: string; repo: string }): string {
  const { suggestions, ops, minScore } = result;
  if (suggestions.length === 0) return 'no unlinked plan elements to suggest links for';
  const lines: string[] = [];
  for (const s of suggestions) {
    lines.push(`${s.id}  ${s.kind}  '${s.title}'`);
    if (s.candidates.length === 0) {
      lines.push(minScore > 0 ? `  no candidate at or above ${minScore}` : '  no candidate');
    }
    for (const c of s.candidates) {
      lines.push(`  ${c.score.toFixed(2)}  ${c.path}`);
      if (c.reasons.length > 0) lines.push(`        ${c.reasons.join('; ')}`);
    }
  }
  const n = suggestions.length;
  lines.push('');
  lines.push(`${n} element${n === 1 ? '' : 's'} without links; ${ops.ops.length} with a best candidate${minScore > 0 ? ` at or above ${minScore}` : ''}.`);
  if (ops.ops.length > 0) {
    lines.push('To link each to its best candidate (review the list first; --min-score drops weak ones):');
    lines.push(`  ${accept.suggest} > links.json && c4mp plan apply links.json${accept.repo} --yes`);
    lines.push(`  or: ${accept.suggest} | c4mp plan apply -${accept.repo} --yes`);
  }
  return lines.join('\n');
}

/** Runs plan suggest: text, --json or --ops on stdout; exit 0 (also with no plan, as check), 1 on a bad option or element. */
export function runSuggest(element: string | undefined, opts: Opts, deps: PlanEditDeps, repoGiven: boolean): number {
  if (opts.json && opts.ops) return emitError(opts, 'suggest', cmdError('invalid', '--json and --ops print different things; give one'));
  const result = withQuietLogs(() => suggestRun(element, opts, deps));
  if (result === null) {
    if (opts.ops) console.log(JSON.stringify({ schemaVersion: 1, ops: [] }, null, 2));
    else console.log(opts.json ? JSON.stringify({ suggestions: [], note: NO_PLAN_MESSAGE }, null, 2) : NO_PLAN_MESSAGE);
    return 0;
  }
  if ('code' in result) return emitError(opts, 'suggest', result);
  if (opts.ops) console.log(JSON.stringify(result.ops, null, 2));
  else if (opts.json) console.log(JSON.stringify({ minScore: result.minScore, suggestions: result.suggestions }, null, 2));
  else console.log(formatSuggestions(result, opsCommandOf(element, opts, repoGiven)));
  return 0;
}

export function registerSuggestCommand(program: Command, deps: PlanEditDeps): void {
  registerPlanCommand(program, { name: 'suggest', args: '[element]', noAlias: true }, cmd => buildSuggest(cmd, deps));
}

function buildSuggest(cmd: Command, deps: PlanEditDeps): Command {
  const suggestCmd = addScanOptions(
    addRepo(
      cmd
        .description(
          'Suggest code links for the plan elements that have none (containers, components, planned functions, classes, ' +
            'methods and types), or for one element: up to --top candidates each (a folder, a file or file#symbol) with a ' +
            'score from 0 to 1 and the reasons. --ops prints the best candidate of each element (at or above --min-score) ' +
            'as a plan apply ops file; accept with c4mp plan apply <file> --yes (or pipe to plan apply -). ' +
            'Read-only: one scan, writes nothing',
        ),
    )
      .option('--top <n>', `candidates per element (default ${DEFAULT_TOP})`)
      .option('--min-score <n>', 'leave out candidates scoring below n (0 to 1, default 0)')
      .option('--ops', 'print the plan apply ops file (best candidate per element) instead of the list')
      .option('--json', 'print one JSON object (every candidate with score and reasons) instead of text'),
    ['lang', 'ignore', 'tests'],
  ).action((element: string | undefined, opts: Opts) => {
    const repoGiven = cmd.getOptionValueSource('repo') !== 'default';
    runAction(opts, 'suggest', () => runSuggest(element, opts, deps, repoGiven));
  });
  addExamples(suggestCmd, [
    'c4mp plan suggest --repo .                               every unlinked element, 3 candidates each',
    'c4mp plan suggest billing --repo . --top 5               one element',
    'c4mp plan suggest --repo . --ops --min-score 0.5 > links.json',
    'c4mp plan apply links.json --repo . --yes                accept them',
    'c4mp plan suggest --repo . --ops | c4mp plan apply - --repo . --yes',
  ]);
  return suggestCmd;
}
