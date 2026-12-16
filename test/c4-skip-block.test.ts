import { parseC4 } from '../src/plan/parser';
import { locateElement, setElementMetadata } from '../src/c4/editMeta';
import { addElementText } from '../src/c4/editAdd';
import { planRemoval } from '../src/c4/removeElement';
import type { Plan } from '../src/types';

// b1213: a skipped line that ends in `{` (`style {`, any unknown word block) skips the whole balanced block, so the
// block's `}` no longer closes the enclosing element; the edit walker (editMeta.ts) skips it the same way.

const read = (lines: string[]) => {
  const r = parseC4(lines.join('\n') + '\n', 'x.c4');
  return {
    els: r.elements.map(e => [e.id, e.source.line, e.source.endLine]),
    issues: r.issues.map(i => `${i.line} ${i.message}`),
  };
};

const STYLE = [
  'model {',                              // 1
  "  shop = system 'S' {",                // 2
  "    api = container 'A' {",            // 3
  '      style {',                        // 4
  '        color red',                    // 5
  '        shape { inner }',              // 6
  '      }',                              // 7
  "      auth = component 'Auth'",        // 8
  '    }',                                // 9
  "    db = container 'Db'",              // 10
  '  }',                                  // 11
  '}',                                    // 12
];

describe('b1213: a skipped line that opens a block skips the whole block', () => {
  it('style { } in an element body: no element lands in the wrong parent, end lines right, no issue', () => {
    expect(read(STYLE)).toEqual({
      els: [['shop', 2, 11], ['shop.api', 3, 9], ['shop.api.auth', 8, 8], ['shop.db', 10, 10]],
      issues: [],
    });
  });

  it('an unknown word block gives one issue with its lines; the elements after it stay in place', () => {
    const lines = [...STYLE];
    lines[3] = '      layout {';
    expect(read(lines)).toEqual({
      els: [['shop', 2, 11], ['shop.api', 3, 9], ['shop.api.auth', 8, 8], ['shop.db', 10, 10]],
      issues: ["4 unknown block 'layout' (lines 4-7): skipped"],
    });
  });

  it('in a model block, and a word with more words before the {', () => {
    const r = read(['model {', '  deployment prod {', "    x = system 'X'", '  }', "  a = system 'A'", '}']);
    expect(r).toEqual({ els: [['a', 5, 5]], issues: ["2 unknown block 'deployment' (lines 2-4): skipped"] });
  });

  it('a declaration with a stray word and a body: its issue, and the body goes with it', () => {
    const r = read(['model {', "  s = system 'S' {", "    junk web = container 'Web' {", "      x = component 'X'", '    }', "    db = container 'Db'", '  }', '}']);
    expect(r).toEqual({
      els: [['s', 2, 7], ['s.db', 6, 6]],
      issues: ["3 stray word 'junk': expected = or -> after it"],
    });
  });

  it('an element without a title and a body: expected title, the body is skipped with it', () => {
    const r = read(['model {', "  s = system 'S' {", '    web = container {', "      x = component 'X'", '    }', "    db = container 'Db'", '  }', '}']);
    expect(r).toEqual({ els: [['s', 2, 7], ['s.db', 6, 6]], issues: ['3 expected title'] });
  });

  it('an unknown top-level block: one issue, not one per line', () => {
    const r = read(['global {', '  style x {', '    color red', '  }', '}', 'model {', "  a = system 'A'", '}']);
    expect(r).toEqual({ els: [['a', 7, 7]], issues: ['1 unexpected keyword'] });
  });

  it('an unclosed skipped block reports where it opened', () => {
    const r = read(['model {', "  a = system 'A' {", '    style {', '      color red']);
    expect(r.issues.some(i => i.endsWith('unclosed { (opened at line 3)'))).toBe(true);
  });

  it('a lone `model {` inside a block (a missing }) keeps reading its elements, now with an issue', () => {
    const lines = ['model {', "  a = system 'A' {", "    w = container 'W'", '}', '', 'model {', '  extend a {', "    x = container 'X'", '  }', '}'];
    // the } of a is missing: line 4 closes a, the second model { sits inside the first model block
    expect(read(lines)).toEqual({
      els: [['a', 2, 4], ['a.w', 3, 3], ['a.x', 8, 8]],
      issues: ['6 model block inside another block (a } is missing above it): its elements are read into the enclosing block'],
    });
    expect(locateElement(lines.join('\n') + '\n', 'a.x')).not.toBeNull();
  });

  it('a block opened and closed on its own line is skipped as one line, as before', () => {
    const r = read(['model {', "  a = system 'A' {", '    style { color red }', "    b = container 'B'", '  }', '}']);
    expect(r).toEqual({ els: [['a', 2, 5], ['a.b', 4, 4]], issues: [] });
  });
});

describe('b1213: the edit walker skips the block as the parser does', () => {
  const text = STYLE.join('\n') + '\n';

  it('locateElement finds the element after the block and its real body', () => {
    const db = locateElement(text, 'shop.db');
    expect(db).not.toBeNull();
    expect(locateElement(text, 'shop.api.auth')).not.toBeNull();
    const api = locateElement(text, 'shop.api')!;
    expect(api.closeLine).toBe(9);
  });

  it('an edit after the block lands in the right element and the parser agrees', () => {
    const r = setElementMetadata(text, 'shop.db', 'status', 'done');
    expect(r.changed).toBe(true);
    const db = parseC4(r.text, 'x.c4').elements.find(e => e.id === 'shop.db')!;
    expect(db.metadata).toEqual({ status: 'done' });
    // only line 10 changed: the rest of the text is byte-equal
    const before = text.split('\n');
    const after = r.text.split('\n');
    expect(after.slice(0, 9)).toEqual(before.slice(0, 9));
    expect(after.slice(-3)).toEqual(before.slice(-3));
  });

  it('a child added to shop.api goes before its own }, not into the style block', () => {
    const r = addElementText(text, 'shop.api', { id: 'pay', kind: 'component', title: 'Pay' });
    expect(r.changed).toBe(true);
    const ids = parseC4(r.text, 'x.c4').elements.map(e => e.id);
    expect(ids).toContain('shop.api.pay');
    expect(r.text.startsWith(STYLE.slice(0, 8).join('\n') + '\n')).toBe(true);
  });

  it('plan remove of shop.api takes the style block with it, every other byte stays', () => {
    const texts = new Map([['x.c4', text]]);
    const r = parseC4(text, 'x.c4');
    const plan: Plan = { files: ['x.c4'], elements: r.elements, relations: r.relations, issues: r.issues };
    const res = planRemoval(texts, plan, 'shop.api');
    if (!res.ok || res.blocked) throw new Error('refused');
    expect(res.files[0].newText).toBe([...STYLE.slice(0, 2), ...STYLE.slice(9)].join('\n') + '\n');
  });
});
