// Read-only text tabs for board items (scheme `c4mp-item`). S3 adds `c4mp-plan` to this file. Adapter.
import * as vscode from 'vscode';
import { ITEM_SCHEME, PlanTextStore, PLAN_SCHEME, itemDocArgv, itemDocText, itemUriParts, parseItemUri, parsePlanUri, planDocArgv, planUriParts } from './planDocText';
import { failureLine } from '../runC4mp';
import { boundRun, notReadyText, repoOf } from './sideContext';
import type { SideDeps } from './sideContext';

export class ItemDocProvider implements vscode.TextDocumentContentProvider {
  constructor(private readonly deps: SideDeps) {}

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const parts = parseItemUri(uri.path, uri.query);
    if (!parts) return 'Not an item address.\n';
    const run = boundRun(this.deps);
    if (!run) return `${notReadyText(this.deps)}\n`;
    try {
      return itemDocText(await run(itemDocArgv(parts.repo, parts.id)), parts.id);
    } catch (e) {
      return `Could not show ${parts.id}: ${e instanceof Error ? e.message : String(e)}\n`;
    }
  }
}

export function registerPlanDocs(context: vscode.ExtensionContext, deps: SideDeps): void {
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(ITEM_SCHEME, new ItemDocProvider(deps)));
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(PLAN_SCHEME, new PlanDocProvider(deps)));
}

/** Text of the plan tabs, filled by openPlanDoc (the one `plan show` run) and re-read when a tab is reopened. */
const planChanged = new vscode.EventEmitter<vscode.Uri>();
const planTexts = new PlanTextStore((key) => planChanged.fire(vscode.Uri.parse(key)));

export class PlanDocProvider implements vscode.TextDocumentContentProvider {
  readonly onDidChange = planChanged.event;

  constructor(private readonly deps: SideDeps) {}

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const known = planTexts.take(uri.toString()); // taken once: a later reopen runs `plan show` again
    if (known !== undefined) return known;
    const parts = parsePlanUri(uri.query);
    if (!parts) return 'Not a plan address.\n';
    const run = boundRun(this.deps);
    if (!run) return `${notReadyText(this.deps)}\n`;
    try {
      const r = await run(planDocArgv(parts.repo, parts.file));
      return r.code === 0 ? r.stdout : `Could not show the plan of ${parts.file}: ${failureLine(r)}\n`;
    } catch (e) {
      return `Could not show the plan of ${parts.file}: ${e instanceof Error ? e.message : String(e)}\n`;
    }
  }
}

/**
 * Opens `c4mp plan show <file>` as a read-only tab "Plan: <file>". Returns a one-line message instead when c4mp
 * answers an error (for example `no component owns '<file>'`); no tab is opened then.
 */
export async function openPlanDoc(deps: SideDeps, file: string): Promise<string | null> {
  const repo = repoOf(deps);
  const run = boundRun(deps);
  if (repo === null || !run) return 'c4mp is not ready. Run "C4MP: Show Version".';
  let r;
  try {
    r = await run(planDocArgv(repo, file));
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  if (r.code !== 0) return failureLine(r);
  const uri = vscode.Uri.from(planUriParts(repo, file));
  planTexts.put(uri.toString(), r.stdout); // fires onDidChange so an already open tab re-reads at once
  const doc = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(doc, { preview: true });
  return null;
}

/** Opens `c4mp board show <id>` as a read-only tab. */
export async function openItemDoc(repo: string, id: string): Promise<void> {
  const p = itemUriParts(repo, id);
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.from(p));
  await vscode.window.showTextDocument(doc, { preview: true });
}
