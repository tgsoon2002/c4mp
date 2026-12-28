/**
 * P15-T7a: the MCP tools backed by the query layer (find, show, outline, deps, calls, callers, refs). One registry entry per tool.
 * Result text = the same JSON the CLI prints with `--json` (formatJson of the same query function's result);
 * a QueryError becomes an isError result whose text is errorJson. Read-only (Decision 1), except T6b's two sim writes.
 * P15-T7d: `check` and `status` (the CLI commands' functions). SCAN-4 (b322): they take the snapshot from the context's
 * scan session instead of scanning again (rule 2), with the calls each asks for, so the output is the same.
 * P15-T7b3: `view_path` (where the exported view page is and when it was written; no scan, no writes).
 * T26-11: `plan_show` (one plan element with its tests, as `c4pm plan show <target> --json`).
 * T6 (b702): `sim_list` / `sim_show` (the s-items, as `c4pm sim list|show --json`; a refusal is the CLI's
 * `{ok: false, command, error}` with isError). b784: the plan for names = planNoScan (the CLI's, no scan), not ctx.plan:
 * the MCP command's --ignore reaches that plan's .c4 discovery, so it could name fewer elements than the CLI; the
 * refusal = simReadError (the CLI's object).
 * T6b (b768): `sim_apply` / `sim_remove`, the only MCP tools that write (K 2026-11-15 Q5): through Simulation editing
 * (applySimFile, removeSim; only `.c4pm/projects/<id>/sim/`), dry run unless `yes: true`; the reply = simWriteJson,
 * the object of `c4pm sim apply|remove --json`.
 * b1170: `plan_suggest_links` (as `c4mp plan suggest [element] --json`, or `--ops` with ops: true): planSuggestService
 * over the context's scan session (loadPlanState takes it), so it does not scan again. Read-only.
 * The QueryContext lives in a closure and is rebuilt when the tree changed (Decision 3); SCAN-4: when only .c4 plan files
 * changed, the rebuilt context keeps the scan session (no code scan, the new plan gets its own snapshot).
 */
import type { C4pmConfig, Severity } from '../types';
import { viewPageInfo } from '../scan/project';
import { planNoScan } from '../scan/planScan';
import { CMD_NAME, DATA_DIR, LEGACY_DATA_DIR, MIN_SEVERITIES, TOOL_VERSION } from '../constants';
import { buildBugReport, issueUrl, readLastError, renderBugReportMarkdown } from '../services/bugReport';
import { loadQueryContext } from '../query/context';
import type { QueryContext } from '../query/context';
import { staleness, withFingerprint } from '../scan/fingerprint';
import type { ScanSession } from '../scan/session';
import { QueryError } from '../query/errors';
import { findElements, outlineFile, ROW_KINDS } from '../query/find';
import type { RowKind } from '../query/find';
import { showTarget } from '../query/show';
import { NO_PLAN_MESSAGE, planShowJson, showPlanElement } from '../query/planShow';
import { searchContent } from '../query/search';
import { depsOf } from '../query/deps';
import { callsOf } from '../query/calls';
import { callersAndUses, REF_KINDS, refsAnyOf, type RefSite } from '../query/refs';
import { formatJson, errorJson } from '../query/format';
import { checkView, runCheck } from '../query/check';
import { runStatus } from '../query/status';
import { listSims, showSim, simReadError, simWriteJson } from '../query/sim';
import { listReleases, NO_RELEASES, showRelease } from '../query/release';
import { thrownOutcome } from '../query/guardedWrite';
import { applySimFile, removeSim } from '../services/simEdit';
import { DEFAULT_SUGGEST_TOP, planSuggestService } from '../services/planSuggest';
import type { SimOpOutcome } from '../services/simEdit';
import type { ToolCall, ToolDef } from './server';
import { writeLockProjectDir } from '../services/repoWriteLock';
import { withProjectWriteLock } from '../util/writeLock';
import { errorText } from '../util/text';

type Args = Record<string, unknown>;

/** One tool minus the context plumbing: `run` gets a fresh context and returns the object to print. */
interface QueryTool {
  name: string;
  description: string;
  inputSchema: object;
  /** A Promise only for search with regex (b734: matched in a worker). b1179: `signal` aborts when the client cancels. */
  run(ctx: QueryContext, args: Args, signal?: AbortSignal): object | Promise<object>;
}

