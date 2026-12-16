import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

jest.mock('../src/history/meta', () => {
  const actual = jest.requireActual('../src/history/meta');
  return { ...actual, readMeta: jest.fn(actual.readMeta) };
});

import { readMeta } from '../src/history/meta';
import { openScanSession } from '../src/scan/session';
import { runSnapshot } from '../src/pipeline';
import { Plan } from '../src/types';

const emptyPlan = (files: string[]): Plan => ({ files, elements: [], relations: [], issues: [] });

describe('ScanSession', () => {
  let repo: string;
  beforeAll(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'c4pm-session-'));
    fs.writeFileSync(path.join(repo, 'package.json'), '{"name":"sess"}');
    fs.writeFileSync(path.join(repo, 'a.ts'), 'import { b } from "./b";\nexport const a = b;\n');
    fs.writeFileSync(path.join(repo, 'b.ts'), 'export const b = 1;\n');
  });
  afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));
  beforeEach(() => (readMeta as jest.Mock).mockClear());

  it('snapshotFor(a) then snapshotFor(b) builds the core once and reads meta once', () => {
    const s = openScanSession(repo, {});
    const a = s.snapshotFor(emptyPlan(['a.c4']));
    const core1 = s.core();
    const b = s.snapshotFor(emptyPlan(['b.c4']));
    expect(s.core()).toBe(core1);
    expect(readMeta).toHaveBeenCalledTimes(1);
    expect(a).not.toBe(b);
  });

  it('memoises per plan content and treats no plan as its own key', () => {
    const s = openScanSession(repo, {});
    expect(s.snapshotFor(emptyPlan(['a.c4']))).toBe(s.snapshotFor(emptyPlan(['a.c4'])));
    expect(s.snapshotFor()).toBe(s.snapshotFor(undefined));
  });

  it('is lazy and sessions do not share state', () => {
    const s1 = openScanSession(repo, {});
    expect(readMeta).not.toHaveBeenCalled();
    s1.core();
    openScanSession(repo, {}).core();
    expect(readMeta).toHaveBeenCalledTimes(2);
  });

  it('matches runSnapshot output', () => {
    const createdAt = '2026-01-01T00:00:00.000Z';
    const viaRun = runSnapshot({ repo, write: false, quiet: true });
    const viaSession = openScanSession(repo, {}).snapshotFor();
    viaRun.meta.createdAt = viaSession.meta.createdAt = createdAt;
    expect(viaSession).toEqual(viaRun);
  });
});

// SCAN-4 (b322): a session that keeps every call gives, for fewer calls, the snapshot a session with those calls gives.
describe('ScanSession calls levels', () => {
  let repo: string;
  beforeAll(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-session-calls-'));
    fs.writeFileSync(path.join(repo, 'package.json'), '{"name":"calls"}');
    fs.writeFileSync(path.join(repo, 'a.ts'), 'import { b } from "./b";\nexport function a(): number {\n  return b();\n}\n');
    fs.writeFileSync(path.join(repo, 'b.ts'), 'export function b(): number {\n  return 1;\n}\n');
    fs.writeFileSync(path.join(repo, 'a.test.ts'), 'import { a } from "./a";\nit("a", () => {\n  a();\n});\n');
  });
  afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

  const createdAt = '2026-01-01T00:00:00.000Z';
  const norm = (s: ReturnType<ReturnType<typeof openScanSession>['snapshotFor']>) => ({ ...s, meta: { ...s.meta, createdAt } });

  it.each([['tests' as const], [false as const]])('calls %s from a true session = a session with those calls', (level) => {
    const wide = openScanSession(repo, {}, { collectCalls: true });
    expect(wide.collectCalls).toBe(true);
    const narrow = wide.snapshotFor(undefined, { calls: level });
    const own = openScanSession(repo, {}, level ? { collectCalls: level } : {}).snapshotFor();
    expect(norm(narrow)).toEqual(norm(own));
    expect(narrow.calls?.map((c) => c.file)).toEqual(level === 'tests' ? ['a.test.ts'] : undefined);
    expect(wide.snapshotFor().calls?.map((c) => c.file)).toEqual(['a.test.ts', 'a.ts', 'b.ts']);
  });

  it('memoises per calls level and refuses more calls than the session keeps', () => {
    const s = openScanSession(repo, {}, { collectCalls: 'tests' });
    expect(s.snapshotFor(undefined, { calls: false })).toBe(s.snapshotFor(undefined, { calls: false }));
    expect(s.snapshotFor(undefined, { calls: false })).not.toBe(s.snapshotFor());
    expect(() => s.snapshotFor(undefined, { calls: true })).toThrow(/keeps calls tests, asked for true/);
  });
});
