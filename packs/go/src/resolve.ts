import * as fs from 'fs';
import * as path from 'path';
import type { PackHost, ResolveResult } from './kit';

// Go import resolution (b595). An import path names a PACKAGE, which is a folder: every non-test .go file of it (the
// resolver returns them all, `internalAll`: one edge per file). The folder comes from the module that owns the path:
//   1. `replace` directives with a local target (go.mod of the importing file's module, then go.work),
//   2. a module of the scan: the longest `module` path of any go.mod / go.work `use` module found above a source file
//      that prefixes the import path (a workspace or a monorepo imports its own modules by path),
//   3. the standard library: no dot in the first path segment and a known root (STDLIB_ROOTS) -> external, pkg = the path,
//   4. any other dotted path -> external, pkg = the required module of the nearest go.mod that prefixes it, else a guess
//      (host + 2 segments, + a /vN suffix); a path without a dot that is neither stdlib nor a module of the scan is
//      unresolved (a module whose go.mod the scan cannot see), never silently external.
// Not modelled: build constraints (`//go:build`, `_linux.go` suffixes: every non-test file of the folder counts), the
// `internal/` visibility rule (a path under internal/ resolves like any other), GOFLAGS/GOPATH mode, `vendor/` (skipped
// by the scan, so a package that only exists in vendor/ is external like any dependency), `replace` of a path with a
// version-qualified left side other than by prefix, `toolchain`/`godebug` lines.

const posix = path.posix;

/**
 * Roots of the Go standard library (Go 1.25) plus `C` (cgo) and the toolchain-internal roots. A path whose first
 * segment is one of these and has no dot is standard library. The list is the only place that must follow Go releases.
 */
export const STDLIB_ROOTS: ReadonlySet<string> = new Set([
  'C', 'archive', 'bufio', 'builtin', 'bytes', 'cmp', 'compress', 'container', 'context', 'crypto', 'database', 'debug',
  'embed', 'encoding', 'errors', 'expvar', 'flag', 'fmt', 'go', 'hash', 'html', 'image', 'index', 'internal', 'io', 'iter',
  'log', 'maps', 'math', 'mime', 'net', 'os', 'path', 'plugin', 'reflect', 'regexp', 'runtime', 'slices', 'sort', 'strconv',
  'strings', 'structs', 'sync', 'syscall', 'testing', 'text', 'time', 'unicode', 'unique', 'unsafe', 'vendor', 'weak',
]);

interface Replace { from: string; to: string }
interface GoModule { dir: string; path: string; replaces: Replace[]; requires: string[] }

/** The directives of a go.mod / go.work text, blocks flattened: `require ( a v1 )` -> { require, 'a v1' }. Comments dropped. */
export function goDirectives(text: string): { directive: string; args: string }[] {
  const out: { directive: string; args: string }[] = [];
  let block: string | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\/\/.*$/, '').trim();
    if (!line) continue;
    if (block) {
      if (line === ')') block = null;
      else out.push({ directive: block, args: line });
      continue;
    }
    const open = /^(\w+)\s*\(\s*$/.exec(line);
    if (open) { block = open[1]; continue; }
    const one = /^(\w+)\s+(.+)$/.exec(line);
    if (one) out.push({ directive: one[1], args: one[2] });
  }
  return out;
}

