// The third-party dependencies a Maven or Gradle build declares, as (group, artifact) pairs, read with patterns (no XML or
// Groovy parser): what lets an unresolved import name the library it comes from. Comments are stripped first. Not read: a
// dependency declared through a Gradle plugin DSL or a variable (`implementation(libs.foo)` is read through the version
// catalog gradle/libs.versions.toml when it exists), a pom property used as a group (`${project.groupId}`), a parent pom
// that is not in the scan.

export interface Dependency { group: string; artifact: string }

const dedupe = (deps: Dependency[]): Dependency[] => {
  const seen = new Set<string>();
  return deps.filter((d) => { const k = `${d.group}:${d.artifact}`; if (seen.has(k)) return false; seen.add(k); return true; });
};

const tag = (block: string, name: string): string | null => {
  const m = new RegExp(`<${name}>\\s*([^<\\s][^<]*?)\\s*</${name}>`).exec(block);
  return m ? m[1] : null;
};

/** `<dependency>` blocks of a pom.xml (dependencies, dependencyManagement, plugin dependencies alike). */
export function mavenDependencies(xml: string): Dependency[] {
  const text = xml.replace(/<!--[\s\S]*?-->/g, '');
  const out: Dependency[] = [];
  for (const m of text.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
    const group = tag(m[1], 'groupId');
    const artifact = tag(m[1], 'artifactId');
    if (group && artifact && !group.includes('${')) out.push({ group, artifact });
  }
  return dedupe(out);
}

/**
 * Dependency declarations of a build.gradle / build.gradle.kts: `implementation 'g:a:v'`, `api("g:a:v")`,
 * `testImplementation group: 'g', name: 'a', version: 'v'` and `classpath "g:a:v"`; a platform or BOM too.
 */
export function gradleDependencies(script: string): Dependency[] {
  const text = script.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  const out: Dependency[] = [];
  for (const m of text.matchAll(/(?:^|[\s(,])["']([\w.-]+):([\w.-]+)(?::[^"'\s]*)?["']/g)) out.push({ group: m[1], artifact: m[2] });
  for (const m of text.matchAll(/group\s*[:=]\s*["']([\w.-]+)["']\s*,\s*name\s*[:=]\s*["']([\w.-]+)["']/g)) out.push({ group: m[1], artifact: m[2] });
  return dedupe(out);
}

/** `module = "g:a"` and `group = "g", name = "a"` entries of a Gradle version catalog (gradle/libs.versions.toml). */
export function catalogDependencies(toml: string): Dependency[] {
  const text = toml.replace(/(^|\s)#[^\n]*/g, '$1');
  const out: Dependency[] = [];
  for (const m of text.matchAll(/module\s*=\s*["']([\w.-]+):([\w.-]+)["']/g)) out.push({ group: m[1], artifact: m[2] });
  for (const m of text.matchAll(/group\s*=\s*["']([\w.-]+)["']\s*,\s*name\s*=\s*["']([\w.-]+)["']/g)) out.push({ group: m[1], artifact: m[2] });
  for (const m of text.matchAll(/^\s*[\w.-]+\s*=\s*["']([\w.-]+):([\w.-]+):[^"']+["']/gm)) out.push({ group: m[1], artifact: m[2] });
  return dedupe(out);
}

/** The dependency an import belongs to: its group is a package prefix of the import; with several of one group the artifact decides if it can. */
export function dependencyOf(pkg: string, deps: Dependency[]): string | null {
  const groups = deps.filter((d) => pkg === d.group || pkg.startsWith(`${d.group}.`));
  if (groups.length === 0) return null;
  const longest = Math.max(...groups.map((d) => d.group.length));
  const best = groups.filter((d) => d.group.length === longest);
  if (best.length === 1) return `${best[0].group}:${best[0].artifact}`;
  const rest = pkg.slice(best[0].group.length + 1).split('.');
  const named = best.filter((d) => rest.some((seg) => seg.length > 2 && d.artifact.split(/[-_.]/).includes(seg)));
  return named.length === 1 ? `${named[0].group}:${named[0].artifact}` : best[0].group;
}
