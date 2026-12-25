import * as fs from 'fs';
import * as path from 'path';
import { COMMANDS } from '../editors/vscode/src/commandTable';
import { SETTINGS } from '../editors/vscode/src/settings';
import { PLAN_TAB_PATTERN } from '../editors/vscode/src/side/planDocText';

const ext = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'editors', 'vscode', 'package.json'), 'utf8'));
const root = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
const PALETTE = [
  'c4mp.init', 'c4mp.serve.start', 'c4mp.serve.stop', 'c4mp.serve.copyLink', 'c4mp.openMap',
  'c4mp.export', 'c4mp.check', 'c4mp.setProjectFolder', 'c4mp.report', 'c4mp.version',
];

describe('extension package.json', () => {
  it('version goes with Project/package.json (only the last number may differ); identity', () => {
    expect(ext.version.replace(/\.\d+$/, '')).toBe(root.version.replace(/\.\d+$/, ''));
    expect(ext.publisher).toBe('tgsoon2002');
    expect(ext.name).toBe('c4mp');
  });
  it('contributes.commands equals COMMANDS (ids and titles)', () => {
    expect(ext.contributes.commands.map((c: any) => [c.command, c.title])).toEqual(COMMANDS.map((c) => [c.id, c.title]));
  });
  it('palette set is exactly the ten ids; every other id is hidden with when false', () => {
    const hidden = new Set(ext.contributes.menus.commandPalette.filter((m: any) => m.when === 'false').map((m: any) => m.command));
    const shown = ext.contributes.commands.map((c: any) => c.command).filter((id: string) => !hidden.has(id));
    expect(shown).toEqual(PALETTE);
    expect(COMMANDS.filter((c) => c.palette).map((c) => c.id)).toEqual(PALETTE);
    for (const id of ['c4mp.moveItem', 'c4mp.moveItem.planned', 'c4mp.moveItem.inProgress', 'c4mp.moveItem.done']) expect(hidden.has(id)).toBe(true);
  });
  it('main points into out/', () => {
    expect(ext.main).toBe('./out/editors/vscode/src/extension.js');
  });
  it('configuration keys equal the SETTINGS table, all c4mp. prefixed, with defaults', () => {
    const props = ext.contributes.configuration.properties;
    expect(Object.keys(props).sort()).toEqual(Object.keys(SETTINGS).sort());
    for (const k of Object.keys(props)) {
      expect(k.startsWith('c4mp.')).toBe(true);
      expect(props[k].default).toEqual(SETTINGS[k]);
    }
    expect(props['c4mp.serve.autoStart'].type).toBe('boolean');
    expect(props['c4mp.serve.autoStart'].default).toBe(false);
  });
  it('the extension README lists every setting with its default, and no other', () => {
    const readme = fs.readFileSync(path.join(__dirname, '..', 'editors', 'vscode', 'README.md'), 'utf8');
    const rows = [...readme.split('## Settings')[1].split('\n## ')[0].matchAll(/^\| `(c4mp\.[\w.]+)` \| (.+?) \|/gm)];
    expect(rows.map((r) => r[1]).sort()).toEqual(Object.keys(SETTINGS).sort());
    for (const [, key, shown] of rows) expect([key, shown]).toEqual([key, SETTINGS[key] === '' ? 'empty' : '`' + (typeof SETTINGS[key] === 'string' ? SETTINGS[key] : JSON.stringify(SETTINGS[key])) + '`']);
  });
  it('webview/context has the three status entries', () => {
    const w = ext.contributes.menus['webview/context'];
    expect(w.map((m: any) => m.command)).toEqual(['c4mp.moveItem.planned', 'c4mp.moveItem.inProgress', 'c4mp.moveItem.done']);
    for (const m of w) expect(m.when).toContain('webviewSection == c4mp-item');
  });
  it('activation and trust', () => {
    expect(ext.activationEvents.some((e: string) => e.includes('.c4mp'))).toBe(true);
    expect(ext.capabilities.untrustedWorkspaces.restrictedConfigurations).toContain('c4mp.path');
  });
  it('views order', () => {
    expect(ext.contributes.views.c4mp.map((v: any) => v.id)).toEqual(['c4mp.you', 'c4mp.settings', 'c4mp.board', 'c4mp.checks', 'c4mp.file', 'c4mp.arch']);
    expect(ext.contributes.views.c4mp.filter((v: any) => v.visibility === 'collapsed').map((v: any) => v.id)).toEqual(['c4mp.checks', 'c4mp.file', 'c4mp.arch']);
  });
  it('b1279 bug 1: workspaceContains names a file inside the data folder, never only the folder (VS Code matches files)', () => {
    const patterns = ext.activationEvents.filter((e: string) => e.startsWith('workspaceContains:')).map((e: string) => e.slice('workspaceContains:'.length));
    expect(patterns).toEqual(['**/.c4mp/config.json', '**/.c4pm/config.json', '**/.c4mp/projects/**/*.c4', '**/.c4pm/projects/**/*.c4']);
    for (const p of patterns) expect(path.posix.basename(p)).not.toMatch(/^\.c4[mp]+$/);
    // b1285: a plan folder without config.json (the Shop fixture holds only projects/) starts the extension too
    const matches = (file: string): boolean =>
      patterns.some((p: string) => new RegExp('^' + p.replace(/\./g, '\\.').replace(/\*\*\/|\*/g, (g) => (g === '*' ? '[^/]*' : '(?:.*/)?')) + '$').test(file));
    const shop = path.join(__dirname, 'fixtures', 'sim-demo-shop');
    const files = (fs.readdirSync(shop, { recursive: true }) as string[]).map((f) => f.split(path.sep).join('/'));
    expect(files.some((f) => /^\.c4[mp]+\/config\.json$/.test(f))).toBe(false);
    expect(files.filter(matches)).toEqual(['.c4pm/projects/shop/plan/shop.c4']);
    expect(['sub/.c4mp/projects/a/plan/more/x.c4', 'docs/x.c4', '.c4mp/projects/a/board/board.json'].map(matches)).toEqual([true, false, false]);
  });
  it('b1279 bug 7: the plan tabs are plain text, whatever the file name ends in', () => {
    expect(ext.contributes.languages).toEqual([{ id: 'plaintext', filenamePatterns: [PLAN_TAB_PATTERN] }]);
  });
});