const unquote = (s: string): string => (/^(["`]).*\1$/.test(s) ? s.slice(1, -1) : s);
const isLocalPath = (p: string): boolean => p.startsWith('./') || p.startsWith('../') || p.startsWith('/') || p === '.' || p === '..';

function replacesOf(directives: { directive: string; args: string }[]): Replace[] {
  const out: Replace[] = [];
  for (const d of directives) {
    if (d.directive !== 'replace') continue;
    const [left, right] = d.args.split('=>').map((s) => s.trim().split(/\s+/)[0]);
    if (left && right) out.push({ from: unquote(left), to: unquote(right) });
  }
  return out;
}

/** The module of a go.mod text, or null without a `module` line. `dir` is its repo-relative folder ('' for the root). */
export function parseGoMod(text: string, dir: string): GoModule | null {
  const directives = goDirectives(text);
  const mod = directives.find((d) => d.directive === 'module');
  if (!mod) return null;
  return {
    dir,
    path: unquote(mod.args.trim()),
    replaces: replacesOf(directives),
    requires: directives.filter((d) => d.directive === 'require').map((d) => unquote(d.args.split(/\s+/)[0])),
  };
}

/** The best guess of the module a third-party import path belongs to when no go.mod requires it: host + 2 segments (+ /vN). */
export function guessModule(spec: string): string {
  const seg = spec.split('/');
  if (seg[0] === 'gopkg.in') return seg.length > 2 && !/\.v\d+$/.test(seg[1]) ? seg.slice(0, 3).join('/') : seg.slice(0, 2).join('/');
  const n = Math.min(seg.length, 3);
  return seg.slice(0, seg.length > n && /^v\d+$/.test(seg[n]) ? n + 1 : n).join('/');
}

export function createGoResolver(host: PackHost, repoRoot: string, sourceFiles: string[]): (fromFile: string, spec: string) => ResolveResult {
  const { createResolverKit, external, internalAll, isSkippedFile, TARGET_IGNORED, unresolved } = host.resolveKit;
  const kit = createResolverKit('go', repoRoot, sourceFiles);

  // The non-test .go files of each folder: what a package import resolves to.
  const packageFiles = new Map<string, string[]>();
  const dirs = new Set<string>();
  for (const f of [...kit.files].sort()) {
    const dir = kit.dirOf(f);
    for (let d = dir; ; d = kit.dirOf(d)) { dirs.add(d); if (d === '') break; }
    if (!f.endsWith('.go') || f.endsWith('_test.go')) continue;
    if (!packageFiles.has(dir)) packageFiles.set(dir, []);
    packageFiles.get(dir)!.push(f);
  }

  const read = (rel: string): string | null => {
    try { return fs.readFileSync(path.join(repoRoot, rel), 'utf8'); } catch { return null; }
  };
  const join = (...p: string[]): string => {
    const j = posix.normalize(posix.join(...p));
    return j === '.' ? '' : j.replace(/^\.\//, '');
  };

  // Every go.mod above a source file, and the modules go.work files `use`; go.work replaces apply below their folder.
  const modules = new Map<string, GoModule>();
  const workReplaces: { dir: string; replaces: Replace[] }[] = [];
  const addModule = (dir: string): void => {
    if (modules.has(dir)) return;
    const text = read(join(dir, 'go.mod'));
    const mod = text === null ? null : parseGoMod(text, dir);
    if (mod) { modules.set(dir, mod); host.log('go-resolve', 'module', { dir, module: mod.path, replaces: mod.replaces.length, requires: mod.requires.length }); }
  };
  for (const dir of [...dirs].sort()) addModule(dir);
  for (const dir of [...dirs].sort()) {
    const text = read(join(dir, 'go.work'));
    if (text === null) continue;
    const directives = goDirectives(text);
    for (const d of directives) if (d.directive === 'use') addModule(join(dir, unquote(d.args.trim())));
    workReplaces.push({ dir, replaces: replacesOf(directives) });
    host.log('go-resolve', 'workspace', { dir, uses: directives.filter((d) => d.directive === 'use').length });
  }
  const byPathLength = [...modules.values()].sort((a, b) => b.path.length - a.path.length || (a.path < b.path ? -1 : 1));

  /** The module that owns `file`: the nearest go.mod above it. */
  function moduleOf(file: string): GoModule | undefined {
    for (let d = kit.dirOf(file); ; d = kit.dirOf(d)) {
      const m = modules.get(d);
      if (m) return m;
      if (d === '') return undefined;
    }
  }

  const packageAt = (dir: string, spec: string): ResolveResult => {
    const files = packageFiles.get(dir);
    if (files && files.length > 0) return internalAll(files);
    // the folder holds .go files the scan skipped (testdata, an ignore pattern): still unresolved, with the kit's reason for it
    let onDisk: string[] = [];
    try { onDisk = fs.readdirSync(path.join(repoRoot, dir)).filter((n) => n.endsWith('.go') && !n.endsWith('_test.go')).sort(); } catch { /* no such folder */ }
    if (onDisk.length > 0 && isSkippedFile(repoRoot, kit.files, join(dir, onDisk[0]))) return unresolved(TARGET_IGNORED);
    return unresolved(`package folder '${dir || '.'}' for '${spec}' has no non-test .go file in the scan`);
  };

  /** The longest `replace` whose left side is `spec` or a prefix of it: the module's own, then those of go.work files above it. */
  function replacement(from: GoModule | undefined, fromFile: string, spec: string): { rule: Replace; base: string } | null {
    const lists: { base: string; replaces: Replace[] }[] = [];
    if (from) lists.push({ base: from.dir, replaces: from.replaces });
    for (const w of workReplaces) if (fromFile.startsWith(w.dir === '' ? '' : `${w.dir}/`)) lists.push({ base: w.dir, replaces: w.replaces });
    for (const { base, replaces } of lists) {
      const hit = replaces.filter((r) => spec === r.from || spec.startsWith(`${r.from}/`)).sort((a, b) => b.from.length - a.from.length)[0];
      if (hit) return { rule: hit, base };
    }
    return null;
  }

  function externalPackage(from: GoModule | undefined, spec: string): ResolveResult {
    const required = (from?.requires ?? []).filter((r) => spec === r || spec.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0];
    return external(required ?? guessModule(spec));
  }

  return kit.resolver((fromFile, spec): ResolveResult => {
    if (spec === 'C') return external('C');
    const from = moduleOf(fromFile);
    if (isLocalPath(spec)) {   // `import "./x"`: GOPATH-era relative import, relative to the importing folder
      const dir = join(kit.dirOf(fromFile), spec);
      return dir.startsWith('..') ? unresolved('relative import leaves the repository') : packageAt(dir, spec);
    }
    const rep = replacement(from, fromFile, spec);
    if (rep) {
      if (!isLocalPath(rep.rule.to)) return external(rep.rule.from);   // replaced by another module: not in the repo
      const dir = join(rep.base, rep.rule.to, spec.slice(rep.rule.from.length + 1));
      return dir.startsWith('..') || posix.isAbsolute(dir) ? unresolved(`replace target of '${rep.rule.from}' is outside the repository`) : packageAt(dir, spec);
    }
    const owner = byPathLength.find((m) => spec === m.path || spec.startsWith(`${m.path}/`));
    if (owner) return packageAt(join(owner.dir, spec.slice(owner.path.length + 1)), spec);
    const first = spec.split('/')[0];
    if (!first.includes('.')) {
      return STDLIB_ROOTS.has(first) ? external(spec) : unresolved(`'${spec}' is no standard-library package and no module of the scan declares it`);
    }
    return externalPackage(from, spec);
  });
}
