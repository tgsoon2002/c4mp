import type { CodeElement, FileOutline, PackHost, SyntaxNode, Tree } from './kit';
import { argsOf, constantPath, literalName } from './model';

// b597: test cases of a Ruby test file (role 'test': `**/*_spec.rb`, `**/spec/`, `**/test_*.rb`, `**/*_test.rb`, `**/test/`).
// Run only on those files, after the outline. Three families:
//   RSpec / Minitest::Spec   describe / context / feature (also `RSpec.describe`, shared_examples) nest; it / specify / example /
//                            scenario are the cases. A case is named by its describe chain joined with TEST_NAME_SEP, like the
//                            TypeScript describe chain: `Orders › #total › adds the lines`. `describe Foo, "x"` titles by
//                            their literal and constant arguments joined by a space; a symbol or hash argument (`type: :model`) is
//                            metadata. `it { is_expected.to be_valid }` has no title: the block's own text is the name.
//   Minitest / ActiveSupport::TestCase   `test "does x" do` inside a class is the method `test_does_x` (Rails turns spaces into
//                            underscores): the case is named `FooTest.test_does_x` like a `def test_does_x` (the descriptor's
//                            testCases pattern marks those); the class is the `FooTest` of the nearest class.
//   hooks                    before / after / around (:each, :all, :context, nothing), setup / teardown blocks: TestBlocks.
// A case does not nest (calls inside an `it` are not tests). Not read: `its`, `it_behaves_like` (it runs shared cases that
// are already listed under the shared group), cases made in a loop get the loop's text (`it "#{x}"` -> the source text).

type Role = 'describe' | 'case' | 'beforeAll' | 'beforeEach' | 'afterAll' | 'afterEach' | 'macro';

const DESCRIBE = new Set(['describe', 'context', 'feature', 'example_group', 'xdescribe', 'xcontext', 'fdescribe', 'fcontext', 'shared_examples', 'shared_examples_for', 'shared_context']);
const CASES = new Set(['it', 'specify', 'example', 'scenario', 'xit', 'xspecify', 'xexample', 'fit', 'fspecify', 'fexample']);

function roleOf(call: SyntaxNode): Role | null {
  const m = call.childForFieldName('method')?.text;
  const recv = call.childForFieldName('receiver');
  if (!m) return null;
  if (recv && recv.text !== 'RSpec' && recv.text !== '::RSpec') return null;
  if (recv && !DESCRIBE.has(m)) return null;
  if (DESCRIBE.has(m)) return 'describe';
  if (CASES.has(m)) return 'case';
  if (m === 'test') return 'macro';
  const scope = (): string | null => literalName(argsOf(call)[0]) ?? (argsOf(call)[0]?.type === 'simple_symbol' ? argsOf(call)[0].text.slice(1) : null);
  if (m === 'before' || m === 'prepend_before' || m === 'append_before') return scope() === 'all' || scope() === 'context' || scope() === 'suite' ? 'beforeAll' : 'beforeEach';
  if (m === 'after' || m === 'prepend_after' || m === 'append_after') return scope() === 'all' || scope() === 'context' || scope() === 'suite' ? 'afterAll' : 'afterEach';
  if (m === 'around' || m === 'setup') return 'beforeEach';
  if (m === 'teardown') return 'afterEach';
  return null;
}

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();
const linesOf = (n: SyntaxNode): [number, number] => [n.startPosition.row + 1, n.endPosition.row + 1];

/** The title parts of a describe/it call: its string and constant arguments in order; null when there is none. */
function titleOf(call: SyntaxNode): { text: string; constant: boolean } | null {
  const parts: { text: string; constant: boolean }[] = [];
  for (const a of argsOf(call)) {
    if (a.type === 'string') parts.push({ text: literalName(a) ?? oneLine(a.text.slice(1, -1)), constant: false });
    else if (a.type === 'constant' || a.type === 'scope_resolution') parts.push({ text: constantPath(a) ?? a.text, constant: true });
  }
  if (parts.length === 0) return null;
  return { text: parts.map((p) => p.text).join(' '), constant: parts[0].constant };
}

const blockOf = (call: SyntaxNode): SyntaxNode | null => call.childForFieldName('block');
const bodyOf = (block: SyntaxNode): SyntaxNode[] => (block.childForFieldName('body') ?? block).namedChildren.filter((c) => c.type !== 'comment');

/** The test-case reader of the language, over the kit of `host`. */
export function createTests(host: PackHost): (tree: Tree, outline: FileOutline) => FileOutline {
  const SEP = host.TEST_NAME_SEP;
  return (tree, outline) => {
    const taken = new Set(outline.elements.map((e) => e.name));
    const cases: CodeElement[] = [];
    const blocks: NonNullable<FileOutline['testBlocks']> = [];

    const unique = (name: string): string => {
      let u = name;
      for (let n = 2; taken.has(u); n++) u = `${name} (${n})`;
      taken.add(u);
      return u;
    };

    function visit(node: SyntaxNode, chain: string, cls: string | null): void {
      for (const n of node.namedChildren) {
        if (n.type === 'class' || n.type === 'module') {
          const name = constantPath(n.childForFieldName('name'));
          visit(n, chain, name ? name.slice(name.lastIndexOf(':') + 1) : cls);
          continue;
        }
        if (n.type === 'method' || n.type === 'singleton_method' || n.type === 'lambda') continue;
        if (n.type !== 'call') { visit(n, chain, cls); continue; }
        const role = roleOf(n);
        const block = blockOf(n);
        if (!role) { visit(n, chain, cls); continue; }
        const [startLine, endLine] = linesOf(block ?? n);
        if (role === 'describe') {
          if (!block) continue;
          const title = titleOf(n);
          const joiner = chain === '' ? '' : SEP;
          const name = `${chain}${joiner}${title?.text ?? ''}`.replace(new RegExp(`${SEP.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), '');
          blocks.push({ kind: 'describe', name, startLine, endLine });
          visit(block, name, cls);
        } else if (role === 'case') {
          const title = titleOf(n);
          const text = title?.text ?? (block ? oneLine(bodyOf(block).map((b) => b.text).join('; ')).slice(0, 80) : oneLine(n.text).slice(0, 80)) ?? 'example';
          cases.push({ name: unique(chain ? `${chain}${SEP}${text}` : text), kind: 'test', startLine, endLine, lineCount: endLine - startLine + 1 });
        } else if (role === 'macro') {
          const arg = argsOf(n)[0];
          const lit = arg?.type === 'string' ? literalName(arg) : null;
          if (!block || lit === null || !cls || n.childForFieldName('receiver')) continue;
          const method = `test_${lit.replace(/\s+/g, '_')}`;
          cases.push({ name: unique(`${cls}.${method}`), kind: 'test', startLine, endLine, lineCount: endLine - startLine + 1 });
        } else if (block) {
          blocks.push({ kind: role, name: chain, startLine, endLine });
        }
      }
    }
    visit(tree.rootNode, '', null);

    host.log('ruby-tests', 'result', { file: outline.file, cases: cases.length, blocks: blocks.length });
    if (cases.length === 0 && blocks.length === 0) return outline;
    const elements = [...outline.elements, ...cases];
    host.sortElements(elements);
    blocks.sort((a, b) => a.startLine - b.startLine);
    return { ...outline, elements, ...(blocks.length > 0 && { testBlocks: blocks }) };
  };
}
