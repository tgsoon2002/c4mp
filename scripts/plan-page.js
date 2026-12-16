#!/usr/bin/env node
// b1262 (web tier 1, A1): one static page from a repo's .c4mp folder alone, no code read. Needs a build (npm run build).
//
//   node scripts/plan-page.js --repo <folder> --out <file> [--project <id>]
//
// <folder> is the one that holds .c4mp (or the old .c4pm). It reads config.json and projects/ there, never data/ or
// history/, and writes only <file>. What the page could not read or draw is listed on stderr.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const USAGE = 'usage: node scripts/plan-page.js --repo <folder> --out <file> [--project <id>]';

/** The flags; an unknown one, a missing value or a missing --repo / --out throws the usage line. */
function parsePlanPageArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = { '--repo': 'repo', '--out': 'out', '--project': 'project' }[argv[i]];
    if (!key || argv[i + 1] === undefined) throw new Error(`bad argument '${argv[i]}'\n${USAGE}`);
    out[key] = argv[i + 1];
  }
  if (!out.repo || !out.out) throw new Error(USAGE);
  return out;
}

/** { texts: repo-relative path -> text, skipped: paths not read (links) } of the data folders at `repo`. */
function readPlanTexts(repo) {
  const texts = new Map();
  const skipped = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(repo, rel), { withFileTypes: true })) {
      const p = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (!/^\.c4(?:mp|pm)\/projects\/[^/]+\/(?:data|history)$/.test(p)) walk(p);
      } else if (e.isFile()) texts.set(p, fs.readFileSync(path.join(repo, p), 'utf8'));
      else skipped.push(p);
    }
  };
  for (const dir of ['.c4mp', '.c4pm']) if (fs.existsSync(path.join(repo, dir))) walk(dir);
  return { texts, skipped };
}

/** The commit and its date, for the page header; no git: no commit and today. */
function headOf(repo) {
  try {
    const [commit, date] = execFileSync('git', ['-C', repo, 'log', '-1', '--format=%H %cI'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(' ');
    return { commit, date };
  } catch { return { commit: null, date: new Date().toISOString() }; }
}

function main(argv) {
  const args = parsePlanPageArgs(argv);
  const dist = path.resolve(__dirname, '../dist/src/page');
  const { readPlanSource } = require(path.join(dist, 'planSource.js'));
  const { buildPlanPage } = require(path.join(dist, 'planPage.js'));
  const { renderDataHtml } = require(path.join(dist, 'html.js'));
  const repo = path.resolve(args.repo);
  const { texts, skipped } = readPlanTexts(repo);
  const source = readPlanSource(texts, args.project);
  source.problems.push(...skipped.map((p) => `${p}: not a plain file (skipped)`));
  if (source.projectId === null) throw new Error(source.problems.join('\n'));
  const { data, warnings } = buildPlanPage(source, { repoName: path.basename(repo), ...headOf(repo) });
  const out = path.resolve(args.out);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, renderDataHtml(JSON.stringify(data)));
  for (const w of warnings) console.error(`warning: ${w}`);
  console.log(`${out} (project ${source.projectId}, ${warnings.length} warning${warnings.length === 1 ? '' : 's'})`);
}

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (err) { console.error(err.message); process.exit(1); }
}

module.exports = { parsePlanPageArgs, readPlanTexts };
