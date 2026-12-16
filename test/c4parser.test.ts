import * as path from 'path';
import { parseC4, parsePlan } from '../src/plan/parser';
import { locateElement } from '../src/c4/editMeta';

const FIXTURE_ROOT = path.join(__dirname, 'fixtures/phofast');

describe('c4parser', () => {
  it('parses PhoFast fixture correctly', () => {
    const files = [
      'src/architecture.c4',
      'src/api/auth/auth.c4',
      'src/api/menu/menu.c4',
      'src/api/orders/orders.c4',
      'src/api/payments/payments.c4',
      'src/api/notify/notify.c4',
      'src/web/pages/pages.c4',
    ];

    const plan = parsePlan(FIXTURE_ROOT, files);

    // Should have 15 elements
    expect(plan.elements).toHaveLength(15);

    // Should have 5 relations
    expect(plan.relations).toHaveLength(5);

    // Should have 0 issues
    expect(plan.issues).toHaveLength(0);

    // Check specific elements
    const customer = plan.elements.find(e => e.id === 'customer');
    expect(customer).toBeDefined();
    expect(customer?.kind).toBe('person');
    expect(customer?.title).toBe('Customer');

    const auth = plan.elements.find(e => e.id === 'phofast.api.auth');
    expect(auth).toBeDefined();
    expect(auth?.kind).toBe('component');
    expect(auth?.title).toBe('Auth Service');
    expect(auth?.technology).toBe('JWT / Passport.js');
    expect(auth?.description).toBe('Handles login tokens');
    expect(auth?.metadata.status).toBe('done');
    expect(auth?.links).toHaveLength(1);
    expect(auth?.links[0].raw).toBe('./index.ts#L6-L13');
  });

  it('recovers from broken elements without throwing', () => {
    const text = 'model { x = component \'X\' {';
    const result = parseC4(text, 'test.c4');

    expect(result.issues.length).toBeGreaterThan(0);
    expect(result.elements.length).toBeGreaterThan(0); // Should still parse the element
  });

  it('handles multiple links in an element', () => {
    const text = `
model {
  a = system 'A' {
    link ./path1 'first'
    link ./path2 'second'
  }
}
    `;
    const result = parseC4(text, 'test.c4');

    expect(result.issues).toHaveLength(0);
    expect(result.elements).toHaveLength(1);
    expect(result.elements[0].links).toHaveLength(2);
    expect(result.elements[0].links[0].raw).toBe('./path1');
    expect(result.elements[0].links[1].raw).toBe('./path2');
  });

  it('handles nested extend declarations', () => {
    const text = `
model {
  extend a.b {
    c = component 'C' {
      technology 'Tech'
    }
  }
}
    `;
    const result = parseC4(text, 'test.c4');

    expect(result.issues).toHaveLength(0);
    expect(result.elements).toHaveLength(1);
    expect(result.elements[0].id).toBe('a.b.c');
    expect(result.elements[0].parent).toBe('a.b');
  });

  it('handles implicit relations in element body', () => {
    const text = `
model {
  a = system 'A' {
    -> b
  }
}
    `;
    const result = parseC4(text, 'test.c4');

    expect(result.issues).toHaveLength(0);
    expect(result.elements).toHaveLength(1);
    expect(result.relations).toHaveLength(1);
    expect(result.relations[0].from).toBe('a');
    expect(result.relations[0].to).toBe('b');
  });
});

describe('c4parser unquoted metadata value (P14-T37)', () => {
  it('reports an unquoted value with key and line, and does not store it', () => {
    const text = [
      'model {',                       // 1
      "  x = component 'X' {",         // 2
      '    metadata {',                // 3
      '      status done',             // 4
      "      owner 'kien'",            // 5
      '    }',                         // 6
      '  }',                           // 7
      '}',                             // 8
    ].join('\n');
    const r = parseC4(text, 'x.c4');
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0].message).toContain('metadata value must be quoted (key status)');
    expect(r.issues[0].line).toBe(4);
    expect(r.issues[0].file).toBe('x.c4');
    const x = r.elements.find(e => e.id === 'x')!;
    expect(x.metadata.status).toBeUndefined();
    expect(x.metadata.owner).toBe('kien');
  });

  it('quoted value gives no issue', () => {
    const text = "model {\n  x = component 'X' {\n    metadata {\n      status 'done'\n    }\n  }\n}\n";
    const r = parseC4(text, 'x.c4');
    expect(r.issues).toHaveLength(0);
    expect(r.elements.find(e => e.id === 'x')!.metadata.status).toBe('done');
  });

  it('phofast fixture plan files produce no issue', () => {
    const files = [
      'src/architecture.c4',
      'src/api/auth/auth.c4',
      'src/api/menu/menu.c4',
      'src/api/orders/orders.c4',
      'src/api/payments/payments.c4',
      'src/api/notify/notify.c4',
      'src/web/pages/pages.c4',
    ];
    expect(parsePlan(FIXTURE_ROOT, files).issues).toHaveLength(0);
  });
});

