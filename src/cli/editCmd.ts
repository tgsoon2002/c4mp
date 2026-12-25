/**
 * Phase 32 (ED-2, b669): `c4mp edit replace / insert / remove <path#name>`: edit code by name through the code edit
 * service (src/services/codeEdit.ts). The new text comes from --from <file> or stdin. Dry run unless --yes.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Command } from 'commander';
import { addExamples, addRepo, addScanOptions, collectValues } from '../cliHelp';
import { cmdError, emitResult, failedReport, readStdinText, runAction, withQuietLogs } from './common';
import type { Opts, PlanEditDeps, WriteReport } from './common';
import { runCodeEdit } from '../services/codeEdit';
import type { CodeEditOp, CodeEditRequest, CodeEditWhere } from '../services/codeEdit';
import { runCodeRename } from '../services/codeRename';
import { runTextReplace } from '../services/textReplace';
import { isWebRenameTarget, runWebRename } from '../services/webRename';
import { errorText } from '../util/text';

const PLACEMENTS: CodeEditWhere[] = ['after', 'before', 'into'];

/** The new text: --from <file> (relative to the working folder, or absolute), else stdin; a TTY stdin without --from is refused. */
function newText(opts: Opts): string | { error: string } {
  if (typeof opts.from === 'string') {
    const file = path.resolve(opts.from);
    try {
      return fs.readFileSync(file, 'utf8');
    } catch (err) {
      return { error: `cannot read --from ${opts.from}: ${errorText(err)}` };
    }
  }
  if (process.stdin.isTTY) return { error: 'give --from <file> or pipe the new text' };
  return readStdinText();
}

function runEdit(op: CodeEditOp, target: string, opts: Opts, deps: PlanEditDeps): WriteReport {
  const command = `edit ${op}`;
  const req: CodeEditRequest = { op, target };
  if (op === 'insert') {
    const given = PLACEMENTS.filter(p => opts[p] === true);
    if (given.length !== 1) return failedReport(command, opts, cmdError('invalid', 'edit insert needs exactly one of --after, --before, --into'));
    req.where = given[0];
  }
  if (op !== 'remove') {
    const text = newText(opts);
    if (typeof text !== 'string') return failedReport(command, opts, cmdError('invalid', text.error));
    req.text = text;
  }
  return runCodeEdit(opts.repo as string, deps.buildCliConfig(opts), req, { yes: opts.yes === true });
}

/** edit rename: the code rename service (Phase 32, ED-4): proven sites always, unproven ones only with --all-matches. */
function runEditRename(target: string, newName: string, opts: Opts, deps: PlanEditDeps): WriteReport {
  // b1311: .class, #id and [data-name] go to the web names rename (proven places only, no code scan)
  if (isWebRenameTarget(target)) {
    return runWebRename(opts.repo as string, deps.buildCliConfig(opts), { target, newName }, { yes: opts.yes === true });
  }
  return runCodeRename(
    opts.repo as string,
    deps.buildCliConfig(opts),
    { target, newName, allMatches: opts.allMatches === true },
    { yes: opts.yes === true },
  );
}

/** edit replace-text: literal text in many files (CSS classes, prefixes, labels). */
function runEditReplaceText(old: string, neu: string, opts: Opts, deps: PlanEditDeps): WriteReport {
  const paths = Array.isArray(opts.path) ? (opts.path as string[]) : [];
  return runTextReplace(
    opts.repo as string,
    deps.buildCliConfig(opts),
    {
      old,
      new: neu,
      word: opts.word === true,
      ignoreCase: opts.ignoreCase === true,
      ext: typeof opts.ext === 'string' ? opts.ext.split(',') : undefined,
      path: paths.length > 0 ? paths : undefined,
    },
    { yes: opts.yes === true },
  );
}

/** The options every edit subcommand shares, then its action. */
function editSubcommand(cmd: Command, op: CodeEditOp | 'rename' | 'replace-text', deps: PlanEditDeps, examples: string[]): Command {
  const sub = addScanOptions(
    addRepo(cmd)
      .option('--yes', 'write the change; without it only the diff is printed')
      .option('--json', 'print one JSON object instead of text'),
    // No --ignore: an edit names its file, it is not limited to scanned files (ED-3).
    ['lang', 'tests'],
  ).action((...args: unknown[]) => {
    // commander passes the positionals, then the options, then the command: <target> or <target> <newName> or <old> <new>.
    const opts = args[args.length - 2] as Opts;
    const [target, newName] = args as string[];
    runAction(opts, `edit ${op}`, () => emitResult(opts, withQuietLogs(() => (
      op === 'replace-text' ? runEditReplaceText(target, newName, opts, deps)
        : op === 'rename' ? runEditRename(target, newName, opts, deps)
          : runEdit(op, target, opts, deps)
    ))));
  });
  return addExamples(sub, examples);
}

