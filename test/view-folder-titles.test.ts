import { buildViewModel } from '../src/view/model';
import { Component, Container } from '../src/types';
import { findNode, fn, outline, planFrom, snapshotFor } from './helpers/viewModelBuild';

// b921 (b14/b20/b96 follow-up): a hand-written plan with only file/folder links (folder mode, no #function link)
// keeps its container titles on the map: scanned folder names 'Api' / 'Web' show as the plan's 'API' / 'Web app'.
const PLAN = [
  'model {',
  "  shop = system 'Shop' {",
  "    api = container 'API' {",
  "      technology 'Node.js'",
  "      services = subregion 'Services' {",
  "        cart = component 'Cart' {",
  '          link ../api/src/services/cart.ts',
  '        }',
  '      }',
  '    }',
  "    web = container 'Web app' {",
  "      pages = component 'Pages' {",
  '        link ../web/src/pages/',
  '      }',
  '    }',
  '  }',
  '}',
].join('\n');

const containers: Container[] = [
  { id: 'api', name: 'Api', path: 'api', tech: 'Node.js', manifest: 'package.json' },
  { id: 'web', name: 'Web', path: 'web', tech: 'React', manifest: 'package.json' },
];
const components: Component[] = [
  { id: 'api/services', name: 'Services', containerId: 'api', path: 'api/src/services', files: ['api/src/services/cart.ts'] },
  { id: 'web/pages', name: 'Pages', containerId: 'web', path: 'web/src/pages', files: ['web/src/pages/P.tsx'] },
];

describe('folder mode keeps the plan titles of containers (b921)', () => {
  const plan = planFrom(PLAN);
  const m = buildViewModel(
    snapshotFor(plan, {
      meta: { repoName: 'Shop' },
      containers,
      components,
      outlines: [outline('api/src/services/cart.ts', [fn('addItem', 1, 5)]), outline('web/src/pages/P.tsx', [fn('Page', 1, 5)])],
    }),
    'test',
    plan,
    new Map(),
  );

  it('a scanned container named by folder takes the plan title (id unchanged)', () => {
    expect(findNode(m.root, 'api')?.name).toBe('API');
    expect(findNode(m.root, 'web')?.name).toBe('Web app');
  });

  it('the plan subregion stays a subregion frame of the API container', () => {
    expect(findNode(m.root, 'api')?.subregions?.map((s) => s.name)).toEqual(['Services']);
  });
});