describe('c4parser relation with a body (P14-T46)', () => {
  const wrap = (inner: string) => `model {\n  s = system 'S' {\n    a = container 'A'\n    b = container 'B'\n  }\n${inner}\n}\n`;

  it('(a) body then plain relation -> 2 relations', () => {
    const r = parseC4(wrap("  s.a -> s.b 'x' {\n    style dashed\n  }\n  s.a -> s.b 'y'"), 't.c4');
    expect(r.issues).toHaveLength(0);
    expect(r.relations.map(x => x.label)).toEqual(['x', 'y']);
  });

  it('(b) two relations with bodies in a row -> 2', () => {
    const r = parseC4(wrap("  s.a -> s.b 'x' { style dashed }\n  s.a -> s.b 'y' { style dotted }"), 't.c4');
    expect(r.issues).toHaveLength(0);
    expect(r.relations).toHaveLength(2);
  });

  it('(c) body on the last line before the closing brace -> 1', () => {
    const r = parseC4(wrap("  s.a -> s.b 'x' {\n    style dashed\n  }"), 't.c4');
    expect(r.issues).toHaveLength(0);
    expect(r.relations).toHaveLength(1);
  });

  it('(d) nested braces inside the body keep this and the next relation', () => {
    const r = parseC4(wrap("  s.a -> s.b 'x' {\n    style { line dashed }\n  }\n  s.a -> s.b 'y'"), 't.c4');
    expect(r.issues).toHaveLength(0);
    expect(r.relations.map(x => x.label)).toEqual(['x', 'y']);
  });

  it('(e) body followed by an element -> relation and element both parsed', () => {
    const r = parseC4(wrap("  s.a -> s.b 'x' {\n    style dashed\n  }\n  t = system 'T'"), 't.c4');
    expect(r.issues).toHaveLength(0);
    expect(r.relations).toHaveLength(1);
    expect(r.elements.some(e => e.id === 't')).toBe(true);
  });

  it('(f) implicit and explicit relations with bodies inside an element body -> 2 each', () => {
    const r1 = parseC4("model {\n  a = system 'A' {\n    -> b 'x' { style dashed }\n    -> c\n  }\n  b = system 'B'\n  c = system 'C'\n}\n", 't.c4');
    expect(r1.issues).toHaveLength(0);
    expect(r1.relations).toHaveLength(2);
    const r2 = parseC4("model {\n  a = system 'A' {\n    a -> b 'x' { style dashed }\n    a -> c\n  }\n  b = system 'B'\n  c = system 'C'\n}\n", 't.c4');
    expect(r2.issues).toHaveLength(0);
    expect(r2.relations).toHaveLength(2);
  });
});

describe('c4parser endLine (P13-T2b)', () => {
  it('sets source.endLine to the closing-brace line; equals line for one-line elements', () => {
    const text = [
      'model {',                       // 1
      "  a = system 'A' {",            // 2
      "    b = container 'B' {",       // 3
      "      c = component 'C'",       // 4  one-line, no body
      "      d = component 'D' { }",   // 5  one-line body
      '    }',                         // 6
      '  }',                           // 7
      '}',                             // 8
    ].join('\n');
    const r = parseC4(text, 'x.c4');
    expect(r.issues).toHaveLength(0);
    const pos = (id: string) => r.elements.find(e => e.id === id)!.source;
    expect(pos('a')).toEqual({ file: 'x.c4', line: 2, endLine: 7 });
    expect(pos('a.b')).toEqual({ file: 'x.c4', line: 3, endLine: 6 });
    expect(pos('a.b.c')).toEqual({ file: 'x.c4', line: 4, endLine: 4 });
    expect(pos('a.b.d')).toEqual({ file: 'x.c4', line: 5, endLine: 5 });
  });

  it('unterminated body still gets an endLine >= line', () => {
    const r = parseC4("model {\n  x = component 'X' {\n    technology 'T'\n", 'x.c4');
    const x = r.elements.find(e => e.id === 'x')!;
    expect(x.source.endLine).toBeGreaterThanOrEqual(x.source.line);
  });
});

