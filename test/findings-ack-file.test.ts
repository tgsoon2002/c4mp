import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ackLine, formatCheckText, loadAcks, parseAckFile, serializeAckFile, splitNotChecked } from '../src/findings';
import { writeAckFileGuarded } from '../src/findings/ackFile';
import { ackFileFindings, collectFindings } from '../src/check/collect';
import { findPlan } from '../src/scan/planScan';
import { openProject } from '../src/scan/project';
import { scanWithPlan } from '../src/scan/planScan';
import type { PlanFinding, ProjectPaths } from '../src/types';

// FIND-3 (b326, K2(b)): the ack file acknowledged.json: schema, read, write, its findings, and the ack line of the check text.

const f = (severity: PlanFinding['severity'], rule: string, id: string): PlanFinding => ({ severity, rule, id, message: `${rule} ${id}` });

describe('parseAckFile / serializeAckFile (FIND-3)', () => {
  const file = { schemaVersion: 1 as const, entries: [
    { rule: 'shared-auto', glob: 'src/render/**', reason: 'shared on purpose', added: '2026-12-08' },
    { rule: 'planned-not-built', id: 'shop.api.fn', reason: 'next sprint', added: '2026-12-08' },
  ] };

  it('round trip: serialize then parse gives the same entries; keys in the order rule, id|glob, reason, added', () => {
    const text = serializeAckFile(file);
    expect(parseAckFile(text)).toEqual(file);
    expect(text.endsWith('}\n')).toBe(true);
    expect(Object.keys(JSON.parse(text).entries[1])).toEqual(['rule', 'id', 'reason', 'added']);
  });

  it.each([
    ['not JSON', '{', /not valid JSON/],
    ['wrong version', '{"schemaVersion":2,"entries":[]}', /schemaVersion must be 1/],
    ['both id and glob', '{"schemaVersion":1,"entries":[{"rule":"r","id":"a","glob":"b","reason":"x","added":"2026-01-01"}]}', /exactly one of id or glob/],
    ['neither id nor glob', '{"schemaVersion":1,"entries":[{"rule":"r","reason":"x","added":"2026-01-01"}]}', /exactly one of id or glob/],
    ['no reason', '{"schemaVersion":1,"entries":[{"rule":"r","id":"a","reason":"","added":"2026-01-01"}]}', /reason must be a non-empty string/],
    ['bad date', '{"schemaVersion":1,"entries":[{"rule":"r","id":"a","reason":"x","added":"yesterday"}]}', /added must be a date/],
    ['unknown key', '{"schemaVersion":1,"entries":[{"rule":"r","id":"a","reason":"x","added":"2026-01-01","who":"K"}]}', /unknown key 'who'/],
  ])('refuses %s', (_name, text, msg) => {
    expect(() => parseAckFile(text)).toThrow(msg);
  });
});

describe('loadAcks and the guarded write (FIND-3)', () => {
  let dir: string;
  let project: ProjectPaths;
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-ackfile-')));
    project = { projectDir: path.join(dir, 'p') } as ProjectPaths;
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('no project or no file: no entries and no error', () => {
    expect(loadAcks(null)).toEqual({ file: null, text: null, entries: [], error: null });
    expect(loadAcks(project)).toEqual({ file: path.join(dir, 'p', 'acknowledged.json'), text: null, entries: [], error: null });
  });

  it('a bad file: no entries and the error (never a throw)', () => {
    fs.mkdirSync(project.projectDir);
    fs.writeFileSync(path.join(project.projectDir, 'acknowledged.json'), '{"schemaVersion":1}');
    const r = loadAcks(project);
    expect(r.entries).toEqual([]);
    expect(r.error).toMatch(/entries must be an array/);
  });

  it('writes a new file, refuses when the file changed since it was read', () => {
    const file = path.join(project.projectDir, 'acknowledged.json');
    const text = serializeAckFile({ schemaVersion: 1, entries: [] });
    writeAckFileGuarded(file, null, text);
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
    expect(() => writeAckFileGuarded(file, null, text)).toThrow(/changed since it was read/);
  });

  it('a text that does not read back is rolled back', () => {
    const file = path.join(project.projectDir, 'acknowledged.json');
    const good = serializeAckFile({ schemaVersion: 1, entries: [] });
    writeAckFileGuarded(file, null, good);
    expect(() => writeAckFileGuarded(file, good, '{"schemaVersion":3}')).toThrow(/^rolled back acknowledged.json/);
    expect(fs.readFileSync(file, 'utf8')).toBe(good);
  });
});

describe('ackFileFindings (FIND-3)', () => {
  it('one stale-ack info per stale entry, one ack-file-invalid warning for a bad file', () => {
    const found = ackFileFindings('acknowledged.json is invalid\nentries must be an array', [
      { rule: 'shared-auto', glob: 'gone/**', reason: 'r', added: '2026-12-08' },
    ]);
    expect(found).toEqual([
      { severity: 'warning', rule: 'ack-file-invalid', id: 'acknowledged.json', message: 'acknowledged.json is invalid; entries must be an array' },
      {
        severity: 'info', rule: 'stale-ack', id: 'acknowledged.json#shared-auto:gone/**',
        message: "ack of shared-auto glob gone/** matches no finding (fixed, renamed or removed): c4mp ack remove shared-auto --glob 'gone/**' --yes",
      },
    ]);
  });
});