type ToolReply = { content: { type: string; text: string }[]; isError?: true };

function stringArg(args: Args, key: string): string {
  const v = args[key];
  if (typeof v !== 'string') throw new QueryError('invalid', `${key} must be a string`);
  return v;
}

/** FIND-4: optional boolean argument; undefined when absent, anything but true/false is `invalid`. */
function boolArg(args: Args, key: string): boolean | undefined {
  const v = args[key];
  if (v === undefined || typeof v === 'boolean') return v;
  throw new QueryError('invalid', `${key} must be true or false`);
}

/** Number argument; undefined when absent. A non-number becomes NaN, which the query layer rejects as `invalid` (as the CLI does). */
function numberArg(args: Args, key: string): number | undefined {
  const v = args[key];
  return v === undefined ? undefined : Number(v);
}

const QUERY_TOOLS: QueryTool[] = [
  {
    name: 'find',
    description:
      'Find functions, classes, methods, types, test cases, files and records (tables of the plan stores) by name. ' +
      'Case-insensitive substring of the name or the file path; each hit has file, lines, kind and owning component.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Substring of an element name or a file path' },
        kind: { type: 'string', enum: [...ROW_KINDS], description: 'Only this kind' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 20, description: 'Most hits to return' },
      },
      required: ['query'],
    },
    run: (ctx, a) =>
      findElements(ctx, { query: stringArg(a, 'query'), kind: a.kind as RowKind | undefined, limit: numberArg(a, 'limit') }),
  },
  {
    name: 'search',
    description:
      'Search the text of the files (source, html, css, md, json, yaml, templates) for an error message or a UI label; ' +
      'whole words (word) and patterns (regex) work. Extra texts in any are OR (literal only). ' +
      'Literal, case-insensitive by default. Each hit has file, line, text, enclosing function and owner. ' +
      'Skips binary files, files over 1 MB and ignored folders; the result counts hits, files searched and files skipped. ' +
      'count / files return {files:[{file,count}], total} over all hits (not cut by max).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Text to look for (a pattern when regex is true)' },
        any: { type: 'array', items: { type: 'string' }, description: 'More literal texts; a line matches query or any of these (OR); not with regex' },
        regex: { type: 'boolean', default: false, description: 'Treat query as a regular expression (time budget 5 s; over it the call fails, simplify the pattern)' },
        case: { type: 'boolean', default: false, description: 'Case-sensitive' },
        word: {
          type: 'boolean',
          default: false,
          description:
            'Whole-word match: edges must not be a letter, digit, _ or $ (or letters of other alphabets); when the text holds a -, - is a word character too, so ad-box does not match ad-box-large or my-ad-box; a leading or trailing - is not an edge to check, so ad- matches ad-top and not read-only; word still finds ad in ad-box. Not with regex',
        },
        ext: { type: 'array', items: { type: 'string' }, description: 'Only these extensions, e.g. [".html", ".css"]' },
        max: { type: 'integer', minimum: 1, maximum: 1000, default: 50, description: 'Most hits to return (count/files still count every hit)' },
        context: { type: 'integer', minimum: 0, maximum: 10, default: 0, description: 'Lines around each hit (not with count or files)' },
        count: { type: 'boolean', default: false, description: 'Matching lines per file, all of them, not cut by max; not with files or context' },
        files: { type: 'boolean', default: false, description: 'File names (JSON still {files:[{file,count}], total}); not with count or context' },
      },
      required: ['query'],
    },
    run: (ctx, a, signal) => {
      // b737: a string `ext` was dropped (all extensions searched); refuse it, as any bad argument
      if (a.ext !== undefined && !Array.isArray(a.ext)) throw new QueryError('invalid', 'ext must be an array of extensions, e.g. [".ts"]');
      if (a.any !== undefined && (!Array.isArray(a.any) || a.any.some((t) => typeof t !== 'string'))) {
        throw new QueryError('invalid', 'any must be an array of strings');
      }
      return searchContent(ctx, {
        query: stringArg(a, 'query'),
        any: Array.isArray(a.any) ? a.any.map(String) : undefined,
        regex: a.regex === true,
        caseSensitive: a.case === true,
        word: a.word === true,
        ext: Array.isArray(a.ext) ? a.ext.map(String) : undefined,
        max: numberArg(a, 'max'),
        context: numberArg(a, 'context'),
        count: a.count === true,
        files: a.files === true,
        signal,
      });
    },
  },
  {
    name: 'show',
    description:
      'Return the source of a function, a line range or a whole file. Target is path, path#name, path#Class.method, ' +
      'path#L10 or path#L10-L20; a .json, .md or .c4 file also path#a › b (a key, heading or plan element), a plan file ' +
      'also outside the repo (the path plan_show gives); other files only when scanned and inside the repo.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'path, path#name, path#Class.method, path#L10 or path#L10-L20, or path#a › b for a .json, .md or .c4 file' },
        max_lines: { type: 'integer', minimum: 1, maximum: 400, default: 400, description: 'Most lines to return' },
      },
      required: ['target'],
    },
    run: (ctx, a) => showTarget(ctx, stringArg(a, 'target'), { maxLines: numberArg(a, 'max_lines') }),
  },
  {
    name: 'plan_show',
    description:
      'One plan element (container, subregion, component, function, store, record, ...) by uid, fqn, local id or name, or the owner of a file (path, path#name, path:LINE; adds forFile): its plan fields; ' +
      'for a store what its reader finds (code); for a record the code record it matches (record: file, lines, its fields with ' +
      'type, pk, nullable, FK table.column, on delete, the plan field each matches, and the field differences); ' +
      'and, for a c-item of the map, its tests: run (attached to it or below it, each with level, target, file, line and ' +
      'a run command {command, cwd}), toWrite (test blocks of the plan no test case matches yet) and touches (attached ' +
      'elsewhere, reaching it).',
    inputSchema: {
      type: 'object',
      properties: { target: { type: 'string', description: 'Plan element: uid, fqn, local id or name' } },
      required: ['target'],
    },
    run: (ctx, a) => planShowJson(showPlanElement(ctx, stringArg(a, 'target'))),
  },
  {
    name: 'outline',
    description:
      'List every function, class and method of one scanned file. Methods are nested under their class; ' +
      'functions declared inside a function are nested under it as outer.inner; ' +
      'top-level const/let/var values (TS/JS) and module-level assignments (Python) are listed as kind value; ' +
      'each shows lines and owning component. A file only a storage reader reads (a .sql migration of a plan store) ' +
      'lists its records (tables) with their fields (columns). A .json file lists its keys (array elements that are ' +
      'objects as [i]), a .md file its headings, a .c4 file its plan elements and test blocks (kinds key, heading, the ' +
      'plan kind, test), named a › b.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Repo-relative path of a scanned source file, a migration file, or a .json, .md or .c4 file' } },
      required: ['path'],
    },
    run: (ctx, a) => outlineFile(ctx, stringArg(a, 'path')),
  },
  {
    name: 'deps',
    description:
      'Show what a container, subregion or component uses and what uses it, plus declared plan relations. ' +
      'Id is a uid, id, fqn, local id or title, or a repo folder path (the element that claims it; the result has viaFolder). files: true adds usesFiles / usedByFiles, each arrow with the import ' +
      'lines behind it ({file, line, spec, kind, target, names}). compare: a stored snapshot ref adds compare, per ' +
      'target box the weight then -> now (new, gone, changed, same); old files are mapped onto today\'s plan boxes.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Container, subregion or component: uid, id, fqn, local id or title' },
        files: { type: 'boolean', description: 'Add the import lines behind each arrow (usesFiles, usedByFiles)' },
        compare: {
          type: 'string',
          description: 'Stored snapshot ref (latest, prev, oldest, an id, a commit prefix, YYYY-MM-DD): the arrows then -> now',
        },
      },
      required: ['id'],
    },
    run: (ctx, a) =>
      depsOf(ctx, stringArg(a, 'id'), { files: a.files === true, compare: typeof a.compare === 'string' ? a.compare : undefined }),
  },
  {
    name: 'calls',
    description:
      'List the functions a function or method calls: {target, calls: [{name, file, line, resolved}], unresolved, external}. ' +
      'Only traced calls are listed (same file, imported from a repo file, method of a known class or namespace); ' +
      'unresolved and external calls are counted, never guessed.',
    inputSchema: {
      type: 'object',
      properties: { function: { type: 'string', description: 'path#name, or a function / Class.method name found in one file' } },
      required: ['function'],
    },
    run: (ctx, a) => callsOf(ctx, stringArg(a, 'function')),
  },
  {
    name: 'callers',
    description:
      'List the functions that call a function or method: {target, callers: [{name, file, line, column, resolved, sites}], ' +
      'unresolved, otherUses}. One entry per caller: line and column are its first call site of the function (1-based; column in ' +
      'UTF-16 units, at the called name), sites every call site of that caller. ' +
      '<module> is the caller of calls outside any named function. unresolved counts untraced calls of the same name ' +
      'elsewhere (possible callers). otherUses counts the places that use it without a call (passed as a value or ' +
      'exported): refs lists them.',
    inputSchema: {
      type: 'object',
      properties: { function: { type: 'string', description: 'path#name, or a function / Class.method name found in one file' } },
      required: ['function'],
    },
    run: (ctx, a) => callersAndUses(ctx, stringArg(a, 'function')),
  },
  {
    name: 'refs',
    description:
      'List every place a function, method, top-level value, class or type is defined, imported, called, used or exported, ' +
      'also through re-exports: {target, files, total, refs: [{file, line, column, kind, caller}], unproven}. ' +
      'kind is definition, import, call, use, type or export (type and export: values, classes and types, which have ' +
      'target.kinds and work in TypeScript/JavaScript and Python). unproven is the same name, not traced; not in total. ' +
      'Use refs before renaming; edit rename to rename. ' +
      'A CSS class (.ad-box), id (#main) or data- attribute ([data-ad-id]) lists its places in css/scss/less, html and ' +
      'templates, JSX and JS strings (classList, querySelector, dataset ...): kind definition = a css selector, use = the ' +
      'rest; each site has via (how it was read); target has type and no kinds; names built from parts are unproven. ' +
      'The CLI renames them: c4mp edit rename .ad-box ad-card (proven places only).',
    inputSchema: {
      type: 'object',
      properties: {
        function: {
          type: 'string',
          description: 'path#name, or the name of a function, Class.method, value, class or type found in one file; or .class, #id, [data-name]',
        },
        kind: { type: 'string', enum: [...REF_KINDS], description: 'Only this kind' },
      },
      required: ['function'],
    },
    run: (ctx, a) => refsAnyOf(ctx, stringArg(a, 'function'), { kind: a.kind as RefSite['kind'] | undefined }),
  },
];

