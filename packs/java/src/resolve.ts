import * as fs from 'fs';
import * as path from 'path';
import type { PackHost, ResolveResult } from './kit';
import { catalogDependencies, dependencyOf, gradleDependencies, mavenDependencies, type Dependency } from './deps';
import { scanJava } from './scan';

// Java import resolution (b596). An import names a TYPE (`a.b.C`, `a.b.C.m` for a static member, `a.b.Outer.Inner`) or a
// PACKAGE (`a.b.*`). Java has no manifest that maps names to folders: the package declaration of each scanned file does
// (the folder layout only agrees with it by convention), so the resolver reads the `package` line and the top-level types of
// every scanned file (scan.ts, no parse) and answers from that index:
//   1. a type: the longest package prefix of the name whose package declares the next segment as a type -> that file
//      (`a.b.Outer.Inner` and `a.b.C.m` both end at the file of Outer / C: nested types are flat in the outline);
//      the same type in several files (modules, a test copy) -> every visible one (multi-target), nearest module first;
//   2. `a.b.*`: every file of package a.b (multi-target), else the type `a.b` names (`import a.b.Outer.*`, `import static a.b.C.*`);
//   3. a file under src/main/java never resolves to one under src/test/java (or any other non-main source set); a test file sees main and the other non-main sets (testFixtures);
//   4. the JDK (java.*, javax.*, jdk.*, sun.*, org.w3c.*, org.xml.*, org.ietf.*, org.omg.*) -> external, pkg = the package;
//   5. a package-prefix of a (group) declared in a pom.xml / build.gradle(.kts) / libs.versions.toml dependency -> external,
//      pkg = `group:artifact` (or the group when the group has several artifacts and none fits);
//   6. otherwise, when the import's package is no package of the scan and lies below none (nor is the parent of one) -> external,
//      pkg = its first three segments (a GUESS, like Go's host+2 segments: the build file does not name the library); when the
//      repo does own that package, the type is missing from it -> unresolved with the reason (generated sources, a skipped folder).
// Source roots (src/main/java, src/test/java, any `src/<set>/java`, and the folder a file's package path hangs on when it is
// not that layout) are derived from the package declarations; they tell the source set and module of a file. A file's module is
// the nearest folder above it with a pom.xml or build.gradle(.kts); dependencies are those of its module and the folders above.
// The call hook asks `wild:<Type>@<pkg>.*,<pkg>.*` for a type name the file's wildcard imports may bring (spec format below).
// Not modelled: module-info.java, the module path, split packages that differ by module visibility, `import static` of a
// member that no type of the scan declares (the type decides), classes generated at build time, Kotlin/Scala/Groovy sources.

const JDK_ROOTS: ReadonlySet<string> = new Set(['java', 'javax', 'jdk', 'sun']);
const JDK_PREFIXES = ['org.w3c', 'org.xml', 'org.ietf', 'org.omg'];
/** Spec prefix of the call hook's wildcard question: `wild:Name@a.b.*,c.d.*` -> which of these packages declares Name. */
export const WILD_PREFIX = 'wild:';

/** The package part of an import name: its segments up to the first one that starts with an upper-case letter (a type). */
export function packagePartOf(name: string): string {
  const out: string[] = [];
  for (const seg of name.replace(/\.\*$/, '').split('.')) {
    if (/^[A-Z]/.test(seg)) break;
    out.push(seg);
  }
  return out.join('.');
}

export const isJdkPackage = (pkg: string): boolean =>
  JDK_ROOTS.has(pkg.split('.')[0]) || JDK_PREFIXES.some((p) => pkg === p || pkg.startsWith(`${p}.`));

interface FileInfo { file: string; pkg: string; types: string[]; set: string; module: string }

/** `src/<set>/java` (also kotlin, groovy, scala): the source set of a Maven / Gradle layout; else `test` for a file below a test folder, else `main`. */
export function sourceSetOf(file: string): string {
  const m = /(?:^|\/)src\/([^/]+)\/(?:java|kotlin|groovy|scala)\//.exec(file);
  if (m) return m[1];
  return /(?:^|\/)tests?\//.test(file) ? 'test' : 'main';
}

