#!/usr/bin/env node
// install-scripts.js <project folder> [--omit-dev]
// Prints the installed packages that have an install script (space separated), from <project folder>/package-lock.json.
//   --omit-dev   leave out dev packages (production install)
// LP-6 (b1059): a guard. Release builds install with `--ignore-scripts`; since Phase 39 (web-tree-sitter, wasm grammars)
// no production package needs its install script, so build-binary.sh and build-portable.sh stop when this prints
// anything for the production packages: a native module came back and the release would not run on other machines.
'use strict';
const fs = require('fs');
const path = require('path');

const [dir, ...flags] = process.argv.slice(2);
if (!dir) { console.error('usage: install-scripts.js <project folder> [--omit-dev]'); process.exit(2); }
const unknown = flags.filter((f) => f !== '--omit-dev');
if (unknown.length > 0) { console.error(`install-scripts.js: unknown option ${unknown.join(' ')}`); process.exit(2); }
const omitDev = flags.includes('--omit-dev');
const lock = JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8'));

const names = new Set();
for (const [key, entry] of Object.entries(lock.packages || {})) {
  if (!key || (omitDev && entry.dev) || !entry.hasInstallScript) continue;
  if (!fs.existsSync(path.join(dir, key))) continue;   // not installed (optional package, other platform, omitted dev)
  names.add(key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length));
}
process.stdout.write([...names].join(' ') + '\n');