/** A failure whose reply text is `body` (isError), not errorJson: a refusal shaped as the CLI prints it with --json (sim tools). */
class ToolError extends Error {
  readonly body: object;

  constructor(body: object) {
    super('tool error');
    this.name = 'ToolError';
    this.body = body;
    Object.setPrototypeOf(this, ToolError.prototype);
  }
}

/**
 * Result of one tool call: the object as JSON text; a QueryError becomes an isError result whose text is errorJson,
 * a ToolError one whose text is its body.
 */
function reply(run: () => object | Promise<object>): ToolReply | Promise<ToolReply> {
  const fail = (err: unknown): ToolReply => {
    // b775: the version is a sibling key at the MCP layer only (errorJson is the CLI's --json error contract, unchanged)
    // A ToolError body (the sim tools' refusals) stays byte-equal to the CLI's --json text: that parity is pinned by tests.
    if (err instanceof ToolError) return { content: [{ type: 'text', text: formatJson(err.body) }], isError: true };
    if (!(err instanceof QueryError)) throw err;
    const version = TOOL_VERSION.split('@')[1];
    return { content: [{ type: 'text', text: JSON.stringify({ ...errorJson(err), version }) }], isError: true };
  };
  const ok = (value: object): ToolReply => ({ content: [{ type: 'text', text: formatJson(value) }] });
  try {
    const value = run();
    // b734: search with regex answers through a worker (a Promise); the other tools stay synchronous
    return value instanceof Promise ? value.then(ok, fail) : ok(value);
  } catch (err) {
    return fail(err);
  }
}

