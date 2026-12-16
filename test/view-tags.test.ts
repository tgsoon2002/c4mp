import { buildViewModel } from '../src/view/model';
import { findNode, fn, outline, planFrom, snapshotFor } from './helpers/viewModelBuild';

// P16-B10: the `tags` metadata key (raw comma separated string) reaches Component.meta (snapshot/build.ts)
// and ViewNode.meta (view/model.ts pickMeta). Two copies of the key list exist; this test pins both.

function c4Text(tags: string | null): string {
  return [
    'model {',
    "  app = system 'Claim App' {",
    "    web = container 'Web' {",
    "      auth = component 'Auth' {",
    ...(tags === null ? [] : ['        metadata {', `          tags '${tags}'`, "          status 'planned'", '        }']),
    '        link ../src/util.ts#formatDate',
    '      }',
    '    }',
    '  }',
    '}',
  ].join('\n');
}

function build(tags: string | null) {
  const plan = planFrom(c4Text(tags));
  const snap = snapshotFor(plan, { outlines: [outline('src/util.ts', [fn('formatDate', 1, 5)])] });
  return { snap, model: buildViewModel(snap, 's', plan) };
}

describe('tags metadata key (P16-B10)', () => {
  it('reaches Component.meta and ViewNode.meta as the raw string', () => {
    const { snap, model } = build('a, b');
    const comp = snap.components.find((c) => c.id === 'app.web.auth');
    expect(comp?.meta?.tags).toBe('a, b');
    expect(findNode(model.root, 'app.web.auth')?.meta?.tags).toBe('a, b');
  });

  it('is absent without the key', () => {
    const { snap, model } = build(null);
    const comp = snap.components.find((c) => c.id === 'app.web.auth');
    expect(comp?.meta && 'tags' in comp.meta).toBeFalsy();
    const node = findNode(model.root, 'app.web.auth');
    expect(node?.meta && 'tags' in node.meta).toBeFalsy();
  });
});
