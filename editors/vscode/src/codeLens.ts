// CodeLens above functions: the adapter (VS Code provider, cache, one outline run per file). Pure parts: codeLensModel.ts.
import * as vscode from 'vscode';
import * as fs from 'fs';
import { MAX_LENSES, inProgressItemFor, lensesFor, needsOwnerItem } from './codeLensModel';
import type { LensSpec } from './codeLensModel';
import { keyedFlight } from './keyedFlight';
import { outlineKey, parseOutline, realOwner, repoRelative } from './side/fileSection';
import { boundRun, repoOf } from './side/sideContext';
import type { SideDeps } from './side/sideContext';

const LANGUAGES = ['typescript', 'typescriptreact', 'javascript', 'javascriptreact', 'python', 'rust', 'csharp', 'php', 'cpp', 'swift'];

export function registerCodeLens(context: vscode.ExtensionContext, deps: SideDeps): void {
  const changed = new vscode.EventEmitter<void>();
  let generation = 0;
  const cache = new Map<string, LensSpec[]>(); // key: outlineKey(path, mtime, generation)
  const running = keyedFlight<LensSpec[]>(); // per cache key: one outline run for the same file state
  let boardText: string | null = null; // `board list --json` of this generation, read only for the owner fallback
  const ownerUids = new Map<string, string | null>();

  async function ownerItemMap(run: NonNullable<ReturnType<typeof boundRun>>, repo: string, owners: string[]): Promise<(id: string) => string | null> {
    if (boardText === null) {
      const b = await run(['board', 'list', '--json']);
      boardText = b.code === 0 ? b.stdout : '';
    }
    const found = new Map<string, string | null>();
    for (const id of owners) {
      if (!ownerUids.has(id)) {
        const r = await run(['plan', 'show', id, '--json', '--repo', repo]);
        let uid: string | null = null;
        if (r.code === 0) {
          try {
            const u = (JSON.parse(r.stdout) as { uid?: unknown }).uid;
            uid = typeof u === 'string' ? u : null;
          } catch {
            uid = null;
          }
        }
        ownerUids.set(id, uid);
      }
      const uid = ownerUids.get(id) ?? null;
      found.set(id, uid === null ? null : inProgressItemFor(boardText, uid));
    }
    return (id) => found.get(id) ?? null;
  }

  async function compute(repo: string, rel: string): Promise<LensSpec[]> {
    const run = boundRun(deps);
    if (!run) return [];
    try {
      const r = await run(['outline', rel, '--json', '--with', 'callers,items', '--repo', repo]);
      if (r.code !== 0) return []; // not in the scan: no lenses, never an error toast
      const outline = parseOutline(r.stdout);
      let ownerItem: ((id: string) => string | null) | undefined;
      if (needsOwnerItem(outline)) {
        const owners = new Set<string>();
        const walk = (list: typeof outline.elements): void => {
          for (const e of list) {
            const owner = realOwner(e.owner);
            if (owner) owners.add(owner.id);
            if (e.children) walk(e.children);
          }
        };
        walk(outline.elements);
        ownerItem = await ownerItemMap(run, repo, [...owners]);
      }
      return lensesFor(outline, { max: MAX_LENSES, ownerItem });
    } catch {
      return [];
    }
  }

  const provider: vscode.CodeLensProvider = {
    onDidChangeCodeLenses: changed.event,
    async provideCodeLenses(document) {
      const state = deps.state.get();
      if (!state.settings.codeLensEnabled || state.binary !== 'ok') return [];
      const repo = repoOf(deps);
      if (repo === null || document.uri.scheme !== 'file') return [];
      const rel = repoRelative(repo, document.uri.fsPath);
      if (rel === null) return [];
      let mtime = 0;
      try {
        mtime = fs.statSync(document.uri.fsPath).mtimeMs;
      } catch {
        // keep 0
      }
      const key = outlineKey(rel, mtime, generation);
      const hit = cache.get(key);
      if (!hit) {
        // keyed by the cache key (file, mtime, generation): a save during a run starts its own run
        const p = running(key, () =>
          compute(repo, rel).then((l) => {
            if (cache.size > 100) cache.clear();
            cache.set(key, l);
            return l;
          }),
        );
        return toLenses(await p);
      }
      return toLenses(hit);
    },
  };

  function toLenses(specs: LensSpec[]): vscode.CodeLens[] {
    return specs.map((s) => new vscode.CodeLens(new vscode.Range(s.line, 0, s.line, 0), { title: s.title, command: s.commandId, arguments: [s.arg] }));
  }

  const invalidate = (): void => {
    generation++;
    cache.clear();
    boardText = null;
    ownerUids.clear();
    changed.fire();
  };
  context.subscriptions.push(
    changed,
    vscode.languages.registerCodeLensProvider(LANGUAGES.map((language) => ({ language, scheme: 'file' })), provider),
    vscode.workspace.onDidSaveTextDocument(invalidate),
    deps.state.onDidChange(invalidate),
  );
}
