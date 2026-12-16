import { getHandlers } from '../src/languages';
import { extractParsed } from '../src/parseCache';
import { EditError } from '../src/edit/errors';
import { applyRenames, definitionNameNodes, testTitleNode } from '../src/edit/rename';
import { elementsNamed } from '../src/languages/treesitter';

const ts = getHandlers(['typescript'])[0];
const py = getHandlers(['python'])[0];

function nodes(handler: typeof ts, file: string, code: string, name: string, role?: 'test') {
  const { outline } = extractParsed(handler, file, code, false, role);
  const el = elementsNamed(outline, name)[0];
  expect(el).toBeDefined();
  return { el, tree: handler.parse(code, file) };
}

/** [line, column] (1-based) of each node. */
function where(list: { startPosition: { row: number; column: number } }[]): number[][] {
  return list.map((n) => [n.startPosition.row + 1, n.startPosition.column + 1]);
}

describe('definitionNameNodes', () => {
  const cases: [string, typeof ts, string, string, string, number[][]][] = [
    ['TS function', ts, 'a.ts', 'function go() {\n  return 1;\n}\n', 'go', [[1, 10]]],
    ['TS export function', ts, 'a.ts', '/** Doc. */\nexport function go() {\n  return 1;\n}\n', 'go', [[2, 17]]],
    ['TS generator', ts, 'a.ts', 'function* gen() {\n  yield 1;\n}\n', 'gen', [[1, 11]]],
    ['TS method', ts, 'a.ts', 'class Box {\n  @dec()\n  open(): void {\n    go();\n  }\n}\n', 'Box.open', [[3, 3]]],
    ['TS arrow const', ts, 'a.ts', 'export const add = (a: number) => a + 1;\n', 'add', [[1, 14]]],
    ['TS object-literal method', ts, 'a.ts', 'const o = {\n  run() {\n    return 1;\n  },\n};\n', 'o.run', [[2, 3]]],
    ['TS object-literal pair', ts, 'a.ts', 'const o = {\n  go: () => 2,\n};\n', 'o.go', [[2, 3]]],
    ['TS overloads', ts, 'a.ts',
      'export function ov(a: string): void;\nexport function ov(a: number): void;\nexport function ov(a: any): void {\n  go(a);\n}\n', 'ov',
      [[1, 17], [2, 17], [3, 17]]],
    ['TS method overloads', ts, 'a.ts',
      'class C {\n  m(a: string): void;\n  m(a: number): void;\n  m(a: any): void {\n    go();\n  }\n}\n', 'C.m',
      [[2, 3], [3, 3], [4, 3]]],
    ['Python def', py, 'a.py', 'def go():\n    return 1\n', 'go', [[1, 5]]],
    ['Python decorated def', py, 'a.py', '@deco\ndef go():\n    return 1\n', 'go', [[2, 5]]],
    ['Python method', py, 'a.py', 'class Box:\n    def open(self):\n        return 1\n', 'Box.open', [[2, 9]]],
  ];

  it.each(cases)('%s', (_label, handler, file, code, name, expected) => {
    const { el, tree } = nodes(handler, file, code, name);
    const found = definitionNameNodes(tree, el, name);
    expect(found.map((n) => n.text)).toEqual(expected.map(() => name.split('.').pop()));
    expect(where(found)).toEqual(expected);
  });
});

describe('testTitleNode', () => {
  const cases: [string, string, string, string | null][] = [
    ['single quotes', "describe('d', () => {\n  it('x', () => {\n    go();\n  });\n});\n", 'd › x', "'x'"],
    ['double quotes', 'it("x", () => {\n  go();\n});\n', 'x', '"x"'],
    ['it.each', "it.each(t)('x %s', (v) => {\n  go(v);\n});\n", 'x %s', "'x %s'"],
    ['template with ${}', 'it(`x ${n}`, () => {\n  go();\n});\n', 'x ${n}', '`x ${n}`'],
    ['title above the callback', "it(\n  'x',\n  () => {\n    go();\n  },\n);\n", 'x', "'x'"],
  ];

  it.each(cases)('%s', (_label, code, name, text) => {
    const { outline } = extractParsed(ts, 'a.test.ts', code, false, 'test');
    const el = outline.elements.find((e) => e.kind === 'test' && (e.name === name || e.name.endsWith(` ${name}`)));
    expect(el).toBeDefined();
    const node = testTitleNode(ts.parse(code, 'a.test.ts'), el!);
    expect(node?.text ?? null).toBe(text);
  });
});

describe('applyRenames', () => {
  const site = (line: number, column: number, old = 'old', text = 'neu') => ({ line, column, old, text });

  it('rewrites two sites on one line (column shift) and keeps CRLF', () => {
    const code = 'old(old);\r\nx = old;\r\n';
    expect(applyRenames(code, [site(1, 5), site(1, 1), site(2, 5)])).toBe('neu(neu);\r\nx = neu;\r\n');
  });

  it('keeps a missing final newline and counts identical sites once', () => {
    expect(applyRenames('a\nold', [site(2, 1), site(2, 1)])).toBe('a\nneu');
  });

  it('counts the column in UTF-16 code units', () => {
    expect(applyRenames('é = old;\n', [site(1, 5)])).toBe('é = neu;\n');
  });

  it.each([
    ['text not there', [site(1, 2)], 'changed'],
    ['line past the end', [site(9, 1)], 'changed'],
    ['conflicting texts', [site(1, 1, 'old', 'a'), site(1, 1, 'old', 'b')], 'invalid'],
  ] as const)('%s throws %s', (_label, sites, code) => {
    const run = () => applyRenames('old\n', [...sites]);
    expect(run).toThrow(EditError);
    try { run(); } catch (e) { expect((e as EditError).code).toBe(code); }
  });
});
