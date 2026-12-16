// The Output channel "C4MP". Never print a serve link or a key here.
import * as vscode from 'vscode';

let channel: vscode.OutputChannel | undefined;

export function getOutput(): vscode.OutputChannel {
  if (!channel) channel = vscode.window.createOutputChannel('C4MP');
  return channel;
}

export function log(line: string): void {
  getOutput().appendLine(line);
}

export function showLog(): void {
  getOutput().show(true);
}
