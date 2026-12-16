import * as fs from 'fs';
import * as path from 'path';
import { runSnapshot } from '../src/pipeline';
import { generateC4 } from '../src/c4/generate';
import { checkPlan } from '../src/c4/check';
import { parseC4, parsePlanTexts } from '../src/plan/parser';
import { scannedContainerFor } from '../src/plan/standIn';
import { tmpDir, makeTree } from './helpers/tmp';

// Stress run of 3/12/2026 (b1102) and stress run 3 (b738): `plan generate` on folders with odd names writes a plan that
// reads back whole: no parse issue, every folder an element, every link to the folder it names.
const counter = () => { let n = 0; return () => '00000000-0000-4000-8000-' + String(++n).padStart(12, '0'); };

function generate(folders: string[]): { files: Record<string, string>; read: ReturnType<typeof parseC4>[] } {
  const tree: Record<string, string> = { 'package.json': '{"name":"odd"}' };
  for (const f of folders) tree[`src/${f}/x.ts`] = 'export function f() { return 1; }\n';
  const repo = makeTree(tmpDir('c4mp-odd-'), tree);
  const snapshot = runSnapshot({ repo, write: false, quiet: true });
  const files = generateC4(snapshot, null, { newUid: counter() });
  return { files, read: Object.entries(files).map(([name, text]) => parseC4(text, `c4/${name}`)) };
}

describe('plan generate on odd folder names', () => {
  it('b1102: a folder with a space or an apostrophe gets a quoted link that reads back as the folder', () => {
    const { files, read } = generate(['has space', "it's", 'plain']);
    const text = Object.values(files).join('\n');
    expect(text).toContain("link '../src/has space/'");
    expect(text).toContain("link '../src/it\\'s/'");
    expect(text).toContain('link ../src/plain/');   // a plain link stays bare (byte-identical)
    expect(read.flatMap(r => r.issues)).toEqual([]);
    const links = read.flatMap(r => r.elements.flatMap(e => e.links.map(l => l.path))).sort();
    expect(links).toEqual(expect.arrayContaining(['src/has space/', "src/it's/", 'src/plain/']));
  });

  it('b1102: a re-run is byte-equal, and a kept component rebuilt from the parsed plan keeps its quoted link', () => {
    const folders = ['has space', "it's"];
    const { files, read } = generate(folders);
    const repo = makeTree(tmpDir('c4mp-odd-'), { 'package.json': '{"name":"odd"}', ...Object.fromEntries(folders.map(f => [`src/${f}/x.ts`, 'export function f() { return 1; }\n'])) });
    const snapshot = runSnapshot({ repo, write: false, quiet: true });
    const names = Object.keys(files).map(n => `c4/${n}`);
    const plan = { files: names, elements: read.flatMap(r => r.elements), relations: read.flatMap(r => r.relations), issues: [] };
    const other = counter();
    const texts = (file: string) => files[file.slice(3)];
    expect(generateC4(snapshot, plan, { newUid: () => 'f' + other().slice(1), planText: texts })).toEqual(files);

    // Without the file texts every block is rebuilt from the parsed plan; a hand-added component whose folder is gone is
    // written back from its parsed link (link.raw), quoted.
    const comp = plan.elements.find(e => e.kind === 'component' && e.links.some(l => l.path === 'src/has space/'))!;
    const gone = { ...comp, id: comp.id.replace(/[^.]+$/, 'gone'), title: 'Gone', metadata: {}, links: [{ ...comp.links[0], raw: '../src/gone dir/', path: 'src/gone dir/' }] };
    const run = generateC4(snapshot, { ...plan, elements: [...plan.elements, gone] }, { newUid: counter() });
    const out = Object.values(run).join('\n');
    expect(out).toContain("link '../src/gone dir/'");
    const reread = Object.entries(run).map(([n, t]) => parseC4(t, `c4/${n}`));
    expect(reread.flatMap(r => r.issues)).toEqual([]);
    expect(reread.flatMap(r => r.elements).find(e => e.id === gone.id)?.links.map(l => l.path)).toEqual(['src/gone dir/']);
  });

  // b738 (Document/Test Runs/2026-11-14-Stress3/failing/b536/keyword_*): sample-v2 plus containers and component folders
  // named after .c4 keywords. Generated ids go through c4ElementId (`<id>_` for a keyword, as storage generate, b273).
  describe('b738: folders named after .c4 keywords', () => {
    const KEYWORDS = ['model', 'views', 'specification'];
    const COMPONENTS = ['model', 'views', 'specification', 'extend', 'element', 'title', 'link', 'metadata'];
    let repo: string;
    let snapshot: ReturnType<typeof runSnapshot>;
    let files: Record<string, string>;
    beforeAll(() => {
      repo = tmpDir('c4mp-kw-');
      fs.cpSync(path.join(__dirname, 'fixtures/sample-v2'), repo, { recursive: true });
      const tree: Record<string, string> = {};
      for (const k of KEYWORDS) {
        tree[`${k}/package.json`] = `{"name":"${k}"}`;
        tree[`${k}/src/x.ts`] = 'export function x() { return 1; }\n';
      }
      for (const c of COMPONENTS) tree[`api/src/${c}/f.ts`] = `export function ${c}Fn() { return 1; }\n`;
      makeTree(repo, tree);
      snapshot = runSnapshot({ repo, write: false, quiet: true });
      files = generateC4(snapshot, null, { newUid: counter() });
    });
    const planOf = (fs_: Record<string, string>) => parsePlanTexts(repo, new Map(Object.entries(fs_).map(([n, t]) => [`c4/${n}`, t])));

    it('the generated plan reads back with no issue; keyword ids get a trailing _, the rest is unchanged', () => {
      const plan = planOf(files);
      expect(plan.issues).toEqual([]);
      const ids = plan.elements.map(e => e.id);
      for (const k of KEYWORDS) expect(ids).toContain(`sample_shop.${k}_`);
      for (const c of COMPONENTS.filter(x => x !== 'element')) expect(ids).toContain(`sample_shop.api.${c}_`);
      expect(ids).toEqual(expect.arrayContaining(['sample_shop.api', 'sample_shop.api.element']));   // no keyword: unchanged
      expect(ids.filter(i => /\.(model|views|specification|extend|title|link|metadata)$/.test(i))).toEqual([]);
    });

    it('check finds every keyword folder planned (no parse-error, no unplanned-code, no plan-unmatched)', () => {
      const findings = checkPlan(planOf(files), snapshot, repo);
      expect(findings.filter(f => ['parse-error', 'unplanned-code', 'plan-unmatched'].includes(f.rule))).toEqual([]);
    });

    it('a re-run with the generated plan is byte-equal', () => {
      const other = counter();
      expect(generateC4(snapshot, planOf(files), { newUid: () => 'f' + other().slice(1), planText: f => files[f.slice(3)] })).toEqual(files);
      expect(generateC4(snapshot, planOf(files), { newUid: () => 'f' + other().slice(1) })).toEqual(files);
    });

    it('scannedContainerFor maps the generated id back to the keyword container', () => {
      expect(scannedContainerFor('sample_shop.views_', ['api', 'views', 'web'])).toBe('views');
    });
  });
});
