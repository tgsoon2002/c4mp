import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { createResolver, fsResolutionHost } from '../src/languages/typescript/resolve';

const fixtureRoot = path.join(__dirname, 'fixtures/sample');

const sourceFiles = [
  'api/src/lib/log.ts',
  'api/src/lib/missing-user.ts',
  'api/src/models/order.ts',
  'api/src/routes/orders.ts',
  'api/src/server.ts',
  'api/src/services/orderService.ts',
  'web/src/App.tsx',
  'web/src/components/Cart.jsx',
];

describe('resolve', () => {
  const resolver = createResolver(fixtureRoot, sourceFiles);

  describe('fixture Answer Key (11 rows)', () => {
    it('should resolve all 11 Answer Key rows correctly', () => {
      const tests = [
        // Row 1: express → external
        { from: 'api/src/server.ts', spec: 'express', status: 'external', pkg: 'express' },
        // Row 2: ./routes/orders → internal
        { from: 'api/src/server.ts', spec: './routes/orders', status: 'internal', target: 'api/src/routes/orders.ts' },
        // Row 3: ./lib/log → internal
        { from: 'api/src/server.ts', spec: './lib/log', status: 'internal', target: 'api/src/lib/log.ts' },
        // Row 4: ../services/orderService → internal
        { from: 'api/src/routes/orders.ts', spec: '../services/orderService', status: 'internal', target: 'api/src/services/orderService.ts' },
        // Row 5: @lib/log → internal (via tsconfig.json paths)
        { from: 'api/src/routes/orders.ts', spec: '@lib/log', status: 'internal', target: 'api/src/lib/log.ts' },
        // Row 6: ../models/order → internal
        { from: 'api/src/services/orderService.ts', spec: '../models/order', status: 'internal', target: 'api/src/models/order.ts' },
        // Row 7: ./does-not-exist → unresolved
        { from: 'api/src/lib/missing-user.ts', spec: './does-not-exist', status: 'unresolved' },
        // Row 8: ./components/Cart → internal
        { from: 'web/src/App.tsx', spec: './components/Cart', status: 'internal', target: 'web/src/components/Cart.jsx' },
        // Row 9: react → external
        { from: 'web/src/components/Cart.jsx', spec: 'react', status: 'external', pkg: 'react' },
        // Row 10: ./cart.css → asset
        { from: 'web/src/components/Cart.jsx', spec: './cart.css', status: 'asset' },
        // Row 11: ../App → internal
        { from: 'web/src/components/Cart.jsx', spec: '../App', status: 'internal', target: 'web/src/App.tsx' },
      ];

      tests.forEach(test => {
        const result = resolver(test.from, test.spec);
        expect(result.status).toBe(test.status);
        if (test.status === 'internal') {
          expect(result.target).toBe(test.target);
        } else if (test.status === 'external') {
          expect(result.pkg).toBe(test.pkg);
        }
      });
    });
  });

  describe('additional edge cases', () => {
    it('should resolve node:fs to external fs', () => {
      const result = resolver('api/src/server.ts', 'node:fs');
      expect(result.status).toBe('external');
      expect(result.pkg).toBe('fs');
    });

    it('should resolve @scope/pkg/sub to external @scope/pkg', () => {
      const result = resolver('api/src/server.ts', '@scope/pkg/sub');
      expect(result.status).toBe('external');
      expect(result.pkg).toBe('@scope/pkg');
    });
  });

  describe('edge cases', () => {
    it('should handle files not under node_modules in sourceFiles as internal', () => {
      const result = resolver('api/src/server.ts', './routes/orders');
      expect(result.status).toBe('internal');
      expect(result.target).toBe('api/src/routes/orders.ts');
    });

    it('should handle unresolved relative paths', () => {
      const result = resolver('api/src/lib/missing-user.ts', './does-not-exist');
      expect(result.status).toBe('unresolved');
      expect(result.target).toBeUndefined();
      expect(result.pkg).toBeUndefined();
    });
  });

  // W2 (b801): the config walk and the module lookup read the disk through the resolution host, not ts.sys.
  // Values recorded on the ts.sys resolver before the change.
  describe('tsconfig and jsconfig through the resolution host', () => {
    let root: string;
    const files = [
      'shared/util.ts', 'app/main.ts',
      'web/x.ts', 'web/x.web.ts', 'web/main.ts',
      'js/a.js', 'js/b.js',
      'bom/a.ts', 'bom/b.ts',
      'libsrc/index.ts', 'linkuser/main.ts',
    ];
    const write = (rel: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    };

    beforeAll(() => {
      root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4pm-resolve-host-')));
      for (const f of files) write(f, 'export const x = 1;\n');
      write('tsconfig.base.json', JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@shared/*': ['shared/*'] } } }));
      write('app/tsconfig.json', JSON.stringify({ extends: '../tsconfig.base.json' }));
      write('node_modules/@acme/tsconfig/package.json', JSON.stringify({ name: '@acme/tsconfig', version: '1.0.0' }));
      write('node_modules/@acme/tsconfig/tsconfig.json', JSON.stringify({ compilerOptions: { moduleSuffixes: ['.web', ''] } }));
      write('web/tsconfig.json', JSON.stringify({ extends: '@acme/tsconfig' }));
      write('js/jsconfig.json', JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '~/*': ['./*'] } } }));
      write('bom/tsconfig.json', '﻿' + JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@bom/*': ['./*'] } } }));
      write('linkuser/tsconfig.json', JSON.stringify({ compilerOptions: {} }));
      fs.symlinkSync(path.join(root, 'libsrc'), path.join(root, 'node_modules', 'linked'), 'dir');
    });
    afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

    it.each([
      ['paths + baseUrl from a relative extends', 'app/main.ts', '@shared/util', { status: 'internal', target: 'shared/util.ts' }],
      ['moduleSuffixes from a package extends', 'web/main.ts', './x', { status: 'internal', target: 'web/x.web.ts' }],
      ['jsconfig paths', 'js/a.js', '~/b', { status: 'internal', target: 'js/b.js' }],
      ['tsconfig with a UTF-8 BOM', 'bom/a.ts', '@bom/b', { status: 'internal', target: 'bom/b.ts' }],
      ['a symlinked package is followed to its real path', 'linkuser/main.ts', 'linked', { status: 'internal', target: 'libsrc/index.ts' }],
      ['an unknown path alias stays external', 'app/main.ts', '@other/util', { status: 'external', pkg: '@other/util' }],
    ])('%s', (_name, from, spec, expected) => {
      expect(createResolver(root, files)(from, spec)).toEqual(expected);
    });

    it('fsResolutionHost answers like ts.sys on files, folders, links, missing paths and byte-order marks', () => {
      const text = '{"a":1}';
      write('enc/utf8.json', text);
      fs.writeFileSync(path.join(root, 'enc/utf8bom.json'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]));
      fs.writeFileSync(path.join(root, 'enc/utf16le.json'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]));
      fs.writeFileSync(path.join(root, 'enc/utf16be.json'), Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, 'utf16le').swap16()]));
      const host = fsResolutionHost();
      const paths = ['shared/util.ts', 'shared', 'missing.ts', 'node_modules/linked', 'node_modules/linked/index.ts',
        'enc/utf8.json', 'enc/utf8bom.json', 'enc/utf16le.json', 'enc/utf16be.json'].map((p) => path.join(root, p));
      for (const p of paths) {
        expect([p, host.fileExists(p), host.directoryExists!(p), host.readFile(p), host.realpath!(p)])
          .toEqual([p, ts.sys.fileExists(p), ts.sys.directoryExists(p), ts.sys.readFile(p), ts.sys.realpath!(p)]);
      }
      expect(host.readFile(path.join(root, 'enc/utf16be.json'))).toBe(text);
      expect(host.useCaseSensitiveFileNames).toBe(ts.sys.useCaseSensitiveFileNames);
      expect(host.readDirectory(root, ['.ts'], undefined, ['**/*'])).toEqual([]);
    });
  });
});
