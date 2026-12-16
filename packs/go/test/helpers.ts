import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';
import type { LanguageDescriptor } from '../../../src/languages/define';
import type { FileOutline } from '../../../src/types';
import { releaseTree } from '../../../src/languages/treesitter';

// Shared by the Go pack's tests: the pack loaded through the real loader (`path:` entry) into the test file's own
// language registry, and small helpers over its descriptor.

export const PACK = path.resolve(__dirname, '..');
export const PROJECT = path.resolve(PACK, '..', '..');
export const GOSHOP = path.join(PACK, 'test', 'fixtures', 'goshop');

/** The `go` descriptor, loaded from the pack folder. Go is no built-in language, so no registry reset is needed. */
export async function loadGo(): Promise<LanguageDescriptor> {
  const anchor = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-gopack-')));
  try {
    const { prepareLanguages } = await import('../../../src/languages/packs/loader');
    await prepareLanguages(['typescript', `path:${PACK}`], { anchor });
  } finally {
    fs.rmSync(anchor, { recursive: true, force: true });
  }
  const { getHandlers } = await import('../../../src/languages');
  return getHandlers(['go'])[0] as LanguageDescriptor;
}

/** Parse `code` as file `file`, run `use` on the tree and free it. */
export function withTree<T>(go: LanguageDescriptor, code: string, file: string, use: (tree: ReturnType<LanguageDescriptor['parse']>) => T): T {
  const tree = go.parse(code, file);
  try { return use(tree); } finally { releaseTree(tree); }
}

export function outlineOf(go: LanguageDescriptor, code: string, file = 'a.go'): FileOutline {
  return withTree(go, code, file, (tree) => go.outline(tree, file, code));
}

/** `kind name start-end[ stub]` per element, for compact expectations. */
export function brief(o: FileOutline): string[] {
  return o.elements.map((e) => `${e.kind} ${e.name} ${e.startLine}-${e.endLine}${e.stub ? ` ${e.stub}` : ''}`);
}

/** A scratch repo: `files` (repo-relative path -> text) written under a new temp folder; `cleanup` removes it. */
export function makeRepo(files: Record<string, string>): { root: string; files: string[]; cleanup(): void } {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-gorepo-')));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return { root, files: Object.keys(files).filter((f) => f.endsWith('.go')).sort(), cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}
