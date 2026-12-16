import * as fs from 'fs';
import * as path from 'path';
import { log } from '../../log';
import type { Tree, SyntaxNode } from '../../syntax';
import { releaseTree } from '../treesitter';
import type { ResolveResult } from '../../types';
import { createResolverKit, external, internal, unresolved } from '../resolveKit';

/** One PSR-4 rule: namespace prefix ('Shop\\', '' for all) to repo-relative folders. */
interface Psr4Rule { prefix: string; dirs: string[]; }
/**
 * composer.json of one folder: its folder (repo-relative, '' for the root), its PSR-4 rules (longest
 * prefix first) and its `require` / `require-dev` package names by namespace key (see `namespaceKey`).
 */
interface ComposerInfo { dir: string; rules: Psr4Rule[]; packages: Map<string, string>; }

/**
 * Comparable form of a two-part name: lower case, `-`, `_` and `.` dropped, parts joined by `\`.
 * Package 'slim/http-cache' and namespace 'Slim\HttpCache' give the same key (the composer convention).
 */
const namespaceKey = (vendor: string, name: string): string =>
  `${vendor}\\${name}`.toLowerCase().replace(/[-_.]/g, '');

const NAMESPACE_RE = /^[A-Za-z_\x80-￿][\w\x80-￿]*(\\[A-Za-z_\x80-￿][\w\x80-￿]*)*$/;

/** Read `autoload` and `autoload-dev` psr-4 of the composer.json `file` in `dir` (repo-relative); null if there is none or it is unreadable. */
function readComposer(file: string, dir: string): ComposerInfo | null {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf-8');
  } catch {
    return null; // no composer.json in this folder
  }
  let json: any;
  try {
    json = JSON.parse(raw);
  } catch (err) {
    log('php-resolve', 'composer-unreadable', { file: path.posix.join(dir, 'composer.json'), error: String(err) });
    return null;
  }
  const rules: Psr4Rule[] = [];
  for (const section of [json?.autoload, json?.['autoload-dev']]) {
    const psr4 = section?.['psr-4'];
    if (!psr4 || typeof psr4 !== 'object') continue;
    for (const [prefix, target] of Object.entries(psr4)) {
      const dirs = (Array.isArray(target) ? target : [target]).filter((t): t is string => typeof t === 'string')
        .map((t) => path.posix.normalize(path.posix.join(dir, t)).replace(/^\.$/, '').replace(/\/$/, ''));
      if (dirs.length) rules.push({ prefix, dirs });
    }
  }
  rules.sort((a, b) => b.prefix.length - a.prefix.length);
  const packages = new Map<string, string>();
  for (const section of [json?.require, json?.['require-dev']]) {
    if (!section || typeof section !== 'object') continue;
    for (const name of Object.keys(section)) {
      const parts = name.split('/');   // 'php' and 'ext-json' have no vendor: not packages
      if (parts.length === 2 && parts[0] && parts[1]) packages.set(namespaceKey(parts[0], parts[1]), name);
    }
  }
  log('php-resolve', 'composer', { dir, rules: rules.length, packages: packages.size });
  return { dir, rules, packages };
}

/**
 * PHP resolver. A namespace name ('Shop\\Models\\Order', from `use`) goes through the PSR-4 map of the
 * nearest composer.json above the file; a name mapped by PSR-4 whose file is missing is external when
 * its first two parts name a `require` / `require-dev` package of that composer.json (pkg = the package
 * name), else unresolved. A path ('a.php', './b.php', from require/include) is taken
 * relative to the including file, then to the repo root. Anything else (dynamic) is unresolved.
 */