/** A sim read as the CLI's `read` runs it: an unexpected throw (no project, unreadable plan) is an `invalid` refusal. */
function simRead(command: string, body: () => object): object {
  try {
    return body();
  } catch (err) {
    if (err instanceof ToolError || err instanceof QueryError) throw err;
    throw new ToolError(simReadError(command, { error: errorText(err) }, 'invalid'));
  }
}

/**
 * T6b (b768): one MCP sim write as the CLI's runGuardedWrite runs it. `yes` (boolean, default false): dry run unless
 * true. `op` is the Simulation editing call (every guard is the service's: only sim/ files, changed since read,
 * exclusive create). The reply = simWriteJson, the CLI's `--json` object; a refusal, or a throw (thrownOutcome, as the
 * CLI's emitThrown), is that object with isError. A `yes` that is not a boolean is a QueryError (invalid), nothing runs.
 */
function simWriteReply(repoRoot: string, command: string, args: Args, op: (yes: boolean) => SimOpOutcome): object {
  if (args.yes !== undefined && typeof args.yes !== 'boolean') throw new QueryError('invalid', 'yes must be true or false');
  const yes = args.yes === true;
  let outcome: SimOpOutcome;
  try {
    // b715: a write reads, checks and writes under the project write lock, as a CLI write command does.
    outcome = yes ? withProjectWriteLock(writeLockProjectDir(repoRoot), () => op(yes)) : op(yes);
  } catch (err) {
    outcome = thrownOutcome(err);
  }
  const json = simWriteJson(command, outcome, yes);
  if (!json.ok) throw new ToolError(json);
  return json;
}

