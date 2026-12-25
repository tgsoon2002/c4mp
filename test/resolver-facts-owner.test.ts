import * as fs from 'fs';
import * as path from 'path';
import { tmpDir } from './helpers/tmp';
import type { FileCalls } from '../src/types';

// C1 (b1366): the scan hands a resolver only the facts its own language made. Two languages with their own
// resolverFacts; each resolver asks for both files and sees its own file's facts only.
describe('resolver facts belong to the language that made them', () => {
  it('each resolver sees the facts of its own files, undefined for the other language\'s files', () => {
    jest.resetModules();
    const { registerBuiltinLanguages } = require('../src/languages/builtin') as typeof import('../src/languages/builtin');
    const { registerLanguages } = require('../src/languages/registry') as typeof import('../src/languages/registry');
    const { defineLanguage } = require('../src/languages/define') as typeof import('../src/languages/define');
    const { builtinGrammar } = require('../src/languages/webTreeSitter') as typeof import('../src/languages/webTreeSitter');
    const { runSnapshot } = require('../src/pipeline') as typeof import('../src/pipeline');
    registerBuiltinLanguages();

    const seen: Record<string, Record<string, unknown>> = { fa: {}, fb: {} };
    const make = (id: string, ext: string) => defineLanguage({
      id,
      extensions: [ext],
      grammar: builtinGrammar('typescript'),
      outline: (tree, file, code) => ({ file, lineCount: code.split('\n').length, parseError: tree.rootNode.hasError, elements: [] }),
      outlineTypes: false,
      calls: (_tree, outline): FileCalls => ({ file: outline.file, bindings: [], instances: [], calls: [] }),
      resolverFacts: () => ({ by: id }),
      resolver: (_root, _files, factsOf) => {
        seen[id] = { 'a.fa': factsOf?.('a.fa'), 'b.fb': factsOf?.('b.fb') };
        return () => ({ status: 'unresolved' });
      },
      smoke: [],
    });
    registerLanguages([make('fa', '.fa'), make('fb', '.fb')]);

    const repo = tmpDir('c4mp-facts-owner-');
    fs.writeFileSync(path.join(repo, 'a.fa'), 'const a = 1;\n');
    fs.writeFileSync(path.join(repo, 'b.fb'), 'const b = 1;\n');
    runSnapshot({ repo, write: false, quiet: true, collectCalls: true, config: { languages: ['fa', 'fb'] } });

    expect(seen.fa).toEqual({ 'a.fa': { by: 'fa' }, 'b.fb': undefined });
    expect(seen.fb).toEqual({ 'a.fa': undefined, 'b.fb': { by: 'fb' } });
  });
});