// b178 (PS-3.18): a lone word on its line gives a parse issue and no longer swallows the next line.
describe('stray word (b178, PS-3.18)', () => {
  const MSG = "stray word 'stray': expected = or -> after it";
  it.each([
    {
      name: 'top level: the next element is kept',
      lines: ['model {', '  stray', "  web = container 'Web'", "  api = container 'Api'", '}'],
      ids: ['web', 'api'],
      parents: [null, null],
      issues: [{ line: 2, message: MSG }],
    },
    {
      name: 'in a body: the next element is kept',
      lines: ['model {', "  sys = system 'S' {", '    stray', "    web = container 'Web'", "    api = container 'Api'", '  }', '}'],
      ids: ['sys', 'sys.web', 'sys.api'],
      parents: [null, 'sys', 'sys'],
      issues: [{ line: 3, message: MSG }],
    },
    {
      name: 'right before }: the brace closes the block, the sibling keeps parent null',
      lines: ['model {', "  sys = system 'S' {", "    web = container 'Web'", '    stray', '  }', "  other = system 'O'", '}'],
      ids: ['sys', 'sys.web', 'other'],
      parents: [null, 'sys', null],
      issues: [{ line: 4, message: MSG }],
    },
    {
      name: 'a word with more tokens on its line: line skipped, no issue (tolerant reading, unchanged)',
      lines: ['model {', "  sys = system 'S' {", '    oops foo', "    web = container 'Web'", '  }', '}'],
      ids: ['sys', 'sys.web'],
      parents: [null, 'sys'],
      issues: [],
    },
  ])('$name', ({ lines, ids, parents, issues }) => {
    const r = parseC4(lines.join('\n') + '\n', 'x.c4');
    expect(r.elements.map(e => e.id)).toEqual(ids);
    expect(r.elements.map(e => e.parent)).toEqual(parents);
    expect(r.issues.map(i => ({ line: i.line, message: i.message }))).toEqual(issues);
  });
});

