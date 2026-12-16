// b331 (SUG-1): the link scorer's evaluation on a real repo. Hides the links of the plan's own elements (per kind),
// asks src/c4/suggestLinks.ts for candidates and prints top-1 / top-3 per kind and mode. Read-only: no disk parse
// cache, nothing written to the repo.
//
// Run in Project/: npx ts-node scripts/suggest-eval.ts [repo] [--kinds component,container,...] [--modes kind,one,deep] [--misses] [--json] [--show <element id>] [--weights '{"name":0.5}']
// test/suggestLinks.test.ts runs the same harness on a small fixture.

import { prepareProjectLanguages } from '../src/services/languageCheck';
import { openProject } from '../src/scan/project';
import { findPlan } from '../src/scan/planScan';
import { openScanSession } from '../src/scan/session';
import { pickScanConfig } from '../src/outputs';
import { DEFAULT_SUGGEST_KINDS, evaluateSuggestions, suggestLinks } from '../src/c4/suggestLinks';
import type { EvalMode, EvalRow } from '../src/c4/suggestLinks';

const pct = (n: number, d: number): string => (d === 0 ? '-' : `${Math.round((100 * n) / d)} %`);
const line = (r: EvalRow): string =>
  `  ${r.kind.padEnd(10)} ${String(r.elements).padStart(4)}  top-1 ${pct(r.top1, r.elements).padStart(5)}  top-3 ${pct(r.top3, r.elements).padStart(5)}  exact top-1 ${pct(r.exact1, r.elements).padStart(5)}`;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const opt = (name: string): string | undefined => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
  const VALUED = ['--kinds', '--modes', '--show', '--weights'];
  const repo = args.find((a, i) => !a.startsWith('--') && !VALUED.includes(args[i - 1])) ?? '..';
  const kinds = opt('--kinds')?.split(',') ?? DEFAULT_SUGGEST_KINDS;
  const modes = (opt('--modes')?.split(',') ?? ['kind', 'one', 'deep']) as EvalMode[];

  await prepareProjectLanguages(repo);
  const { config } = openProject(repo);
  const { plan } = findPlan(repo, config);
  if (!plan) throw new Error(`no plan in ${repo}`);
  const core = openScanSession(repo, pickScanConfig(config), { parseCacheDir: null }).core();
  const code = { files: core.files, outlines: core.outlines, fileEdges: core.fileEdges };

  const show = opt('--show');
  if (show) {
    const hidden = { ...plan, elements: plan.elements.map((e) => (e.id === show ? { ...e, links: [] } : e)) };
    console.log(JSON.stringify(suggestLinks(hidden, code, { targets: [show], limit: 5 }), null, 2));
    return;
  }
  const weights = opt('--weights') ? JSON.parse(opt('--weights')!) : undefined;
  const reports = modes.map((mode) => evaluateSuggestions(plan, code, { kinds, mode, weights }));
  if (args.includes('--json')) { console.log(JSON.stringify(reports, null, 2)); return; }
  console.log(`${repo}: ${core.files.length} files, ${plan.elements.length} plan elements`);
  for (const r of reports) {
    console.log(`mode ${r.mode}`);
    for (const row of r.rows) console.log(line(row));
    console.log(line(r.total));
    if (args.includes('--misses')) for (const m of r.misses) console.log(`    miss ${m.kind} ${m.id}\n      hidden ${m.hidden.join(' , ')}\n      got    ${m.got.join(' , ')}`);
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