export function createPhpResolver(
  repoRoot: string,
  sourceFiles: string[],
  parse: (code: string, file: string) => Tree
): (fromFile: string, spec: string) => ResolveResult {
  const kit = createResolverKit('php', repoRoot, sourceFiles);
  const names = createNameIndex(repoRoot, sourceFiles, parse);

  function resolvePath(fromFile: string, spec: string): ResolveResult {
    if (spec.startsWith('/') || /^[A-Za-z]:[\\/]/.test(spec)) return unresolved('absolute path');
    const fromDir = path.posix.dirname(fromFile);
    const candidates = [path.posix.normalize(path.posix.join(fromDir, spec))];
    if (!spec.startsWith('./') && !spec.startsWith('../')) candidates.push(path.posix.normalize(spec)); // include_path / working folder
    const target = kit.firstExisting(candidates);
    return target ? internal(target) : unresolved('file not found');
  }

  function resolveNamespace(fromFile: string, spec: string): ResolveResult {
    const composer = kit.findUp(fromFile, 'composer.json', readComposer);
    if (!composer) return unresolved('no composer.json');
    let mapped = false;
    for (const rule of composer.rules) {
      if (!spec.startsWith(rule.prefix)) continue;
      mapped = true;
      const rest = spec.slice(rule.prefix.length).replace(/\\/g, '/');
      const target = kit.firstExisting(rule.dirs.map((dir) => path.posix.join(dir, rest + '.php')));
      if (target) return internal(target);
    }
    if (mapped) {
      // Slim\Http\X under the project's own Slim\ prefix: the separate package slim/http (required, not in the repo)
      const [vendor, name] = spec.split('\\');
      const pkg = name !== undefined ? composer.packages.get(namespaceKey(vendor, name)) : undefined;
      return pkg ? external(pkg) : unresolved('mapped by PSR-4 but file not found');
    }
    return external(spec.split('\\')[0]);
  }

  /** b594: the specs the calls reader writes for names that are no import (see calls.ts): `class A\B`, `function A\f`, `function f @ A`. */
  function resolveName(fromFile: string, spec: string): ResolveResult | null {
    const m = /^(class|function) (\S+?)(?: @ (\S*))?$/.exec(spec);
    if (!m) return null;
    const [, kind, name, fallbackNs] = m;
    const cut = name.lastIndexOf('\\');
    const ns = cut < 0 ? '' : name.slice(0, cut);
    const short = cut < 0 ? name : name.slice(cut + 1);
    if (kind === 'class') {
      // PSR-4 first (as for `use`), then the one file of the repo that declares the class in that namespace
      const viaPsr4 = NAMESPACE_RE.test(name) ? resolveNamespace(fromFile, name) : unresolved('not a class name');
      if (viaPsr4.status === 'internal') return viaPsr4;
      const files = names.find('class', ns, short);
      return files.length === 1 ? internal(files[0]) : viaPsr4;
    }
    if (m[3] !== undefined) {   // `f @ A`: the function of the namespace A, else the global one (PHP's fallback)
      for (const where of fallbackNs ? [fallbackNs, ''] : ['']) {
        const files = names.find('function', where, name);
        if (files.length === 1) return internal(files[0]);
        if (files.length > 1) return unresolved('function declared in several files');
      }
      return unresolved('function not found');
    }
    const files = names.find('function', ns, short);
    if (files.length === 1) return internal(files[0]);
    if (files.length > 1) return unresolved('function declared in several files');
    return ns && !names.knowsNamespace(ns) ? external(ns.split('\\')[0]) : unresolved('function not found');
  }

  return kit.resolver((fromFile: string, spec: string): ResolveResult => {
    const named = resolveName(fromFile, spec);
    if (named) return named;
    // A namespace never holds '/' or '.', a literal require path nearly always does.
    if (NAMESPACE_RE.test(spec)) return resolveNamespace(fromFile, spec);
    if (/[$()]|\s\.\s/.test(spec)) return unresolved('dynamic');
    return resolvePath(fromFile, spec);
  });
}

// -- the functions and classes the repo declares, by namespace (b594) -----------------------------------------------------------

/** What one file declares at its top level: namespace and name of each function and each class-like type. */
interface Declared { functions: { ns: string; name: string }[]; classes: { ns: string; name: string }[] }

const CLASS_LIKE = new Set(['class_declaration', 'interface_declaration', 'trait_declaration', 'enum_declaration']);
const BLOCKS = new Set(['compound_statement', 'if_statement']);