// Stress run 2 (b538, inputs in Document/Test Runs/2026-11-14-Stress2/failing/b538/): a file the reader cannot finish
// gives a plan issue with its line instead of dropping the rest without a word.
describe('silent drops become plan issues (b716-b720)', () => {
  const issuesOf = (text: string) => parseC4(text, 'x.c4').issues.map(i => ({ line: i.line, message: i.message }));
  const ids = (text: string) => parseC4(text, 'x.c4').elements.map(e => e.id);

  it.each([
    {
      name: 'b716: unclosed { in specification (specification-unbalanced)',
      lines: ['specification {', '  element system', '  element component {', '}', '', 'model {', "  shop = system 'Shop'", '}'],
      issues: [{ line: 9, message: 'unclosed { (opened at line 1)' }],
    },
    {
      name: 'b716: unclosed { in a relation body (it takes the model block with it)',
      lines: ['model {', "  a = system 'A'", "  b = system 'B'", '  a -> b {', '  x'],
      issues: [{ line: 6, message: 'unclosed { (opened at line 4)' }, { line: 6, message: 'expected } (opened at line 1)' }],
    },
    {
      name: 'b717: unclosed /* inside model (unclosed-block-comment); the cut-off model block is reported too',
      lines: ['model {', '  /* unclosed', "  shop = system 'Shop'", '}'],
      issues: [{ line: 2, message: 'unterminated block comment (opened at line 2)' }, { line: 5, message: 'expected } (opened at line 1)' }],
    },
    {
      name: 'b717: unclosed /* at the end of the file (unclosed-block-comment-at-end)',
      lines: ['model {', "  shop = system 'Shop'", '}', '/* never closed }'],
      issues: [{ line: 4, message: 'unterminated block comment (opened at line 4)' }],
    },
    {
      name: 'b718: missing final } of the model block (missing-final-brace)',
      lines: ['model {', "  shop = system 'Shop' {", "    api = container 'Api'", '  }'],
      issues: [{ line: 5, message: 'expected } (opened at line 1)' }],
    },
    {
      name: 'b718: missing } of an element names the brace of each open block',
      lines: ['model {', "  shop = system 'Shop' {", "    api = container 'Api'"],
      issues: [{ line: 4, message: 'expected } (opened at line 2)' }, { line: 4, message: 'expected } (opened at line 1)' }],
    },
    {
      name: 'closed blocks and comments: no issue (unchanged)',
      lines: ['specification { element system { } }', 'model {', '  /* a { */', "  shop = system 'Shop' {", "    metadata { status 'done' }", '  }', '}'],
      issues: [],
    },
  ])('$name', ({ lines, issues }) => {
    expect(issuesOf(lines.join('\n') + '\n')).toEqual(issues);
  });

  it('b717: the last character of an unclosed comment is comment too (it was read as a token)', () => {
    expect(issuesOf("model {\n  a = system 'A'\n}\n/* x }")).toEqual([{ line: 4, message: 'unterminated block comment (opened at line 4)' }]);
  });

  it('b716: the elements after the unclosed block are still dropped, but now with the issue', () => {
    const text = ['specification {', '  element component {', '}', 'model {', "  shop = system 'Shop'", '}', ''].join('\n');
    expect(ids(text)).toEqual([]);
    expect(issuesOf(text)).toEqual([{ line: 7, message: 'unclosed { (opened at line 1)' }]);
  });

  it('b719: one leading BOM reads as no BOM (manual-bom-before-model): same elements, relations, lines; no issue', () => {
    const plain = ['model {', "  a = system 'A'", "  b = system 'B'", '  a -> b', '}', ''].join('\n');
    const withBom = parseC4('﻿' + plain, 'x.c4');
    const without = parseC4(plain, 'x.c4');
    expect(withBom.issues).toEqual([]);
    expect(withBom.elements).toEqual(without.elements);
    expect(withBom.relations).toEqual(without.relations);
    expect(withBom.relations).toHaveLength(1);
  });

  it('b719: only ONE BOM is stripped; a second one is still an unexpected word on line 1', () => {
    expect(issuesOf("﻿﻿model {\n  a = system 'A'\n}\n")[0]).toEqual({ line: 1, message: 'unexpected word' });
  });

  it('b720: 2000 levels deep (deep-nesting-2000-probe): no stack overflow, one issue, the deep block is skipped, the rest reads', () => {
    const N = 2000;
    const lines = ['model {'];
    for (let i = 0; i < N; i++) lines.push(`${' '.repeat(i)}n${i} = component 'Level ${i}' {`);
    for (let i = N - 1; i >= 0; i--) lines.push(`${' '.repeat(i)}}`);
    lines.push("  after = system 'After'", '  n0 -> after', '}', '');
    const r = parseC4(lines.join('\n'), 'x.c4');
    // model is level 1, n0 level 2, ...: n499 would open level 501, so its body is skipped (n499 itself is kept)
    expect(r.issues.map(i => ({ line: i.line, message: i.message }))).toEqual([
      { line: 501, message: 'nesting deeper than 500 levels (line 501)' },
    ]);
    expect(r.elements).toHaveLength(501);
    expect(r.elements[499].id.endsWith('.n499')).toBe(true);
    expect(r.elements[499].source.endLine).toBe(1 + N + (N - 499));   // the line of n499's own }
    expect(r.elements[500].id).toBe('after');
    expect(r.relations.map(x => [x.from, x.to])).toEqual([['n0', 'after']]);
  });

  it('b720: 499 nested elements in model (500 levels) read whole, no issue', () => {
    const N = 499;
    const lines = ['model {'];
    for (let i = 0; i < N; i++) lines.push(`n${i} = component 'L' {`);
    for (let i = 0; i < N; i++) lines.push('}');
    lines.push('}', '');
    const r = parseC4(lines.join('\n'), 'x.c4');
    expect(r.issues).toEqual([]);
    expect(r.elements).toHaveLength(N);
  });
});

