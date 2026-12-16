import { judge } from '../src/callGraph/callResolve';
import type { CodeElement, FileCalls } from '../src/types';

// b598 (LG-2b): a namespace or package import can reach any of its files (Go package, C# namespace): ImportBinding.targets
// lists every internal file of the spec, the judge tries them in order and the first file with the name wins. A binding with
// one target (every TypeScript import) judges as before.

const el = (name: string, kind: CodeElement['kind'] = 'function'): CodeElement => ({ name, kind, startLine: 1, endLine: 2, lineCount: 2 });
const elements = new Map<string, CodeElement>([
  ['util/a.go#Join', el('Join')], ['util/b.go#Map', el('Map')], ['util/b.go#Box.Open', el('Box.Open', 'method')],
]);
const calls = (callee: string, binding: Partial<FileCalls['bindings'][number]> = {}): FileCalls => ({
  file: 'main.go',
  bindings: [{ local: 'util', imported: '*', spec: 'x/util', target: 'util/a.go', targets: ['util/a.go', 'util/b.go'], ...binding }],
  instances: [],
  calls: [{ caller: 'main', line: 3, callee }],
});

describe('judge: multi-target import bindings (b598)', () => {
  it('a call through a package reaches the file of its targets that has the name', () => {
    expect(judge(calls('util.Join'), elements)[0].verdict).toEqual({ kind: 'edge', file: 'util/a.go', name: 'Join' });
    expect(judge(calls('util.Map'), elements)[0].verdict).toEqual({ kind: 'edge', file: 'util/b.go', name: 'Map' });
  });

  it('a name no target has stays unresolved; so does a binding without targets that has the name only in another file', () => {
    expect(judge(calls('util.Missing'), elements)[0].verdict).toEqual({ kind: 'unresolved' });
    expect(judge(calls('util.Map', { targets: undefined }), elements)[0].verdict).toEqual({ kind: 'unresolved' });
  });

  it('the first target wins when two files have the name', () => {
    const both = new Map(elements).set('util/b.go#Join', el('Join'));
    expect(judge(calls('util.Join'), both)[0].verdict).toEqual({ kind: 'edge', file: 'util/a.go', name: 'Join' });
  });

  it('a named import (not `*`) tries each target for `imported.member` too', () => {
    const fc = calls('Box.Open', { local: 'Box', imported: 'Box' });
    expect(judge(fc, elements)[0].verdict).toEqual({ kind: 'edge', file: 'util/b.go', name: 'Box.Open' });
  });
});