/**
 * A tool that reads the repo itself (check, status: their own plan and findings over the context's scan session; sim_list,
 * sim_show: no scan; sim_apply, sim_remove: write through Simulation editing) instead of using the cached QueryContext.
 * `session()` = the current context's scan session (fresh, see buildTools), undefined when no context could be built.
 */
interface RepoTool {
  name: string;
  description: string;
  inputSchema: object;
  run(repoRoot: string, cli: Partial<C4pmConfig>, args: Args, session: () => ScanSession | undefined): object;
}

const SEVERITIES = MIN_SEVERITIES;

const REPO_TOOLS: RepoTool[] = [
  {
    name: 'check',
    description:
      'Check the .c4 plan against the code: the findings (severity, rule, id, message) of `' + CMD_NAME + ' check`, ' +
      'same array as `' + CMD_NAME + ' check --format json` (acknowledged findings marked "acknowledged": true). ' +
      'group, include_acknowledged: false and all: false shape it like the text check; link_drift: true adds the git rule link-drift. {"plan": false, "findings": []} when the repo has no .c4 files.',
    inputSchema: {
      type: 'object',
      properties: {
        min_severity: { type: 'string', enum: SEVERITIES, default: 'info', description: 'Hide findings below this level' },
        sprint: { type: 'string', description: 'Only plan items of this sprint' },
        group: {
          type: 'boolean', default: false,
          description: 'true: {rows, hidden, acknowledged, staleAcks} instead of the array; rows group the file#name findings of one ' +
            'severity + rule + file as the text check does ({severity, rule, key, ids, count, message, findings})',
        },
        include_acknowledged: {
          type: 'boolean', default: true,
          description: 'false: leave out the findings acknowledged.json covers; true (default) lists them with "acknowledged": true',
        },
        all: {
          type: 'boolean', default: true,
          description: 'false: leave out the info findings (as the text check does without --all); true (default) lists them, as --format json',
        },
        link_drift: {
          type: 'boolean', default: false,
          description: 'true: also run the git rule link-drift (info), as check --link-drift: a link whose file or function changed by ' +
            'at least linkDrift.lines lines since it was linked; its acks are then checked (without it they are not checked, never stale). ' +
            'Reads git; with group: true the object adds linkDrift {checked, note, ms, findings}',
        },
      },
    },
    run: (repoRoot, cli, a, session) => {
      const minSeverity = a.min_severity === undefined ? undefined : stringArg(a, 'min_severity');
      if (minSeverity !== undefined && !SEVERITIES.includes(minSeverity as Severity)) {
        throw new QueryError('invalid', `min_severity must be one of ${SEVERITIES.join(', ')}`);
      }
      const sprint = a.sprint === undefined ? undefined : stringArg(a, 'sprint');
      const view = { group: boolArg(a, 'group'), includeAcknowledged: boolArg(a, 'include_acknowledged'), all: boolArg(a, 'all') };
      // b1170: link_drift = check --link-drift; runCheck tells collectFindings, so its acks count as checked (b1171)
      const linkDrift = boolArg(a, 'link_drift') === true;
      const result = runCheck(repoRoot, cli, {
        sprint, minSeverity: minSeverity as Severity | undefined, session: session(), ...(linkDrift ? { linkDrift: true } : {}),
      });
      // result.findings already holds plan + board findings (collectFindings), like `c4pm check`; FIND-4: the defaults keep that array.
      return result ? checkView(result, view) : { plan: false, findings: [] };
    },
  },
  {
    name: 'status',
    description:
      'Summary of the repo as `' + CMD_NAME + ' status` sees it: snapshot size, stored history, plan findings by severity ' +
      'and the effective config (languages, ignore).',
    inputSchema: { type: 'object', properties: {} },
    run: (repoRoot, cli, _a, session) => runStatus(repoRoot, cli, { session: session() }),
  },
  {
    name: 'release_list',
    description:
      'The releases of the repo (release notes file, releases board, git tags, this branch), as `' + CMD_NAME +
      ' release list --json`: next, planned and past releases with their items and marks. With `release` (a version, ' +
      '"next" or a releases-board item id): that one with branch, cut and problems, as `' + CMD_NAME + ' release show --json`. ' +
      'Read-only.',
    inputSchema: {
      type: 'object',
      properties: { release: { type: 'string', description: 'A version, "next" or a releases-board item id; default: the list' } },
    },
    run: (repoRoot, cli, a) => {
      if (a.release === undefined) {
        return { ok: true, command: 'release list', ...(listReleases(repoRoot, cli) ?? { releases: [], note: NO_RELEASES }) };
      }
      const release = showRelease(repoRoot, cli, stringArg(a, 'release'));
      if ('code' in release) {
        throw new ToolError({ ok: false, command: 'release show', error: { code: release.code, message: release.message } });
      }
      return { ok: true, command: 'release show', ...release };
    },
  },
  {
    name: 'plan_suggest_links',
    description:
      'Code links to suggest for the plan elements that have none (containers, components, planned functions, classes, methods ' +
      'and types), or for one element (any kind, linked or not), as `' + CMD_NAME + ' plan suggest [element] --json`: ' +
      '{minScore, suggestions: [{id, kind, title, candidates: [{path, score, reasons}]}]}, up to top candidates each (a folder dir/, ' +
      'a file or file#symbol), score 0 to 1. ops: true answers instead the plan apply ops file of the best candidate per element ' +
      '(as --ops): {schemaVersion: 1, ops: [{op: "link", target, path}]}; accept it with `' + CMD_NAME + ' plan apply`. ' +
      'Review before accepting: a weak best candidate is a guess. Read-only. No .c4 files: {suggestions: [], note} ({schemaVersion: 1, ops: []} with ops).',
    inputSchema: {
      type: 'object',
      properties: {
        element: { type: 'string', description: 'Only this plan element (uid, fqn, local id or name; any kind, linked or not); default: every unlinked one' },
        top: { type: 'integer', minimum: 1, default: DEFAULT_SUGGEST_TOP, description: 'Most candidates per element' },
        min_score: { type: 'number', minimum: 0, maximum: 1, default: 0, description: 'Leave out candidates scoring below this' },
        ops: { type: 'boolean', default: false, description: 'true: the plan apply ops file of the best candidates instead of the list' },
      },
    },
    run: (repoRoot, cli, a, session) => {
      // b1170: plan suggest's service with the context's scan session (no second scan); its PlanState is read-only here
      const element = a.element === undefined ? undefined : stringArg(a, 'element');
      const top = a.top === undefined ? DEFAULT_SUGGEST_TOP : Number(a.top);
      if (!Number.isInteger(top) || top < 1) throw new QueryError('invalid', 'top must be a whole number >= 1');
      const minScore = a.min_score === undefined ? 0 : Number(a.min_score);
      if (typeof a.min_score === 'boolean' || !Number.isFinite(minScore) || minScore < 0 || minScore > 1) {
        throw new QueryError('invalid', 'min_score must be a number from 0 to 1');
      }
      const ops = boolArg(a, 'ops') === true;
      const s = session();
      const result = planSuggestService(repoRoot, cli, { ...(element !== undefined ? { element } : {}), top, minScore, ...(s ? { session: s } : {}) });
      if (result === null) return ops ? { schemaVersion: 1, ops: [] } : { suggestions: [], note: NO_PLAN_MESSAGE };
      if ('code' in result) throw new ToolError({ ok: false, command: 'suggest', error: result });
      return ops ? result.ops : { minScore: result.minScore, suggestions: result.suggestions };
    },
  },
  {
    name: 'sim_list',
    description:
      'The s-items (simulations: flows and journeys) of the repo, as `' + CMD_NAME + ' sim list --json`: {sims, issues, notes}; each ' +
      'sim has id, kind, title, steps (flow) or stages (journey) count, person and file; issues = files that do not parse. ' +
      'Read-only.',
    inputSchema: {
      type: 'object',
      properties: { kind: { type: 'string', enum: ['flow', 'journey'], description: 'Only this kind' } },
    },
    run: (repoRoot, _cli, a) => {
      const kind = a.kind === undefined ? undefined : stringArg(a, 'kind');
      return simRead('sim list', () => {
        const listed = listSims(repoRoot, planNoScan(repoRoot), { kind });
        if ('error' in listed) throw new ToolError(simReadError('sim list', listed));
        return listed;
      });
    },
  },
  {
    name: 'sim_show',
    description:
      'One s-item, as `' + CMD_NAME + ' sim show <id> --json`: every step or stage with its targets, call ends and rows records ' +
      'resolved against the plan (kind, fqn, title, uid; a code target path#name as code, a ref nothing names as null). ' +
      'An unknown id is an error (not-found) listing the ids. Read-only.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'The s-item id, e.g. s-1' } },
      required: ['id'],
    },
    run: (repoRoot, _cli, a) => {
      const id = stringArg(a, 'id');
      return simRead('sim show', () => {
        const shown = showSim(repoRoot, planNoScan(repoRoot), id);
        if ('error' in shown) throw new ToolError(simReadError('sim show', shown));
        return shown;
      });
    },
  },
  {
    name: 'sim_apply',
    description:
      'Create or change s-items from one sim apply spec (the content of a `' + CMD_NAME + ' sim apply` file: {sims: [...]}, see ' +
      '"Simulations (s-items)" of the guide), as `' + CMD_NAME + ' sim apply <file> --json`: {ok, command, dryRun, written, file, ' +
      'changes, minted?, error}. Refs are stored as uids; a code path#name not in the plan yet is first added to it (a done function under the component that owns its file, owner from `owner` or that component) in the same write, so it writes ' + DATA_DIR + '/projects/<id>/sim/ (' + LEGACY_DATA_DIR + ' in an old repo) and, then, the plan .c4 files; dry run unless yes is true. A refusal (a bad spec, ' +
      'a ref nothing names) is the same object with ok false, error {code, message, reasons} and isError.',
    inputSchema: {
      type: 'object',
      properties: {
        spec: { type: 'object', description: '{"sims": [...]}: each entry an s-item as in its file; no id = new (next ids), an id replaces that s-item whole' },
        yes: { type: 'boolean', default: false, description: 'Write the change; false (default) = dry run, nothing written' },
        owner: { type: 'string', description: "Owner of code a ref adds to the plan; default: the owning component's owner" },
      },
      required: ['spec'],
    },
    run: (repoRoot, _cli, a) => simWriteReply(repoRoot, 'sim apply', a, (yes) => applySimFile(repoRoot, a.spec, yes, typeof a.owner === 'string' ? a.owner : undefined)),
  },
  {
    name: 'sim_remove',
    description:
      'Remove one s-item, as `' + CMD_NAME + ' sim remove <id> --json`: {ok, command, dryRun, written, file, changes, error}. ' +
      'Refused (isError) while a journey stage names it, or when the id is unknown (not-found). Writes only ' +
      DATA_DIR + '/projects/<id>/sim/ (' + LEGACY_DATA_DIR + ' in an old repo); dry run unless yes is true.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The s-item id, e.g. s-1' },
        yes: { type: 'boolean', default: false, description: 'Write the change; false (default) = dry run, nothing written' },
      },
      required: ['id'],
    },
    run: (repoRoot, _cli, a) => {
      const id = stringArg(a, 'id');
      return simWriteReply(repoRoot, 'sim remove', a, (yes) => removeSim(repoRoot, id, yes));
    },
  },
];