/** Namespace, functions and classes of a parsed file (the containers the outline looks into: braces and `if`). */
function declaredIn(root: SyntaxNode): Declared {
  const out: Declared = { functions: [], classes: [] };
  const visit = (node: SyntaxNode, ns0: string): void => {
    let ns = ns0;
    for (const child of node.namedChildren) {
      if (child.type === 'namespace_definition') {
        const name = (child.childForFieldName('name')?.text ?? '').replace(/\s+/g, '');
        const body = child.childForFieldName('body');
        if (body) visit(body, name); else ns = name;
      } else if (child.type === 'function_definition') {
        const name = child.childForFieldName('name')?.text;
        if (name) out.functions.push({ ns, name });
      } else if (CLASS_LIKE.has(child.type)) {
        const name = child.childForFieldName('name')?.text;
        if (name) out.classes.push({ ns, name });
      } else if (BLOCKS.has(child.type)) visit(child, ns);
    }
  };
  visit(root, '');
  return out;
}

const WORD = '[A-Za-z_\\x80-\\uffff][\\w\\x80-\\uffff]*';
const FUNCTION_RE = new RegExp(`\\bfunction\\s+&?\\s*(${WORD})\\s*\\(`, 'g');
const CLASS_RE = new RegExp(`\\b(?:class|interface|trait|enum)\\s+(${WORD})`, 'g');
const NAMESPACE_DECL_RE = /^\s*namespace\s+([A-Za-z_\x80-\uffff][\w\x80-\uffff\\]*)/gm;

/**
 * Finds the files that declare a function or class by namespace and name. A text scan of every PHP file of the repo (once,
 * on the first question) names the candidates; only a candidate in the right namespace is parsed, to be sure the name is
 * declared at the top level of the file and not a method, a comment or a string.
 */
function createNameIndex(repoRoot: string, sourceFiles: string[], parse: (code: string, file: string) => Tree) {
  let scan: { function: Map<string, string[]>; class: Map<string, string[]>; namespaces: Map<string, Set<string>>; all: Set<string> } | null = null;
  const declared = new Map<string, Declared | null>();

  const scanAll = () => {
    if (scan) return scan;
    scan = { function: new Map(), class: new Map(), namespaces: new Map(), all: new Set() };
    for (const file of sourceFiles) {
      let code: string;
      try { code = fs.readFileSync(path.join(repoRoot, file), 'utf-8'); } catch { continue; }
      const nss = new Set<string>();
      for (const m of code.matchAll(NAMESPACE_DECL_RE)) { nss.add(m[1]); scan.all.add(m[1]); }
      scan.namespaces.set(file, nss);
      for (const [re, map] of [[FUNCTION_RE, scan.function], [CLASS_RE, scan.class]] as const) {
        for (const m of code.matchAll(re)) {
          const list = map.get(m[1]);
          if (!list) map.set(m[1], [file]); else if (list[list.length - 1] !== file) list.push(file);
        }
      }
    }
    return scan;
  };

  const declaredOf = (file: string): Declared | null => {
    if (declared.has(file)) return declared.get(file)!;
    let result: Declared | null = null;
    let tree: Tree | null = null;
    try {
      tree = parse(fs.readFileSync(path.join(repoRoot, file), 'utf-8'), file);
      result = declaredIn(tree.rootNode);
    } catch (err) {
      log('php-resolve', 'declared-unreadable', { file, error: String(err) });
    } finally {
      releaseTree(tree);
    }
    declared.set(file, result);
    return result;
  };

  return {
    /** The files that declare `name` of `kind` in namespace `ns` ('' = global). */
    find(kind: 'function' | 'class', ns: string, name: string): string[] {
      const s = scanAll();
      const candidates = (s[kind].get(name) ?? []).filter((f) => (ns === '' ? s.namespaces.get(f)!.size === 0 : s.namespaces.get(f)!.has(ns)));
      if (candidates.length > 40) return [];   // a name every other file declares (a method): no answer is better than a guess
      return candidates.filter((f) => {
        const d = declaredOf(f);
        return d !== null && (kind === 'function' ? d.functions : d.classes).some((x) => x.ns === ns && x.name === name);
      });
    },
    /** True when the repo declares namespace `ns`, or one inside it or around it. */
    knowsNamespace(ns: string): boolean {
      for (const n of scanAll().all) if (n === ns || n.startsWith(ns + '\\') || ns.startsWith(n + '\\')) return true;
      return false;
    },
  };
}