/** The folder a file's package path hangs on: `src/main/java` for `src/main/java/a/b/C.java` in package a.b; null when the path does not end in the package path. */
export function sourceRootOf(file: string, pkg: string): string | null {
  const dir = path.posix.dirname(file);
  const rel = pkg.replace(/\./g, '/');
  if (rel === '') return dir === '.' ? '' : dir;
  if (dir === rel) return '';
  return dir.endsWith(`/${rel}`) ? dir.slice(0, dir.length - rel.length - 1) : null;
}

export function createJavaResolver(host: PackHost, repoRoot: string, sourceFiles: string[]): (fromFile: string, spec: string) => ResolveResult {
  const { createResolverKit, external, internalAll, unresolved } = host.resolveKit;
  const kit = createResolverKit('java', repoRoot, sourceFiles);
  const exists = (rel: string): boolean => { try { return fs.statSync(path.join(repoRoot, rel)).isFile(); } catch { return false; } };
  const read = (rel: string): string | null => { try { return fs.readFileSync(path.join(repoRoot, rel), 'utf8'); } catch { return null; } };

  // Modules: the nearest folder above a file that holds a build file (looked up once per folder).
  const moduleDirs = new Map<string, string | null>();
  const BUILD_FILES = ['pom.xml', 'build.gradle', 'build.gradle.kts'];
  const moduleOfDir = (dir: string): string => {
    if (!moduleDirs.has(dir)) moduleDirs.set(dir, BUILD_FILES.some((f) => exists(path.posix.join(dir, f))) ? dir : null);
    const own = moduleDirs.get(dir)!;
    if (own !== null) return own;
    return dir === '' ? '' : moduleOfDir(kit.dirOf(dir));
  };

  const infos = new Map<string, FileInfo>();
  const byType = new Map<string, FileInfo[]>();
  const byPackage = new Map<string, FileInfo[]>();
  const declared = new Set<string>();           // the declared packages themselves
  const roots = new Set<string>();
  for (const file of [...kit.files].sort()) {
    if (!file.endsWith('.java')) continue;
    const text = read(file);
    if (text === null) { host.log('java-resolve', 'unreadable', { file }); continue; }
    const facts = scanJava(text);
    const info: FileInfo = { file, pkg: facts.pkg, types: facts.types, set: sourceSetOf(file), module: moduleOfDir(kit.dirOf(file)) };
    infos.set(file, info);
    (byPackage.get(info.pkg) ?? byPackage.set(info.pkg, []).get(info.pkg)!).push(info);
    for (const t of facts.types) (byType.get(`${info.pkg}\0${t}`) ?? byType.set(`${info.pkg}\0${t}`, []).get(`${info.pkg}\0${t}`)!).push(info);
    if (info.pkg !== '') declared.add(info.pkg);
    const root = sourceRootOf(file, info.pkg);
    if (root !== null) roots.add(root);
    else host.log('java-resolve', 'root-mismatch', { file, pkg: info.pkg });
  }
  host.log('java-resolve', 'index', { files: infos.size, packages: byPackage.size, types: byType.size, roots: [...roots].sort().slice(0, 20), modules: new Set([...infos.values()].map((i) => i.module)).size });

  // Dependencies of a module and the folders above it, read once per folder.
  const depsOfDir = new Map<string, Dependency[]>();
  function dependenciesIn(dir: string): Dependency[] {
    let deps = depsOfDir.get(dir);
    if (!deps) {
      deps = [];
      const pom = read(path.posix.join(dir, 'pom.xml'));
      if (pom !== null) deps.push(...mavenDependencies(pom));
      for (const f of ['build.gradle', 'build.gradle.kts']) {
        const script = read(path.posix.join(dir, f));
        if (script !== null) deps.push(...gradleDependencies(script));
      }
      const catalog = read(path.posix.join(dir, 'gradle', 'libs.versions.toml'));
      if (catalog !== null) deps.push(...catalogDependencies(catalog));
      depsOfDir.set(dir, deps);
    }
    return deps;
  }
  function dependenciesFor(file: string): Dependency[] {
    const all: Dependency[] = [];
    for (let dir = kit.dirOf(file); ; dir = kit.dirOf(dir)) {
      all.push(...dependenciesIn(dir));
      if (dir === '') break;
    }
    return all.filter((d, i) => all.findIndex((o) => o.group === d.group && o.artifact === d.artifact) === i);
  }

  /** The files of `candidates` that `from` may see (`main`; a file of another source set sees them all: test sees testFixtures), narrowed to its own module when some are there. */
  function visibleTo(from: FileInfo | undefined, candidates: FileInfo[] | undefined): FileInfo[] {
    const seen = (candidates ?? []).filter((c) => !from || c.set === 'main' || from.set !== 'main' || c.set === from.set);
    if (seen.length < 2 || !from) return seen;
    const same = seen.filter((c) => c.module === from.module);
    return same.length > 0 ? same : seen;
  }

  const targets = (files: FileInfo[]): ResolveResult => internalAll(files.map((f) => f.file));

  /** The file(s) of the type a dotted name ends at: the longest package prefix whose package declares the next segment. */
  function typeFiles(from: FileInfo | undefined, segs: string[]): FileInfo[] {
    for (let i = segs.length - 1; i >= 1; i--) {
      const hits = visibleTo(from, byType.get(`${segs.slice(0, i).join('.')}\0${segs[i]}`));
      if (hits.length > 0) return hits;
    }
    return [];
  }

  function notInScan(from: FileInfo | undefined, fromFile: string, spec: string, base: string): ResolveResult {
    const pkg = packagePartOf(base) || base;
    if (isJdkPackage(pkg)) return external(pkg);
    const dep = dependencyOf(pkg, from ? dependenciesFor(fromFile) : []);
    if (dep) return external(dep);
    const segs = pkg.split('.');
    // the repo owns the import when its package is, or lies below, or is the parent of, a package the scan declares
    const owned = declared.has(pkg) || segs.some((_, i) => declared.has(segs.slice(0, i + 1).join('.')));
    if (!owned) return external(segs.slice(0, Math.min(3, segs.length)).join('.'));   // a guess: the build file does not name the library
    // the package family is in the scan but the type is not: generated or skipped source (the kit adds `target-ignored` when the file is on disk)
    const rel = pkg.replace(/\./g, '/');
    const type = base.slice(pkg.length + 1).split('.')[0];
    if (type) kit.firstExisting([...roots].map((r) => path.posix.join(r, rel, `${type}.java`)));
    return unresolved(`no scanned file declares '${base}': package '${pkg}' ${declared.has(pkg) ? 'is in the scan but has no such type' : 'lies below a package the scan declares'}`);
  }

  function resolveWild(from: FileInfo | undefined, fromFile: string, spec: string): ResolveResult {
    const at = spec.indexOf('@');
    const name = spec.slice(WILD_PREFIX.length, at);
    const wilds = spec.slice(at + 1).split(',').map((s) => s.replace(/\.\*$/, ''));
    const hits = wilds.flatMap((p) => visibleTo(from, byType.get(`${p}\0${name}`)));
    if (hits.length > 0) return targets(hits);
    // the type may be of the file's own package (no import needed): the call judge cannot follow it, but it is no library either
    if (from && visibleTo(from, byType.get(`${from.pkg}\0${name}`)).length > 0) return unresolved(`'${name}' is a type of the file's own package '${from.pkg}'`);
    const outside = wilds.filter((p) => !byPackage.has(p));
    if (outside.length > 0 && outside.length === wilds.length) {
      const first = outside[0];
      return isJdkPackage(first) ? external(first) : external(dependencyOf(first, dependenciesFor(fromFile)) ?? first);
    }
    return unresolved(`'${name}' is declared in none of ${wilds.map((p) => `${p}.*`).join(', ')}`);
  }

  return kit.resolver((fromFile, spec): ResolveResult => {
    const from = infos.get(fromFile);
    if (spec.startsWith(WILD_PREFIX)) return resolveWild(from, fromFile, spec);
    const star = spec.endsWith('.*');
    const base = star ? spec.slice(0, -2) : spec;
    if (star) {
      const files = visibleTo(from, byPackage.get(base));
      if (files.length > 0) return targets(files);
    }
    const segs = base.split('.');
    const hits = typeFiles(from, segs);
    if (hits.length > 0) return targets(hits);
    return notInScan(from, fromFile, spec, base);
  });
}
