import { parseSource } from '../src/languages/typescript/language';
import { createOutlineBuilder, elementsNamed, valuesNamed } from '../src/languages/treesitter';

// b681 slice 1: the side list FileOutline.values of the language kit. The builder is driven by hand here:
// statement i of the source is added as a value (or as a function element) under the given name.
function build(code: string, adds: Array<[number, string, 'value' | 'function']>) {
  const { tree } = parseSource(code, 'src/v.ts');
  const out = createOutlineBuilder('test', tree, 'src/v.ts', code);
  for (const [i, name, kind] of adds) {
    const node = tree.rootNode.namedChild(i)!;
    if (kind === 'value') out.addValue(name, node);
    else out.add(name, 'function', node);
  }
  return out.finish();
}

describe('createOutlineBuilder values', () => {
  it('addValue lists a value in outline.values and not in elements', () => {
    const outline = build('const a = 1;\n', [[0, 'a', 'value']]);
    expect(outline.elements).toEqual([]);
    expect(outline.values).toEqual([{ name: 'a', kind: 'value', startLine: 1, endLine: 1, lineCount: 1 }]);
  });

  it('a value named like an element gets #2; two values of one name get #2, #3; values are sorted by line', () => {
    const code = 'function a() {}\nconst b = 1;\nconst b = [\n  1,\n];\nconst a = 2;\nconst b = 3;\n';
    const outline = build(code, [[0, 'a', 'function'], [3, 'a', 'value'], [2, 'b', 'value'], [1, 'b', 'value'], [4, 'b', 'value']]);
    expect(outline.elements.map((e) => e.name)).toEqual(['a']);
    expect(outline.values!.map((v) => [v.name, v.startLine, v.endLine])).toEqual([['b', 2, 2], ['b#2', 3, 5], ['a#2', 6, 6], ['b#3', 7, 7]]);
  });

  it('has no values key when none were added', () => {
    expect('values' in build('function a() {}\n', [[0, 'a', 'function']])).toBe(false);
  });
});

describe('valuesNamed', () => {
  it('finds values by name; elementsNamed never returns a value', () => {
    const outline = build('function f() {}\nconst v = 1;\n', [[0, 'f', 'function'], [1, 'v', 'value']]);
    expect(valuesNamed(outline, 'v').map((e) => e.kind)).toEqual(['value']);
    expect(valuesNamed(outline, 'f')).toEqual([]);
    expect(elementsNamed(outline, 'v')).toEqual([]);
    expect(valuesNamed({}, 'v')).toEqual([]);
  });
});