/** `view_path`: the exported view page of the repo's project, as Project & scan's viewPageInfo answers it (read-only). */
function viewPathTool(repoRoot: string): ToolDef {
  return {
    name: 'view_path',
    description:
      'Where the exported view page (the interactive map of the repo) is, and whether and when it was last written. ' +
      'Does not generate it.',
    inputSchema: { type: 'object', properties: {} },
    handler: () => ({ content: [{ type: 'text', text: formatJson(viewPageInfo(repoRoot)) }] }),
  };
}

/**
 * `bug_report` (b775): the same report as `c4mp bug-report --json` plus its Markdown and the prefilled issue link.
 * Read-only: writes nothing, sends nothing, opens nothing; the agent shows the text to the person, who opens the link.
 */
function bugReportTool(repoRoot: string): ToolDef {
  return {
    name: 'bug_report',
    description:
      'Read-only; sends nothing and writes nothing. Returns {report, markdown, issueUrl, note}: the bug report of this c4mp ' +
      '(version, node, os, the last internal error, config key names, repo counts; no source text, no file or element names) ' +
      'as an object and as Markdown, and a prefilled GitHub new-issue link {url, truncated}. SHOW the person the whole markdown ' +
      'and ask before they share it; the person opens the link, you do not.',
    inputSchema: { type: 'object', properties: {} },
    handler: () => {
      const report = buildBugReport(repoRoot, { lastError: readLastError(repoRoot) });
      const link = issueUrl({ ...report, message: report.lastError?.message, argv: report.lastError?.argv });
      const body = { report, markdown: renderBugReportMarkdown(report), issueUrl: link,
        note: 'c4mp sent nothing; show the text to the person; they open the link' };
      return { content: [{ type: 'text', text: formatJson(body) }] };
    },
  };
}

