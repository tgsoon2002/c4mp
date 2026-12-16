// Wiring of the Problems panel: the language server session, the findings store, the DiagnosticCollection `c4mp`.
import * as vscode from 'vscode';
import type { C4mpCommand } from './c4mpBinary';
import { startLspSession } from './lspSession';
import { isInsideRepo } from './openSource';
import type { LspSession } from './lspSession';
import { createProblemsStore } from './problemsStore';
import type { DiagnosticItem, ProblemsStore } from './problemsStore';
import { visible } from './problemsLevel';
import type { Level } from './problemsLevel';
import type { ProjectState } from './projectState';
import { log, showLog } from './output';

export interface ProblemsDeps {
  state: ProjectState;
  getCommand(): C4mpCommand | null;
}

export interface ProblemsHandle {
  store: ProblemsStore;
  getSession(): LspSession | null;
  /** Stops and starts the language server again (the c4mp.restartServer command). */
  restart(): void;
}

const SEVERITY: Record<1 | 2 | 3, vscode.DiagnosticSeverity> = {
  1: vscode.DiagnosticSeverity.Error,
  2: vscode.DiagnosticSeverity.Warning,
  3: vscode.DiagnosticSeverity.Information,
};

function toDiagnostic(it: DiagnosticItem): vscode.Diagnostic {
  const d = new vscode.Diagnostic(new vscode.Range(it.line, it.character, it.endLine, it.endCharacter), it.message, SEVERITY[it.severity]);
  d.source = 'c4mp';
  d.code = it.code;
  return d;
}

/** Puts what the store holds at `level` into the collection. No server call, no restart. */
export function applyLevel(store: ProblemsStore, collection: vscode.DiagnosticCollection, level: Level): void {
  collection.clear();
  for (const uri of store.uris()) {
    const shown = store.itemsOf(uri).filter((i) => visible(i.severity, level));
    collection.set(vscode.Uri.parse(uri), shown.map(toDiagnostic));
  }
}

export function registerProblems(context: vscode.ExtensionContext, deps: ProblemsDeps): ProblemsHandle {
  const collection = vscode.languages.createDiagnosticCollection('c4mp');
  const store = createProblemsStore();
  let session: LspSession | null = null;
  let key = '';
  let chain: Promise<void> = Promise.resolve();

  const repaint = (): void => applyLevel(store, collection, deps.state.get().settings.problemsLevel);
  const sub = store.onDidChange(repaint);

  async function sync(): Promise<void> {
    const snap = deps.state.get();
    const cmd = deps.getCommand();
    const want = snap.binary === 'ok' && cmd !== null && snap.project.repo !== null && snap.settings.lspEnabled;
    const next = want ? JSON.stringify([cmd, snap.project.repo, snap.settings.extraArgs]) : '';
    if (next === key) return;
    key = next;
    const old = session;
    session = null;
    if (old) await old.stop();
    store.clear();
    if (!want || !cmd || snap.project.repo === null) return;
    session = startLspSession({
      cmd,
      repo: snap.project.repo,
      extraArgs: snap.settings.extraArgs,
      onDiagnostics: (uri, items) => store.set(uri, items),
      onLog: log,
      onExit: (code, willRestart) => {
        log(`c4mp lsp exited with code ${code ?? 'null'}${willRestart ? '; restarting' : ''}`);
        if (!willRestart) {
          void vscode.window.showErrorMessage('The C4MP language server stopped and was restarted too often.', 'Show log', 'Restart').then((pick) => {
            if (pick === 'Show log') showLog();
            else if (pick === 'Restart') handle.restart();
          });
        }
      },
    });
  }
  const queue = (): void => {
    chain = chain.then(sync).catch((e: unknown) => log(`problems: ${e instanceof Error ? e.message : String(e)}`));
  };

  context.subscriptions.push(
    collection,
    deps.state.onDidChange(() => {
      repaint(); // a level change shows at once: no server call, no restart
      queue();
    }),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      const repo = deps.state.get().project.repo;
      if (session && repo !== null && doc.uri.scheme === 'file' && isInsideRepo(repo, doc.uri.fsPath)) session.didSave(doc.uri.toString());
    }),
    { dispose: () => sub.dispose() },
    { dispose: () => void session?.stop() },
  );
  queue();
  const handle: ProblemsHandle = {
    store,
    getSession: () => session,
    restart: () => {
      key = '';
      queue();
    },
  };
  return handle;
}
