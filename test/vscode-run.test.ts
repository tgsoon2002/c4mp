import { runCli } from './helpers/runCli';
import { failureLine, failureLog, runC4mp } from '../editors/vscode/src/runC4mp';
import { movingToPackNote } from '../src/languages/builtin';

const node = { command: process.execPath, args: ['-e'] };
const opts = { cwd: process.cwd(), timeoutMs: 10000 };

describe('failureLine (b1279 bug 6)', () => {
  const note = movingToPackNote('rust');   // the real notice; c4mp prints it on stderr, before the reason
  it.each([
    ['the error line of stderr, not the notice before it', { stdout: 'scanned', stderr: `${note}\nerror: no item 'b9'\n` }, "error: no item 'b9'"],
    ['the language notice in the words of 0.12.0', { stdout: 'no element matches', stderr: 'rust moves to a language pack in the next release: run `c4mp languages add rust` (the built-in copy keeps working in this release)\n' }, 'no element matches'],
    ['stderr without the word error', { stdout: '', stderr: '\nno such item\nmore' }, 'no such item'],
    ['stdout when stderr is empty', { stdout: "\nno component owns 'a.ts'\nmore", stderr: '' }, "no component owns 'a.ts'"],
    ['stdout when stderr holds only notices', { stdout: 'no element matches', stderr: `${note}\nnote: x\nwarning: y\n` }, 'no element matches'],
    ['a notice when there is nothing else', { stdout: '', stderr: 'warning: y\n' }, 'warning: y'],
    ['no stdout given', { stderr: 'bad' }, 'bad'],
    ['the fallback', { stdout: '', stderr: '' }, 'c4mp failed'],
  ])('%s', (_n, r, want) => expect(failureLine(r)).toBe(want));
  it('a fallback of the caller', () => expect(failureLine({ stderr: '' }, 'c4mp view failed')).toBe('c4mp view failed'));
  it('the real `plan show` of an unknown file', () => {
    const r = runCli(['plan', 'show', 'no/such/file.ts']);
    expect(r.status).not.toBe(0);
    expect(failureLine(r)).toBe("no element matches 'no/such/file.ts'");
  });
});

describe('failureLog (b1285): what the C4MP output shows of a failed run', () => {
  const note = movingToPackNote('rust');
  it.each([
    ['the reason on stdout', { stdout: "no component owns 'a.ts'\nmore\n", stderr: '' }, "no component owns 'a.ts'\nmore"],
    ['a notice on stderr and the reason on stdout', { stdout: 'no element matches\n', stderr: `${note}\n` }, `${note}\nno element matches`],
    ['the reason on stderr: stdout is left out', { stdout: 'scanned 9 files', stderr: 'error: bad\nat line 3\n' }, 'error: bad\nat line 3'],
    ['nothing printed', { stdout: '', stderr: '' }, 'c4mp failed'],
  ])('%s', (_n, r, want) => expect(failureLog(r)).toBe(want));
  it('a very long stdout is cut', () => expect(failureLog({ stdout: 'x'.repeat(9000), stderr: '' })).toHaveLength(4000));
});

describe('runC4mp', () => {
  it('exit 0 keeps stdout', async () => {
    const r = await runC4mp(node, ['process.stdout.write("hi")'], opts);
    expect(r).toEqual({ code: 0, stdout: 'hi', stderr: '' });
  });
  it('exit 1 keeps stderr', async () => {
    const r = await runC4mp(node, ['process.stderr.write("bad"); process.exit(1)'], opts);
    expect(r.code).toBe(1);
    expect(r.stderr).toBe('bad');
  });
  it('time-out kills and rejects', async () => {
    await expect(runC4mp(node, ['setInterval(()=>{},1000)'], { ...opts, timeoutMs: 300 })).rejects.toThrow(/timed out after 0 s|timed out after/);
  });
  it('output cap rejects', async () => {
    const code = 'const b=Buffer.alloc(1<<20,97);let i=0;(function w(){while(i<20){i++;if(!process.stdout.write(b))return process.stdout.once("drain",w)}})()';
    await expect(runC4mp(node, [code], opts)).rejects.toThrow('output too large');
  });
  it('removes C4MP_DEBUG from the child env', async () => {
    process.env.C4MP_DEBUG = '1';
    const r = await runC4mp(node, ['process.stdout.write(String(process.env.C4MP_DEBUG))'], opts);
    delete process.env.C4MP_DEBUG;
    expect(r.stdout).toBe('undefined');
  });
  it('appends extraArgs after args, one argv entry each, no shell splitting', async () => {
    const r = await runC4mp(node, ['process.stdout.write(JSON.stringify(process.argv.slice(1)))', '--'], { ...opts, extraArgs: ['--ignore', 'a b;c', '--lang=ts'] });
    expect(JSON.parse(r.stdout)).toEqual(['--ignore', 'a b;c', '--lang=ts']);
  });
});
