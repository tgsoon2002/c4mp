import { createIncludeResolver } from './cfamily/includes';
import type { PackHost, ResolveResult } from './kit';

/** The include resolver of a C++ file: the shared C-family resolver (cfamily/includes.ts) with the id and log tag `cpp`. */
export function createCppResolver(
  host: PackHost,
  repoRoot: string,
  sourceFiles: string[]
): (fromFile: string, spec: string) => ResolveResult {
  return createIncludeResolver(host, { lang: 'cpp' }, repoRoot, sourceFiles);
}
