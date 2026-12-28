import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';
import type { LanguageDescriptor } from '../../../src/languages/define';
import type { FileOutline } from '../../../src/types';
import { releaseTree } from '../../../src/languages/treesitter';

// Shared by the Shell pack's tests: the pack loaded through the real loader (`path:` entry) into the test file's own
// language registry, and small helpers over its descriptor.

export const PACK = path.resolve(__dirname, '..');
export const SHSHOP = path.join(PACK, 'test', 'fixtures', 'shshop');

/** The `shell` descriptor, loaded from the pack folder. */
export async function loadShell(): Promise<LanguageDescriptor> {
  const anchor = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-shpack-')));
  try {
    const { prepareLanguages } = await import('../../../src/languages/packs/loader');
    await prepareLanguages(['typescript', `path:${PACK}`], { anchor });
  } finally {
    fs.rmSync(anchor, { recursive: true, force: true });
  }
  const { getHandlers } = await import('../../../src/languages');
  return getHandlers(['shell'])[0] as LanguageDescriptor;
}

/** Parse `code` as file `file`, run `use` on the tree and free it. */
export function withTree<T>(sh: LanguageDescriptor, code: string, file: string, use: (tree: ReturnType<LanguageDescriptor['parse']>) => T): T {
  const tree = sh.parse(code, file);
  try { return use(tree); } finally { releaseTree(tree); }
}

export function outlineOf(sh: LanguageDescriptor, code: string, file = 'a.sh'): FileOutline {
  return withTree(sh, code, file, (tree) => sh.outline(tree, file, code));
}

/** `kind name start-end` per element, for compact expectations. */
export function brief(o: FileOutline): string[] {
  return o.elements.map((e) => `${e.kind} ${e.name} ${e.startLine}-${e.endLine}`);
}

/** `name start-end` per value of the side list. */
export function briefValues(o: FileOutline): string[] {
  return (o.values ?? []).map((e) => `${e.name} ${e.startLine}-${e.endLine}`);
}

/** A scratch repo: `files` (repo-relative path -> text) written under a new temp folder; `cleanup` removes it. */
export function makeRepo(files: Record<string, string>): { root: string; files: string[]; cleanup(): void } {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-shrepo-')));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return { root, files: Object.keys(files).filter((f) => /\.(?:sh|bash)$/.test(f)).sort(), cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}