/**
 * Tools for one repo. The context is built on the first call and rebuilt when the fingerprint says the tree changed.
 * Callers (T7c) pass the same `cli` overrides as the CLI's buildCliConfig, and may pass a context they already built
 * (with its fingerprint, see withFingerprint) so the first call does not scan again.
 */
export function buildTools(repoRoot: string, cli: Partial<C4pmConfig>, initial?: QueryContext): ToolDef[] {
  let ctx: QueryContext | null = initial ?? null;

  const current = (): QueryContext => {
    if (!ctx) return (ctx = withFingerprint(loadQueryContext(repoRoot, { cli })));
    const { state, now } = staleness(ctx);
    // SCAN-4: a plan-only edit keeps the scan session; the fingerprints read before the rebuild (a change during it is
    // seen next call)
    if (state === 'plan') ctx = withFingerprint(loadQueryContext(repoRoot, { cli, session: ctx.session }), now);
    else if (state === 'code') ctx = withFingerprint(loadQueryContext(repoRoot, { cli }), now);
    return ctx;
  };
  /** The current context's scan session; undefined when the context cannot be built (check / status then scan, as before). */
  const session = (): ScanSession | undefined => {
    try {
      return current().session;
    } catch {
      return undefined;
    }
  };

  const queryTools: ToolDef[] = QUERY_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
    handler: (args: Args, call?: ToolCall) => reply(() => t.run(current(), args, call?.signal)),
  }));
  const repoTools: ToolDef[] = REPO_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
    handler: (args: Args) => reply(() => t.run(repoRoot, cli, args, session)),
  }));

  return [...queryTools, viewPathTool(repoRoot), bugReportTool(repoRoot), ...repoTools];
}
