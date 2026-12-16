import * as fs from 'fs';
import * as path from 'path';
import type { PackHost, ResolveResult, SyntaxNode } from './kit';
import { constantName, constantPath, classMaker } from './model';

// Ruby import resolution (b597). Two kinds of spec reach the resolver:
//
//  1. A require path (imports.ts): `./x` / `../x` relative to the requiring file (require_relative, File.expand_path
//     with __dir__/__FILE__); `x/y` a feature on the load path. The load path of a file is Ruby's own convention, since
//     the scan cannot run `$LOAD_PATH`: the `require_paths` of the nearest gemspec (default `lib`), `lib`, `spec` and `test`
//     of the nearest "gem root" (a folder with a Gemfile or a *.gemspec: RSpec and `ruby -Itest` add those), the root
//     itself (`require 'spec/spec_helper'`), then the same of every other gem root of the scan (a monorepo: sinatra,
//     sinatra-contrib and rack-protection see each other's lib). The first `<dir>/<spec>.rb` (or the exact file, when the spec
//     has an extension) that the scan has wins. Not found: standard library or default/bundled gem (STDLIB_ROOTS) ->
//     external with the feature as package; a gem named in the Gemfile, a gemspec dependency or Gemfile.lock -> external with the
//     gem name; anything else -> unresolved, never silently external.
//  2. `const:Foo::Bar` (calls.ts, ImportBinding.byResolver): a constant a call is made on. Ruby has no import of names, so
//     the resolver answers from the constants the scan declares (class, module, `X = Struct.new/Class.new`): the files that
//     define it, when the constant is reachable from the calling file by Ruby's lexical lookup (the exact path, or a path
//     inside a namespace the calling file itself opens); else a core or standard-library constant -> external 'ruby'; the root
//     constant of a gem -> external with the gem; else unresolved. Constants of Rails-style autoloading are found this way, by
//     name, with no `require`: that is the one place the resolver goes beyond what the code says (see README: measured).
// Not modelled: `$LOAD_PATH` / `$:` edits, `-I` flags, `Bundler.require`, `autoload` by a non-literal, a `require` of a
// computed path, inherited and included constants (`include Mod` then `Const`), a constant defined by `const_set`.

const posix = path.posix;

/**
 * First segments of the standard library, default gems and bundled gems of Ruby 3.4: a `require` of one of these that no file of the scan
 * provides is external. `net/*` and `io/*` are separate features, so their package keeps two segments. `test` is not here (a repo's
 * own `test/` folder): only `test/unit` is (STDLIB_EXACT).
 */
export const STDLIB_ROOTS: ReadonlySet<string> = new Set([
  'abbrev', 'base64', 'benchmark', 'bigdecimal', 'bundler', 'cgi', 'coverage', 'csv', 'date', 'debug', 'delegate', 'did_you_mean',
  'digest', 'drb', 'english', 'erb', 'error_highlight', 'etc', 'expect', 'fcntl', 'fiddle', 'fileutils', 'find', 'forwardable',
  'getoptlong', 'io', 'ipaddr', 'irb', 'json', 'logger', 'matrix', 'minitest', 'monitor', 'mkmf', 'mutex_m', 'net', 'nkf', 'objspace',
  'observer', 'open-uri', 'open3', 'openssl', 'optparse', 'ostruct', 'pathname', 'pp', 'prettyprint', 'prime', 'pstore', 'psych',
  'pty', 'racc', 'rake', 'rbconfig', 'rdoc', 'readline', 'reline', 'resolv', 'rexml', 'rinda', 'ripper', 'rss', 'rubygems',
  'ruby2_keywords', 'securerandom', 'set', 'shellwords', 'singleton', 'socket', 'stringio', 'strscan', 'syslog', 'tempfile',
  'thread', 'time', 'timeout', 'tmpdir', 'tsort', 'un', 'uri', 'weakref', 'win32ole', 'yaml', 'zlib',
  'continuation', 'enumerator', 'fiber', 'rational', 'complex', 'power_assert', 'bigdecimal', 'ractor',
]);
const STDLIB_EXACT = ['test/unit', 'test-unit'];
const TWO_SEGMENT_ROOTS = new Set(['net', 'io']);