/** Register `c4mp edit` and its subcommands. Call before the summary loop in bin/cli.ts. */
export function registerEditCommands(program: Command, deps: PlanEditDeps): void {
  const edit = program
    .command('edit')
    .description(
      'Edit code by name (replace, insert, remove, rename) or replace a literal text in many files (replace-text). ' +
        'A target is a function, class, method or test, as in c4mp show (path#name, path#Class.method, ' +
        'path#describe > it). ' +
        'A test target is its whole it(...) statement; removing one also removes the plan test block naming it. ' +
        'The new text comes from --from <file> or stdin. Refused when the edit adds parse errors. ' +
        'Dry run unless --yes. A text that starts with - needs -- before it. ' +
        'Run c4mp edit <command> --help for details',
    );

  editSubcommand(
    edit.command('replace <target>')
      .description('Replace exactly the lines c4mp show prints for <target> (its doc comment and decorators stay). Dry run unless --yes')
      .option('--from <file>', 'read the new text from this file (relative to the working folder, or absolute); default stdin'),
    'replace', deps,
    [
      'c4mp edit replace src/a.ts#login --repo . --from /tmp/login.ts         dry run: the diff',
      "printf 'export function f() {}\\n' | c4mp edit replace src/a.ts#f --repo . --yes",
    ],
  );

  editSubcommand(
    edit.command('insert <target>')
      .description('Insert new text next to <target>: --after it, --before it (above its doc comment), or --into a class or describe (at the end of its body). Dry run unless --yes')
      .option('--after', 'insert below the element')
      .option('--before', 'insert above the element, its doc comment and decorators')
      .option('--into', 'insert at the end of the body (the target is a class or a describe)')
      .option('--from <file>', 'read the new text from this file (relative to the working folder, or absolute); default stdin'),
    'insert', deps,
    [
      'c4mp edit insert src/a.ts#login --after --repo . --from /tmp/logout.ts',
      "c4mp edit insert 'test/a.test.ts#login' --into --repo . --from /tmp/case.ts --yes",
    ],
  );

  editSubcommand(
    edit.command('remove <target>')
      .description('Remove <target> with the doc comment, decorator and bare export lines directly above it. A test case also takes the plan test block whose case names it. Dry run unless --yes'),
    'remove', deps,
    [
      'c4mp edit remove src/a.ts#oldHelper --repo .              dry run: the diff',
      "c4mp edit remove 'test/a.test.ts#login > rejects' --repo . --yes   code and plan",
    ],
  );

  editSubcommand(
    edit.command('rename <target> <newName>')
      .description('Rename a function, method, test case, or a top-level value, class, interface, type or enum (those: TypeScript/JavaScript and Python). <newName> is the new last segment only. Changes the definition and every proven call, import, use and re-export, plus plan links, test cases and the c-item naming it. Same-name places that are not proven are listed, not edited; refused when the new name is taken or would mean something else, and when one file has a function and a type of that name. Not for class fields, enum members and local variables. A CSS class (.ad-box), id ("#main") or data- attribute ([data-ad-id]) is renamed in css, html, templates, JSX and JS strings at its proven places (classList, querySelector, dataset ...); <newName> may leave out the sign; refused when the new name is already used; places that are not proven are listed as check by hand. Dry run unless --yes')
      .option('--all-matches', 'also rename the unproven same-name calls (you take the risk)'),
    'rename', deps,
    [
      'c4mp edit rename src/a.ts#login signIn --repo .          dry run: the diff and the sites',
      "c4mp edit rename 'src/a.ts#Box.add' put --repo . --yes   code and plan",
      'c4mp edit rename src/types.ts#Order Purchase --repo .    a type, in every file that uses it',
      "c4mp edit rename .ad-box ad-card --repo .                a CSS class (an id: '#main' hero; a data- name: '[data-ad-id]' data-ad-key)",
    ],
  );

  editSubcommand(
    edit.command('replace-text <old> <new>')
      .description(
        'Replace a literal text in many files (CSS classes, prefixes, data- attributes, labels). ' +
          'Case-sensitive by default. Dry run unless --yes. A text that starts with - needs -- before it, and the options before that --',
      )
      .option(
        '--word',
        'whole-word match, same rule as search --word (ad-box does not match ad-box-large or my-ad-box)',
      )
      .option('--ignore-case', 'match without regard to case (default: case-sensitive, because it writes)')
      .option('--ext <list>', 'only these extensions, comma separated (e.g. .css,.html)')
      .option(
        '--path <folder-or-file>',
        'only this file, or files under this folder (repeatable; path-segment aware: src/a does not take src/ab)',
        collectValues,
        [] as string[],
      ),
    'replace-text', deps,
    [
      'c4mp edit replace-text ad-box ad-card --repo . --ext .css,.html     dry run: the diff',
      'c4mp edit replace-text --word --path src/ui --repo . --yes -- -foo -bar     a text with - first: the options go before --',
    ],
  );
}