// Stress run of 3/12/2026 (Document/Test Runs/2026-12-03-Input/repros): no plan content is lost without an issue.
describe('silent loss from the input stress run (b1103-b1105)', () => {
  const read = (lines: string[], eol = '\n') => {
    const r = parseC4(lines.join(eol) + eol, 'x.c4');
    return { ids: r.elements.map(e => e.id), issues: r.issues.map(i => ({ line: i.line, message: i.message })) };
  };

  it('b1103 (r02): a stray word before a declaration and a missing = in a body give one issue each', () => {
    const r = read([
      'model {',
      "  shop = system 'S' {",
      "    api = container 'A'",
      "    junk web = container 'Web'",
      "    db container 'Db'",
      "    cache = container 'Cache'",
      '  }',
      '}',
    ]);
    expect(r.ids).toEqual(['shop', 'shop.api', 'shop.cache']);
    expect(r.issues).toEqual([
      { line: 4, message: "stray word 'junk': expected = or -> after it" },
      { line: 5, message: "expected = after 'db' (before 'container')" },
    ]);
  });

  it('b1103: the same lines in a model block, and a stray word before a relation', () => {
    const r = read(['model {', "  a = system 'A'", "  junk b = system 'B'", "  c system 'C'", '  x a -> c', '}']);
    expect(r.ids).toEqual(['a']);
    expect(r.issues).toEqual([
      { line: 3, message: "stray word 'junk': expected = or -> after it" },
      { line: 4, message: "expected = after 'c' (before 'system')" },
      { line: 5, message: "stray word 'x': expected = or -> after it" },
    ]);
  });

  it('b1103: other lines the reader skips stay without an issue (tolerant reading, b178)', () => {
    const r = read(['model {', "  sys = system 'S' {", '    oops foo', '    icon tech:react', "    web = container 'Web'", '  }', '}']);
    expect(r.ids).toEqual(['sys', 'sys.web']);
    expect(r.issues).toEqual([]);
  });

  it('b1104 (r01): a model block inside specification gives an issue (its elements are not read)', () => {
    const r = read(['specification {', '  element container', '  model {', "    zz = system 'ZZ'", '  }', '}']);
    expect(r.ids).toEqual([]);
    expect(r.issues).toEqual([
      { line: 3, message: 'model block inside specification (opened at line 1): its elements are not read; close the specification block first' },
    ]);
  });

  it('b1104: an extend block inside specification too; a kind named model or extend is no block', () => {
    const r = read(['specification {', '  element model { }', '  element extend', '  extend a {', "    b = container 'B'", '  }', '}', 'model {', "  a = system 'A'", '}']);
    expect(r.ids).toEqual(['a']);
    expect(r.issues).toEqual([
      { line: 4, message: 'extend block inside specification (opened at line 1): its elements are not read; close the specification block first' },
    ]);
  });

  // b1105 (r03): a lone CR ends a line, so a // comment no longer swallows the rest of the file; lines count as with LF.
  const R03 = ['// note', 'model {', "  shop = system 'S' {", "    api = container 'A'", '  }', '}'];
  it.each([
    { name: 'lone CR', eol: '\r' },
    { name: 'CRLF', eol: '\r\n' },
    { name: 'LF', eol: '\n' },
  ])('b1105: $name line ends read the same (elements, lines, end lines)', ({ eol }) => {
    const r = parseC4(R03.join(eol) + eol, 'x.c4');
    expect(r.issues).toEqual([]);
    expect(r.elements.map(e => [e.id, e.source.line, e.source.endLine])).toEqual([['shop', 3, 5], ['shop.api', 4, 4]]);
  });

  it('b1105: lone CR inside a block comment and a multi-line string counts lines; an issue gets the right line', () => {
    const text = ['/* a', 'b */', 'model {', "  x = system 'X", "Y'", '  stray', '}', ''].join('\r');
    expect(parseC4(text, 'x.c4').issues.map(i => ({ line: i.line, message: i.message }))).toEqual([
      { line: 6, message: "stray word 'stray': expected = or -> after it" },
    ]);
  });

  it('b1105: the edit walker reads a lone-CR file as the parser does', () => {
    const text = R03.join('\r') + '\r';
    expect(locateElement(text, 'shop.api')).not.toBeNull();
  });
});