describe('formatCheckText with acks (FIND-3)', () => {
  const raw = [
    f('critical', 'unassigned-code', 'src/c.ts#q'),
    f('info', 'shared-auto', 'src/render/a.ts#x'),
    f('info', 'shared-auto', 'src/render/b.ts#y'),
    f('info', 'shared-auto', 'src/tags.ts#z'),
  ];
  const acks = [{ rule: 'shared-auto', glob: 'src/render/**', reason: 'r', added: '2026-12-08' }];

  it('acked findings are not listed and not counted in the header; one ack line counts them', () => {
    const lines = formatCheckText(raw, 'shop', { acks, all: true }).split('\n');
    expect(lines[0]).toBe('c4mp check · shop · 2 findings (1 critical, 0 warning, 1 info)');
    expect(lines.some((l) => l.includes('src/render'))).toBe(false);
    expect(lines[lines.length - 1]).toBe('2 acknowledged in acknowledged.json');
  });

  it('acking every shared-auto finding leaves one summary line for them', () => {
    const text = formatCheckText(raw, 'shop', { acks: [{ rule: 'shared-auto', glob: 'src/**', reason: 'r', added: '2026-12-08' }] });
    expect(text.split('\n')).toEqual([
      'c4mp check · shop · 1 findings (1 critical, 0 warning, 0 info)',
      expect.stringMatching(/^critical unassigned-code/),
      '3 acknowledged in acknowledged.json',
    ]);
  });

  it('no acks: no ack line, same text as before', () => {
    expect(formatCheckText(raw, 'shop', { acks: [] })).toBe(formatCheckText(raw, 'shop'));
    expect(ackLine(0, [])).toBeNull();
  });

  it('stale entries are named on the ack line', () => {
    const stale = [{ rule: 'planned-not-built', id: 'app.gone', reason: 'r', added: '2026-12-08' }];
    expect(ackLine(2, stale)).toBe('2 acknowledged in acknowledged.json; 1 stale ack matches nothing: planned-not-built id app.gone (c4mp ack list)');
  });

  it('b1171: an entry of an opt-in rule that did not run is not checked, not stale; once it ran, it is stale', () => {
    const e = (rule: string, id: string) => ({ rule, id, reason: 'r', added: '2026-12-08' });
    const stale = [e('link-drift', 'shop.a'), e('layer-skip', 'x'), e('planned-not-built', 'app.gone')];
    const none = splitNotChecked(stale, new Set());
    expect(none.stale.map((a) => a.rule)).toEqual(['planned-not-built']);
    expect(none.notChecked.map((a) => a.rule)).toEqual(['link-drift', 'layer-skip']);
    expect(splitNotChecked(stale, new Set(['link-drift', 'layer-skip'])).stale).toEqual(stale);
    expect(ackLine(0, [], none.notChecked)).toBe('0 acknowledged in acknowledged.json; 2 not checked in this run (link-drift: check --link-drift, layer-skip: config layers.skip: true)');
  });
});

describe('collectFindings: stale acks are computed before --min-severity (FIND-3)', () => {
  let dir: string;
  beforeAll(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-ackcollect-')));
    fs.cpSync(path.join(__dirname, 'fixtures', 'transitive-shared'), dir, { recursive: true });
    fs.mkdirSync(path.join(dir, '.c4mp'));
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const collect = (minSeverity: 'info' | 'warning') => {
    const { config, project } = openProject(dir, {});
    const found = findPlan(dir, config);
    const snapshot = scanWithPlan(dir, config, found.plan!, {});
    return collectFindings(dir, project, found.plan!, snapshot, { today: '2026-12-08', planDir: found.dir, config, minSeverity });
  };

  it('an ack of info findings is not stale under --min-severity warning; acknowledged holds the covered findings of all', () => {
    const { project } = openProject(dir, {});
    fs.mkdirSync(project!.projectDir, { recursive: true });
    fs.writeFileSync(path.join(project!.projectDir, 'acknowledged.json'), serializeAckFile({ schemaVersion: 1, entries: [
      { rule: 'shared-auto', glob: 'src/**', reason: 'r', added: '2026-12-08' },
      { rule: 'shared-auto', glob: 'gone/**', reason: 'r', added: '2026-12-08' },
    ] }));
    const atInfo = collect('info');
    expect(atInfo.acks.acknowledged.map((x) => x.id).sort()).toEqual(['src/b.ts#stepB', 'src/c.ts#stepC']);
    expect(atInfo.acks.stale.map((a) => a.glob)).toEqual(['gone/**']);
    expect(atInfo.all.filter((x) => x.rule === 'stale-ack').map((x) => x.id)).toEqual(['acknowledged.json#shared-auto:gone/**']);
    const atWarning = collect('warning');
    expect(atWarning.acks.stale.map((a) => a.glob)).toEqual(['gone/**']);
    expect(atWarning.acks.acknowledged).toEqual([]);
    expect(atWarning.all.some((x) => x.rule === 'stale-ack')).toBe(false);   // info, cut by --min-severity
  });
});
