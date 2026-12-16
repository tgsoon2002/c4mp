import * as fs from 'fs';
import * as path from 'path';
import type { Tree, SyntaxNode } from '../../syntax';
import { releaseTree } from '../treesitter';
import { log } from '../../log';
import type { ResolveResult } from '../../types';
import { createResolverKit, external, internalAll, unresolved } from '../resolveKit';
import { directiveSpec } from './imports';

// Namespaces from a tree-sitter pass over every scanned .cs file (not a regex): the grammar already
// skips comments, strings and verbatim/raw strings, and gives block, nested and file-scoped
// namespaces the same way the outline reads them. Each .cs is parsed once more, in createResolver.

/** Preprocessor blocks (`#if` / `#elif` / `#else`) may hold namespaces too. */
const PREPROC = /^preproc_/;

/** Namespaces one file declares, full names ('Shop', 'Shop.Tax'): block (nested ones joined), file-scoped. */
export function declaredNamespaces(tree: Tree): string[] {
  const found = new Set<string>();
  function visit(parent: SyntaxNode, prefix: string): void {
    for (const node of parent.namedChildren) {
      if (node.type === 'namespace_declaration' || node.type === 'file_scoped_namespace_declaration') {
        const name = node.childForFieldName('name')?.text.replace(/\s+/g, '');
        if (!name) continue;
        const full = prefix ? `${prefix}.${name}` : name;
        found.add(full);
        // A file-scoped namespace node ends at its `;` (its declarations are siblings), and C# allows no
        // block namespace next to it, so only a block namespace's body can hold more namespaces.
        const body = node.type === 'namespace_declaration' ? node.childForFieldName('body') : null;
        if (body) visit(body, full);
      } else if (PREPROC.test(node.type)) {
        visit(node, prefix);
      }
    }
  }
  visit(tree.rootNode, '');
  return [...found];
}

/** A type one file declares: its plain name and the namespace around it ('' for the global namespace). Nested types count under the namespace of the outermost type. */
export interface DeclaredType { ns: string; name: string }

const TYPE_DECLS = new Set(['class_declaration', 'struct_declaration', 'record_declaration', 'record_struct_declaration', 'interface_declaration']);

/** Types one file declares (class, struct, record, interface; nested ones too), each with its namespace (b593: `type T` specs). */
export function declaredTypes(tree: Tree): DeclaredType[] {
  const found: DeclaredType[] = [];
  function visit(parent: SyntaxNode, prefix: string): void {
    let ns = prefix;   // a file-scoped namespace holds the siblings that follow it
    for (const node of parent.namedChildren) {
      if (node.type === 'namespace_declaration') {
        const name = node.childForFieldName('name')?.text.replace(/\s+/g, '');
        const body = node.childForFieldName('body');
        if (name && body) visit(body, prefix ? `${prefix}.${name}` : name);
      } else if (node.type === 'file_scoped_namespace_declaration') {
        const name = node.childForFieldName('name')?.text.replace(/\s+/g, '');
        if (name) ns = prefix ? `${prefix}.${name}` : name;
      } else if (TYPE_DECLS.has(node.type)) {
        const name = node.childForFieldName('name')?.text;
        if (name) found.push({ ns, name });
        const body = node.childForFieldName('body');
        if (body) visit(body, ns);   // nested types
      } else if (PREPROC.test(node.type)) {
        visit(node, ns);
      }
    }
  }
  visit(tree.rootNode, '');
  return found;
}

/**
 * The namespaces whose types a file sees without writing the namespace (b593): the namespaces it declares and their parents, the
 * namespaces of its plain `using` directives (a directive inside a namespace also reads relative to it: `using Util;` in
 * `namespace Shop` names Shop.Util too), and the global namespace ''. In order of first sight. Aliases and `using static` name
 * types, not namespaces. `global using` lines of other files are not read.
 */