/** Constants of the core library and the standard library: a call on one is external. */
export const CORE_CONSTANTS: ReadonlySet<string> = new Set([
  'BasicObject', 'Object', 'Module', 'Class', 'Kernel', 'Comparable', 'Enumerable', 'Enumerator', 'Array', 'Hash', 'String', 'Symbol', 'Integer',
  'Float', 'Numeric', 'Rational', 'Complex', 'Range', 'Regexp', 'MatchData', 'Proc', 'Method', 'UnboundMethod', 'Binding', 'NilClass',
  'TrueClass', 'FalseClass', 'Struct', 'Data', 'Time', 'File', 'Dir', 'IO', 'FileTest', 'Process', 'Signal', 'Marshal', 'ObjectSpace',
  'GC', 'Math', 'Random', 'Thread', 'Mutex', 'Queue', 'SizedQueue', 'ConditionVariable', 'Fiber', 'Ractor', 'Exception', 'Errno', 'ENV',
  'ARGV', 'ARGF', 'STDIN', 'STDOUT', 'STDERR', 'RUBY_VERSION', 'Warning', 'RbConfig', 'Encoding', 'Set', 'SortedSet', 'JSON', 'YAML', 'Psych',
  'FileUtils', 'Pathname', 'Tempfile', 'Tmpdir', 'SecureRandom', 'Digest', 'Base64', 'Open3', 'Logger', 'ERB', 'CGI', 'URI', 'Net', 'OpenSSL',
  'Zlib', 'Timeout', 'Benchmark', 'Forwardable', 'Singleton', 'Observable', 'OptionParser', 'StringIO', 'StringScanner', 'PP', 'Shellwords',
  'Etc', 'Socket', 'TCPSocket', 'TCPServer', 'UDPSocket', 'UNIXSocket', 'Date', 'DateTime', 'BigDecimal', 'CSV', 'Find', 'Monitor', 'MonitorMixin',
  'OpenStruct', 'Delegator', 'SimpleDelegator', 'DelegateClass', 'Minitest', 'Rake', 'Bundler', 'Gem', 'Kconv', 'IPAddr', 'Ripper', 'TSort',
  'WeakRef', 'PStore', 'Readline', 'Reline', 'IRB', 'REXML', 'Prime', 'Matrix', 'Vector', 'DRb', 'Coverage', 'ObjectSpace', 'TracePoint',
  'Test', 'TestCase', 'Fcntl', 'Syslog', 'Resolv', 'English', 'SystemExit', 'StandardError', 'RuntimeError', 'ArgumentError', 'NameError',
  'NoMethodError', 'TypeError', 'ZeroDivisionError', 'IOError', 'EOFError', 'KeyError', 'IndexError', 'StopIteration', 'LoadError',
  'NotImplementedError', 'ScriptError', 'SecurityError', 'SystemStackError', 'Interrupt', 'SignalException', 'FrozenError', 'RangeError',
  'FloatDomainError', 'EncodingError', 'FiberError', 'ThreadError', 'LocalJumpError', 'RegexpError', 'UncaughtThrowError', 'NoMatchingPatternError',
]);

