import { parseC4 } from '../src/plan/parser';
import { planRemoval } from '../src/c4/removeElement';
import { planMove, planRenameEl } from '../src/c4/planMove';
import { addElementText } from '../src/c4/editAdd';
import { addLinkText, removeLinkText } from '../src/c4/editLink';
import { addRelationText } from '../src/c4/editRelate';
import { setFieldsText } from '../src/c4/editSet';
import { addTestText, removeTestText, removeElementMetadata, setElementMetadata, editMetadataBatch } from '../src/c4/editMeta';
import { blockCopier } from '../src/c4/blockText';
import type { Plan } from '../src/types';

// b1212: the line-based plan edit tools must treat a lone CR as a line end, as the reader does since b1105. Each edit is
// run on the LF text and on the same text with lone-CR and CRLF line ends: the result must be the LF result with its
// line ends converted, byte for byte (so nothing outside the edit changes, and new lines use the file's line end).

const LF = [
  '// plan',                                   // 1
  'model {',                                   // 2
  "  shop = system 'Shop' {",                  // 3
  "    api = container 'API' {",               // 4
  "      auth = component 'Auth'",             // 5
  "      menu = component 'Menu' {",           // 6
  "        description 'the menu'",            // 7
  '        link ./menu.ts',                    // 8
  '        metadata {',                        // 9
  "          status 'wip'",                    // 10
  "          owner 'k'",                       // 11
  '        }',                                 // 12
  "        test 'opens' {",                    // 13
  '        }',                                 // 14
  '      }',                                   // 15
  '    }',                                     // 16
  "    db = container 'DB'",                   // 17
  '  }',                                       // 18
  "  other = system 'Other'",                  // 19
  "  shop.api.menu -> shop.db 'reads'",        // 20
  '}',                                         // 21
  '',
].join('\n');

const EOLS = [{ name: 'lone CR', eol: '\r' }, { name: 'CRLF', eol: '\r\n' }];
const conv = (text: string, eol: string) => text.replace(/\n/g, eol);

function planOf(texts: Map<string, string>): Plan {
  const elements: Plan['elements'] = [];
  const relations: Plan['relations'] = [];
  const issues: Plan['issues'] = [];
  for (const [f, t] of texts) {
    const r = parseC4(t, f);
    elements.push(...r.elements);
    relations.push(...r.relations);
    issues.push(...r.issues);
  }
  return { files: [...texts.keys()].sort(), elements, relations, issues };
}

const one = (text: string) => new Map([['a.c4', text]]);

const EDITS: [string, (text: string) => string][] = [
  ['planRemoval (block)', t => { const r = planRemoval(one(t), planOf(one(t)), 'shop.api.menu'); if (!r.ok || r.blocked) throw new Error('refused'); return r.files[0].newText; }],
  ['planRemoval (leaf + relations)', t => { const r = planRemoval(one(t), planOf(one(t)), 'shop.db', { relations: true }); if (!r.ok || r.blocked) throw new Error('refused'); return r.files[0].newText; }],
  ['planMove', t => { const r = planMove(one(t), planOf(one(t)), { roots: ['shop.api.menu'], parent: 'shop.db' }); if (!r.ok) throw new Error(r.problems.join('; ')); return r.newTexts.get('a.c4')!; }],
  ['planRenameEl', t => { const r = planRenameEl(one(t), planOf(one(t)), { fqn: 'shop.api.menu', newId: 'carte' }); if (!r.ok) throw new Error(r.problems.join('; ')); return r.newTexts.get('a.c4')!; }],
  ['removeElementMetadata (one entry)', t => removeElementMetadata(t, 'shop.api.menu', 'owner').text],
  ['editMetadataBatch (whole block)', t => editMetadataBatch(t, [{ fqn: 'shop.api.menu', key: 'owner', value: null }, { fqn: 'shop.api.menu', key: 'status', value: null }]).text],
  ['setElementMetadata (new block)', t => setElementMetadata(t, 'shop.api.auth', 'status', 'done').text],
  ['setElementMetadata (new entry)', t => setElementMetadata(t, 'shop.api.menu', 'sprint', 's1').text],
  ['removeLinkText', t => removeLinkText(t, 'shop.api.menu', 0).text],
  ['addLinkText', t => addLinkText(t, 'shop.api.menu', './menu2.ts').text],
  ['addElementText', t => addElementText(t, 'shop.api', { id: 'pay', kind: 'component', title: 'Pay', description: 'pays' }).text],
  ['addRelationText', t => addRelationText(t, 'shop.api.auth', 'shop.db', 'checks').text],
  ['setFieldsText', t => setFieldsText(t, 'shop.api.menu', [{ key: 'technology', value: 'TS' }, { key: 'description', value: 'new' }]).text],
  ['addTestText', t => addTestText(t, 'shop.api.auth', { name: 'logs in', case: null }).text],
  ['removeTestText', t => removeTestText(t, 'shop.api.menu', 'opens').text],
];

describe('b1212: plan edits on lone-CR and CRLF plans', () => {
  for (const [name, edit] of EDITS) {
    it(`${name} changes the LF text`, () => expect(edit(LF)).not.toBe(LF));
    it.each(EOLS)(`${name}: $name result is the LF result with its line ends`, ({ eol }) => {
      expect(edit(conv(LF, eol))).toBe(conv(edit(LF), eol));
    });
  }

  it('a mixed file keeps every other line end byte-equal (lone CR, CRLF and LF lines)', () => {
    const lines = LF.split('\n');
    const ends = lines.map((_, i) => ['\r', '\r\n', '\n'][i % 3]);
    const mixed = lines.map((l, i) => (i < lines.length - 1 ? l + ends[i] : l)).join('');
    const r = planRemoval(one(mixed), planOf(one(mixed)), 'shop.api.menu');
    if (!r.ok || r.blocked) throw new Error('refused');
    // lines 6..15 go (index 5..14) with their own line ends; the rest stay as they were
    const kept = lines.map((l, i) => (i < lines.length - 1 ? l + ends[i] : l)).filter((_, i) => i < 5 || i > 14).join('');
    expect(r.files[0].newText).toBe(kept);
  });

  it('blockCopier copies the right lines of a lone-CR file (as LF lines: plan generate writes LF)', () => {
    const text = conv(LF, '\r');
    const plan = planOf(one(text));
    const el = plan.elements.find(e => e.id === 'shop.api.menu')!;
    const got = blockCopier(() => text).copy(el);
    const want = blockCopier(() => LF).copy(planOf(one(LF)).elements.find(e => e.id === 'shop.api.menu')!);
    expect(want).not.toBeNull();
    expect(got).toBe(want);
  });
});