export function visibleNamespaces(tree: Tree): string[] {
  const out = new Set<string>();
  const addWithParents = (ns: string): void => {
    for (let i = ns.indexOf('.'); i > 0; i = ns.indexOf('.', i + 1)) out.add(ns.slice(0, i));
    out.add(ns);
  };
  function visit(parent: SyntaxNode, prefix: string): void {
    let ns = prefix;
    for (const node of parent.namedChildren) {
      if (node.type === 'using_directive') {
        const spec = directiveSpec(node);
        if (spec.includes('=') || spec.startsWith('static ')) continue;
        const name = spec.replace(/^global::/, '');
        out.add(name);
        for (let p = ns; p !== ''; p = p.includes('.') ? p.slice(0, p.lastIndexOf('.')) : '') out.add(`${p}.${name}`);
      } else if (node.type === 'namespace_declaration') {
        const name = node.childForFieldName('name')?.text.replace(/\s+/g, '');
        const body = node.childForFieldName('body');
        if (name && body) {
          const full = prefix ? `${prefix}.${name}` : name;
          addWithParents(full);
          visit(body, full);
        }
      } else if (node.type === 'file_scoped_namespace_declaration') {
        const name = node.childForFieldName('name')?.text.replace(/\s+/g, '');
        if (name) { ns = prefix ? `${prefix}.${name}` : name; addWithParents(ns); }
      } else if (PREPROC.test(node.type)) {
        visit(node, ns);
      }
    }
  }
  visit(tree.rootNode, '');
  out.add('');
  return [...out];
}

/** The namespaces of the plain `global using N;` directives of a file: every file of its project sees them (b593, for the calls' type lookup only). */
export function globalUsingNamespaces(tree: Tree): string[] {
  const out: string[] = [];
  function visit(parent: SyntaxNode): void {
    for (const node of parent.namedChildren) {
      if (node.type === 'using_directive' && node.children.some((c) => c.type === 'global')) {
        const spec = directiveSpec(node);
        if (!spec.includes('=') && !spec.startsWith('static ')) out.push(spec.replace(/^global::/, ''));
      } else if (PREPROC.test(node.type)) {
        visit(node);
      }
    }
  }
  visit(tree.rootNode);
  return out;
}