/** Gem names of a Gemfile / gemspec / Gemfile.lock text: `gem 'x'`, `add_dependency 'x'`, `add_development_dependency("x")`, lock lines `    x (1.2)`. */
export function gemNames(text: string, file: string): string[] {
  const out = new Set<string>();
  if (/Gemfile\.lock$/.test(file) || /^GEM$/m.test(text)) {
    for (const m of text.matchAll(/^ {4}([A-Za-z0-9_.-]+) \(/gm)) out.add(m[1]);
    return [...out];
  }
  for (const m of text.matchAll(/^\s*gem\s*\(?\s*['"]([^'"]+)['"]/gm)) out.add(m[1]);
  for (const m of text.matchAll(/\.add_(?:runtime_|development_)?dependency\s*\(?\s*['"]([^'"]+)['"]/g)) out.add(m[1]);
  return [...out];
}

/** The `require_paths` of a gemspec text (`s.require_paths = ["lib", "ext"]`, `s.require_path = 'lib'`); `lib` when it says nothing. */
export function requirePathsOf(text: string): string[] {
  const list = /\.require_paths\s*=\s*\[([^\]]*)\]/.exec(text);
  const found = list ? [...list[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]) : [];
  const one = /\.require_path\s*=\s*['"]([^'"]+)['"]/.exec(text);
  if (one) found.push(one[1]);
  return found.length > 0 ? found : ['lib'];
}

const normalizeGem = (s: string): string => s.toLowerCase().replace(/[-_]/g, '');

/** The gem a require path or a constant belongs to, when a gem of the list has that name: `rack/utils` -> rack, `rubocop/ast` -> rubocop-ast, `ActiveSupport` -> activesupport. */
export function gemOf(segments: string[], gems: Map<string, string>): string | null {
  for (let n = Math.min(segments.length, 3); n >= 1; n--) {
    const hit = gems.get(normalizeGem(segments.slice(0, n).join('-')));
    if (hit) return hit;
  }
  return null;
}

/** `ActiveSupport::Cache` -> ['active_support', 'cache'] style segments for gemOf: CamelCase to snake_case per segment. */
export function constantSegments(q: string): string[] {
  return q.split('::').filter(Boolean).map((s) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').toLowerCase());
}

interface GemRoot { dir: string; gems: string[]; requirePaths: string[] }
interface Definition { qname: string; file: string }

/** Every class, module and class-making assignment of a file with its lexical qualified name (`module A; class B` -> A::B; `class A::B` inside `module X` -> X::A::B). */
export function definedConstants(root: SyntaxNode): string[] {
  const out: string[] = [];
  const walk = (n: SyntaxNode, ns: string): void => {
    for (const c of n.namedChildren) {
      if (c.type === 'class' || c.type === 'module') {
        const p = constantPath(c.childForFieldName('name'));
        const q = p ? (ns && !c.childForFieldName('name')!.text.startsWith('::') ? `${ns}::${p}` : p) : ns;
        if (p) out.push(q);
        walk(c, q);
      } else if (c.type === 'assignment') {
        const left = c.childForFieldName('left');
        const p = left && (left.type === 'constant' || left.type === 'scope_resolution') ? constantPath(left) : null;
        if (p && classMaker(c.childForFieldName('right'))) out.push(ns ? `${ns}::${p}` : p);
      } else if (c.type !== 'method' && c.type !== 'singleton_method') {
        walk(c, ns);
      }
    }
  };
  walk(root, '');
  return [...new Set(out)];
}

export function createRubyResolver(host: PackHost, repoRoot: string, sourceFiles: string[]): (fromFile: string, spec: string) => ResolveResult {
  const { createResolverKit, external, internal, internalAll, unresolved } = host.resolveKit;
  const kit = createResolverKit('ruby', repoRoot, sourceFiles);

  const read = (rel: string): string | null => {
    try { return fs.readFileSync(path.join(repoRoot, rel), 'utf8'); } catch { return null; }
  };
  const join = (...p: string[]): string => {
    const j = posix.normalize(posix.join(...p));
    return j === '.' ? '' : j.replace(/^\.\//, '');
  };

  // Gem roots: the folders above a source file that hold a Gemfile or a gemspec.
  const dirs = new Set<string>();
  for (const f of kit.files) for (let d = kit.dirOf(f); !dirs.has(d); d = kit.dirOf(d)) { dirs.add(d); if (d === '') break; }
  const roots = new Map<string, GemRoot>();
  for (const dir of [...dirs].sort()) {
    let names: string[];
    try { names = fs.readdirSync(path.join(repoRoot, dir)); } catch { continue; }
    const specs = names.filter((n) => n.endsWith('.gemspec')).sort();
    if (!names.includes('Gemfile') && specs.length === 0) continue;
    const gems = new Set<string>();
    const requirePaths = new Set<string>(['lib']);
    for (const n of [...specs, 'Gemfile', 'Gemfile.lock']) {
      const text = names.includes(n) ? read(join(dir, n)) : null;
      if (text === null) continue;
      for (const g of gemNames(text, n)) gems.add(g);
      if (n.endsWith('.gemspec')) for (const p of requirePathsOf(text)) requirePaths.add(p);
    }
    roots.set(dir, { dir, gems: [...gems], requirePaths: [...requirePaths] });
    host.log('ruby-resolve', 'root', { dir, gems: gems.size, requirePaths: [...requirePaths] });
  }
  const gemMap = new Map<string, string>();
  for (const r of roots.values()) for (const g of r.gems) if (!gemMap.has(normalizeGem(g))) gemMap.set(normalizeGem(g), g);
  const rootDirs = [...roots.keys()];

  /** The load path of `fromFile`: nearest gem root first (require_paths, spec, test, the root), then every other root's require paths. */
  function loadPath(fromFile: string): string[] {
    const own: string[] = [];
    let nearest: GemRoot | undefined;
    for (let d = kit.dirOf(fromFile); ; d = kit.dirOf(d)) {
      if (roots.has(d)) { nearest = roots.get(d); break; }
      if (d === '') break;
    }
    const out: string[] = [];
    const addRoot = (r: GemRoot, all: boolean): void => {
      for (const p of r.requirePaths) out.push(join(r.dir, p));
      if (all) out.push(join(r.dir, 'spec'), join(r.dir, 'test'), r.dir);
    };
    if (nearest) addRoot(nearest, true);
    else out.push('lib', 'spec', 'test', '');
    for (const dir of rootDirs) if (dir !== nearest?.dir) addRoot(roots.get(dir)!, false);
    void own;
    return [...new Set(out)];
  }

  const EXT = /\.(?:rb|rake|ru|gemspec)$/;
  const candidatesAt = (base: string, spec: string): string[] => {
    const p = join(base, spec);
    return EXT.test(spec) ? [p] : [`${p}.rb`];
  };

  function gemFor(spec: string): string | null {
    return gemOf(spec.split('/'), gemMap);
  }

  function featureResult(spec: string): ResolveResult | null {
    const parts = spec.split('/');
    const root = parts[0].toLowerCase();
    if (STDLIB_EXACT.some((e) => spec === e || spec.startsWith(`${e}/`))) return external('test/unit');
    if (!STDLIB_ROOTS.has(root)) return null;
    return external(TWO_SEGMENT_ROOTS.has(root) && parts.length > 1 ? `${parts[0]}/${parts[1]}` : parts[0]);
  }

  // The constants the scan declares: parsed lazily, once, on the first `const:` question.
  let index: Map<string, Definition[]> | null = null;
  const definedBy = new Map<string, string[]>();   // file -> its qualified names
  function constants(): Map<string, Definition[]> {
    if (index) return index;
    index = new Map();
    const grammar = host.grammar('ruby');
    for (const file of [...kit.files].sort()) {
      const code = read(file);
      if (code === null) continue;
      let names: string[] = [];
      const tree = host.parseWithGrammar('ruby', grammar, code, file);
      try { names = definedConstants(tree.rootNode); } finally { host.releaseTree(tree); }
      definedBy.set(file, names);
      for (const qname of names) {
        const last = qname.slice(qname.lastIndexOf(':') + 1);
        if (!index.has(last)) index.set(last, []);
        index.get(last)!.push({ qname, file });
      }
    }
    host.log('ruby-resolve', 'constants', { files: definedBy.size, names: index.size });
    return index;
  }

  /** Ruby's lexical lookup, as far as one file's text shows it: `Q` itself, or `<ns>::Q` for a namespace `ns` the calling file opens. */
  function reachable(fromFile: string, q: string, defs: Definition[]): Definition[] {
    const own = definedBy.get(fromFile) ?? [];
    const namespaces = new Set<string>(['']);
    for (const name of own) {
      const parts = name.split('::');
      for (let i = 1; i <= parts.length; i++) namespaces.add(parts.slice(0, i).join('::'));
    }
    return defs.filter((d) => {
      if (!(d.qname === q || d.qname.endsWith(`::${q}`))) return false;
      const ns = d.qname === q ? '' : d.qname.slice(0, d.qname.length - q.length - 2);
      return namespaces.has(ns);
    });
  }

  function resolveConstant(fromFile: string, q: string): ResolveResult {
    const defs = constants().get(q.slice(q.lastIndexOf(':') + 1)) ?? [];
    const hits = reachable(fromFile, q, defs);
    if (hits.length > 0) {
      // the nearest namespace wins (the longest), several files of that one name are all its definitions (a reopened class)
      const longest = Math.max(...hits.map((h) => h.qname.split('::').length));
      const best = hits.filter((h) => h.qname.split('::').length === longest);
      const names = new Set(best.map((h) => h.qname));
      if (names.size > 1) return unresolved(`constant '${q}' is ambiguous: ${[...names].sort().join(', ')}`);
      return internalAll(best.map((h) => h.file));
    }
    const root = q.split('::')[0];
    if (CORE_CONSTANTS.has(root)) return external('ruby');
    const gem = gemOf(constantSegments(q), gemMap);
    if (gem) return external(gem);
    return unresolved(`constant '${q}' is not declared in the scan`);
  }

  return kit.resolver((fromFile, spec): ResolveResult => {
    if (spec.startsWith('const:')) return resolveConstant(fromFile, spec.slice(6));
    if (spec.startsWith('./') || spec.startsWith('../')) {
      const hit = kit.firstExisting(candidatesAt(kit.dirOf(fromFile), spec));
      if (hit) return internal(hit);
      // `require './x'` runs from the folder the program starts in: try the nearest gem root and the repo root too
      if (spec.startsWith('./')) {
        for (const base of loadPath(fromFile).filter((d) => !d.endsWith('/lib') && d !== 'lib')) {
          const h = kit.firstExisting(candidatesAt(base, spec));
          if (h) return internal(h);
        }
      }
      return unresolved(`'${spec}' is not a file of the scan`);
    }
    if (posix.isAbsolute(spec)) return unresolved('absolute path');
    for (const base of loadPath(fromFile)) {
      const hit = kit.firstExisting(candidatesAt(base, spec));
      if (hit) return internal(hit);
    }
    const std = featureResult(spec);
    if (std) return std;
    const gem = gemFor(spec);
    if (gem) return external(gem);
    return unresolved(`'${spec}' is no file on the load path, no standard-library feature and no gem the Gemfile or a gemspec names`);
  });
}
