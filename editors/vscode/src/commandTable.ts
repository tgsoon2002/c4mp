// The command table: pure data, no `vscode` import, so tests can read it. commands.ts re-exports it.
export interface CommandInfo {
  id: string;
  title: string;
  /** true: shown in the command palette (the ten ids K chose); false: internal, hidden with `when: false`. */
  palette: boolean;
}

export const COMMANDS: readonly CommandInfo[] = [
  { id: 'c4mp.init', title: 'C4MP: Init Plan Here', palette: true },
  { id: 'c4mp.serve.start', title: 'C4MP: Start Live Serve', palette: true },
  { id: 'c4mp.serve.stop', title: 'C4MP: Stop Live Serve', palette: true },
  { id: 'c4mp.serve.copyLink', title: 'C4MP: Copy Serve Link', palette: true },
  { id: 'c4mp.openMap', title: 'C4MP: Open Map', palette: true },
  { id: 'c4mp.export', title: 'C4MP: Export Map...', palette: true },
  { id: 'c4mp.check', title: 'C4MP: Check Project', palette: true },
  { id: 'c4mp.setProjectFolder', title: 'C4MP: Set Project Folder...', palette: true },
  { id: 'c4mp.report', title: 'C4MP: Report a Problem...', palette: true },
  { id: 'c4mp.version', title: 'C4MP: Show Version', palette: true },
  { id: 'c4mp.start', title: 'C4MP: Start Engine', palette: false },
  { id: 'c4mp.reveal', title: 'C4MP: Reveal', palette: false },
  { id: 'c4mp.openFile', title: 'C4MP: Open File', palette: false },
  { id: 'c4mp.planForFile', title: 'C4MP: Plan for File', palette: false },
  { id: 'c4mp.newItem', title: 'C4MP: New Item', palette: false },
  { id: 'c4mp.openItem', title: 'C4MP: Open Item', palette: false },
  { id: 'c4mp.restartServer', title: 'C4MP: Restart Server', palette: false },
  { id: 'c4mp.changeMe', title: 'C4MP: Change Who I Am', palette: false },
  { id: 'c4mp.changePort', title: 'C4MP: Change Port', palette: false },
  { id: 'c4mp.showChecks', title: 'C4MP: Show Checks', palette: false },
  { id: 'c4mp.reloadMap', title: 'C4MP: Reload Map', palette: false },
  { id: 'c4mp.moveItem', title: 'C4MP: Move Item', palette: false },
  { id: 'c4mp.moveItem.planned', title: 'Planned', palette: false },
  { id: 'c4mp.moveItem.inProgress', title: 'In progress', palette: false },
  { id: 'c4mp.moveItem.done', title: 'Done', palette: false },
];