/** What a .csproj adds to every file of its project (b593): the namespaces of `<ImplicitUsings>` (the SDK's list) and `<Using Include="N" />` items. */
function projectUsings(xml: string): string[] {
  const text = xml.replace(/<!--[\s\S]*?-->/g, '');
  const out: string[] = [];
  if (/<ImplicitUsings>\s*(?:enable|true)\s*<\/ImplicitUsings>/i.test(text)) {
    out.push('System', 'System.Collections.Generic', 'System.IO', 'System.Linq', 'System.Net.Http', 'System.Threading', 'System.Threading.Tasks');
    if (/<Project\b[^>]*\bSdk\s*=\s*["']Microsoft\.NET\.Sdk\.Web["']/i.test(text)) {
      out.push('System.Net.Http.Json', 'Microsoft.AspNetCore.Builder', 'Microsoft.AspNetCore.Hosting', 'Microsoft.AspNetCore.Http', 'Microsoft.AspNetCore.Routing',
        'Microsoft.Extensions.Configuration', 'Microsoft.Extensions.DependencyInjection', 'Microsoft.Extensions.Hosting', 'Microsoft.Extensions.Logging');
    }
  }
  const re = /<Using\b[^>]*?\bInclude\s*=\s*["']([^"']+)["'][^>]*>/g;
  for (let m = re.exec(text); m; m = re.exec(text)) if (!/\bStatic\s*=\s*["']true["']/i.test(m[0]) && !/\bAlias\s*=/i.test(m[0])) out.push(m[1].trim());
  return out;
}

/** NuGet package names of one .csproj (`<PackageReference Include="...">`), XML comments ignored. */
function packageReferences(xml: string): string[] {
  const text = xml.replace(/<!--[\s\S]*?-->/g, '');
  const names: string[] = [];
  const re = /<PackageReference\b[^>]*?\bInclude\s*=\s*["']([^"']+)["']/g;
  for (let m = re.exec(text); m; m = re.exec(text)) names.push(m[1].trim());
  return names;
}

/**
 * Every .csproj in a folder that holds a scanned file or is above one (repo root included): their package names, and the
 * `<ImplicitUsings>` / `<Using Include>` namespaces of the project folders (b593).
 */
function readProjects(repoRoot: string, sourceFiles: string[], dirOf: (f: string) => string): { packages: string[]; usingsOf: Map<string, string[]> } {
  const dirs = new Set<string>();
  for (const file of sourceFiles) {
    for (let dir = dirOf(file); !dirs.has(dir); dir = dirOf(dir)) {
      dirs.add(dir);
      if (dir === '') break;
    }
  }
  const packages = new Set<string>();
  const usingsOf = new Map<string, string[]>();   // folder of a .csproj -> the namespaces it adds
  for (const dir of [...dirs].sort()) {
    let entries: string[];
    try {
      entries = fs.readdirSync(path.join(repoRoot, dir)).filter((e) => e.endsWith('.csproj')).sort();
    } catch {
      continue;
    }
    for (const entry of entries) {
      const file = path.posix.join(dir, entry);
      try {
        const xml = fs.readFileSync(path.join(repoRoot, file), 'utf8');
        const names = packageReferences(xml);
        names.forEach((n) => packages.add(n));
        usingsOf.set(dir, [...(usingsOf.get(dir) ?? []), ...projectUsings(xml)]);
        log('csharp-resolve', 'csproj', { file, packages: names.length });
      } catch (err) {
        log('csharp-resolve', 'csproj-unreadable', { file, error: String(err) });
      }
    }
  }
  return { packages: [...packages], usingsOf };
}

/** The namespace or type name a spec names: right-hand side of an alias, no `static`, `global::` or generic arguments. */
function nameOf(spec: string): { name: string; typeAllowed: boolean } {
  let name = spec;
  let typeAllowed = false;
  const alias = /^[^=]+=\s*(.+)$/.exec(name);
  if (alias) { name = alias[1]; typeAllowed = true; }
  else if (name.startsWith('static ')) { name = name.slice(7); typeAllowed = true; }
  name = name.replace(/^global::/, '');
  // generic arguments, innermost first: List<Dictionary<int,string>> -> List
  for (let prev = ''; prev !== name;) { prev = name; name = name.replace(/<[^<>]*>/g, ''); }
  return { name: name.trim(), typeAllowed };
}

const BCL_ROOTS = ['System', 'Microsoft'];

/**
 * C# resolver. `using A.B` points at every scanned file that declares namespace A.B (one edge per file;
 * the importing file itself only when it is the only one). `using static A.B.Type` and alias targets
 * drop trailing segments until a declared namespace matches. Not declared: System.* and Microsoft.*
 * are external (pkg = first segment), a name under a NuGet `PackageReference` of any scanned .csproj
 * is external (pkg = the package name), a parent of declared namespaces with no file of its own is
 * unresolved 'namespace-has-no-files', anything else unresolved 'unknown-namespace'.
 * Not modelled: ImplicitUsings and `<Using Include>` in a .csproj, and `global using` lines do not
 * add edges to other files (each using gives edges from the file that holds it); .csproj files above
 * the scanned folder are not read; `<ProjectReference>` is not read (no container-to-container edge yet).
 */
export function createCSharpResolver(
  repoRoot: string,
  sourceFiles: string[],
  parse: (code: string, file: string) => Tree
): (fromFile: string, spec: string) => ResolveResult {
  const kit = createResolverKit('csharp', repoRoot, sourceFiles);
  const csFiles = sourceFiles.filter((f) => f.endsWith('.cs'));

  const filesOf = new Map<string, string[]>();   // namespace -> files declaring it, sorted
  const typeFiles = new Map<string, string[]>();   // `${namespace}|${type}` -> files declaring that type there (b593)
  const visibleOf = new Map<string, string[]>();   // file -> namespaces it sees (b593)
  const globalsOf = new Map<string, string[]>();   // file -> the namespaces of its `global using` lines (b593)
  for (const file of csFiles) {
    let code: string;
    try {
      code = fs.readFileSync(path.join(repoRoot, file), 'utf8');
    } catch {
      continue;
    }
    const tree = parse(code, file);
    const declared = declaredNamespaces(tree);
    const types = declaredTypes(tree);
    visibleOf.set(file, visibleNamespaces(tree));
    const globals = globalUsingNamespaces(tree);
    if (globals.length > 0) globalsOf.set(file, globals);
    releaseTree(tree);
    for (const t of types) {
      const key = `${t.ns}|${t.name}`;
      const list = typeFiles.get(key);
      if (!list) typeFiles.set(key, [file]);
      else if (!list.includes(file)) list.push(file);
    }
    for (const ns of declared) {
      if (!filesOf.has(ns)) filesOf.set(ns, []);
      filesOf.get(ns)!.push(file);
    }
  }
  const parents = new Set<string>();   // every proper dotted prefix of a declared namespace
  for (const ns of filesOf.keys()) {
    for (let i = ns.indexOf('.'); i > 0; i = ns.indexOf('.', i + 1)) parents.add(ns.slice(0, i));
  }
  // longest package first, matched case-insensitively on whole segments
  const projects = readProjects(repoRoot, csFiles, kit.dirOf);
  const packages = projects.packages.sort((a, b) => b.length - a.length);
  log('csharp-resolve', 'namespaces', { namespaces: filesOf.size, packages: packages.length });

  function declared(fromFile: string, ns: string): ResolveResult {
    const files = filesOf.get(ns)!;
    const others = files.filter((f) => f !== fromFile);
    return internalAll(others.length > 0 ? others : files);
  }

  // the namespaces every file of a project sees: its .csproj (ImplicitUsings, Using items) and the `global using` lines of its files;
  // a file belongs to the project of the nearest .csproj folder above it (the repo root when there is none)
  const projectOf = (file: string): string => {
    for (let dir = kit.dirOf(file); ; dir = kit.dirOf(dir)) {
      if (projects.usingsOf.has(dir) || dir === '') return dir;
    }
  };
  const projectNamespaces = new Map<string, string[]>();
  for (const dir of projects.usingsOf.keys()) projectNamespaces.set(dir, [...projects.usingsOf.get(dir)!]);
  for (const [file, globals] of globalsOf) {
    const dir = projectOf(file);
    projectNamespaces.set(dir, [...(projectNamespaces.get(dir) ?? []), ...globals]);
  }
  const seenBy = (file: string): string[] => [...new Set([...(visibleOf.get(file) ?? ['']), ...(projectNamespaces.get(projectOf(file)) ?? [])])];

  /** A namespace outside the repo: System.* and Microsoft.* (pkg = first segment) or a NuGet package (pkg = its name). */
  function externalOf(ns: string): ResolveResult | null {
    if (ns === '') return null;
    if (BCL_ROOTS.includes(ns.split('.')[0])) return external(ns.split('.')[0]);
    const lower = ns.toLowerCase();
    const pkg = packages.find((p) => lower === p.toLowerCase() || lower.startsWith(p.toLowerCase() + '.'));
    return pkg ? external(pkg) : null;
  }

  /**
   * b593 (calls): spec `type T` or `type T @ A.B;C` is no import: it asks where the type T of a call is. Without `@` the namespaces the
   * file sees (visibleNamespaces), else those listed (`*` stands for the visible ones). Every file that declares T in one of them is a
   * target; none: external when one of the namespaces is, else unresolved 'unknown-type'.
   */
  function resolveType(fromFile: string, type: string, listed: string | undefined): ResolveResult {
    const namespaces = (listed === undefined ? ['*'] : listed.split(';')).flatMap((n) => (n === '*' ? seenBy(fromFile) : [n]));
    const files = namespaces.flatMap((ns) => typeFiles.get(`${ns}|${type}`) ?? []);
    if (files.length > 0) return internalAll(files);
    for (const ns of namespaces) {
      const ext = externalOf(ns);
      if (ext) return ext;
    }
    return unresolved('unknown-type');
  }

  return kit.resolver((fromFile: string, spec: string): ResolveResult => {
    const asType = /^type (\S+)(?: @ (.*))?$/.exec(spec);
    if (asType) return resolveType(fromFile, asType[1], asType[2]);
    const { name, typeAllowed } = nameOf(spec);
    if (!/^[\p{L}_][\p{L}\p{N}_]*(\.[\p{L}_][\p{L}\p{N}_]*)*$/u.test(name)) return unresolved('unknown-namespace');
    if (filesOf.has(name)) return declared(fromFile, name);
    if (typeAllowed) {
      for (let i = name.lastIndexOf('.'); i > 0; i = name.lastIndexOf('.', i - 1)) {
        if (filesOf.has(name.slice(0, i))) return declared(fromFile, name.slice(0, i));
      }
    }
    const ext = externalOf(name);
    if (ext) return ext;
    if (parents.has(name)) return unresolved('namespace-has-no-files');
    return unresolved('unknown-namespace');
  });
}
