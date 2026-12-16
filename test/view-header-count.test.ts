import { withRenderedContainerCount } from '../src/page/html';
import { buildViewModel } from '../src/view/model';
import { ViewModel } from '../src/types';
import { allNodes, fn, outline, planFrom, snapshotFor, viewNode as node } from './helpers/viewModelBuild';

// P14-T5c: the header sentence counts RENDERED container nodes (same rule as the panel chip).

function modelWith(summary: string, containerCount: number): ViewModel {
  const cs = Array.from({ length: containerCount }, (_, i) => node(`c${i}`, 'container', [node(`k${i}`, 'component')]));
  return { summary, root: node('sys', 'system', [...cs, node('sh', 'shared')]) } as unknown as ViewModel;
}

describe('withRenderedContainerCount (P14-T5c)', () => {
  it('(a) replaces the scanned count with the rendered count, other numbers unchanged', () => {
    const m = withRenderedContainerCount(modelWith('x — 2 containers, 8 components, 37 files', 3));
    expect(m.summary).toBe('x — 3 containers, 8 components, 37 files');
  });

  it('(b) singular for exactly 1 container', () => {
    expect(withRenderedContainerCount(modelWith('x — 2 containers, 8 components', 1)).summary).toBe('x — 1 container, 8 components');
  });

  it('(c) summary without the phrase is unchanged', () => {
    const m = modelWith('nothing to see', 3);
    expect(withRenderedContainerCount(m).summary).toBe('nothing to see');
  });

  it('(d) nested container nodes are counted too', () => {
    const m = { summary: 'x — 1 containers, 1 files', root: node('sys', 'system', [node('a', 'container', [node('b', 'container')])]) } as unknown as ViewModel;
    expect(withRenderedContainerCount(m).summary).toBe('x — 2 containers, 1 files');
  });

  it('(e) real model with a plan-only container: header counts it', () => {
    const text = [
      'model {',
      "  sys = system 'Sys' {",
      "    ghost = container 'Ghost' {",
      "      technology 'Go'",
      "      gc = component 'Gc' {",
      '        link ../ghost/g.go#run',
      '      }',
      '    }',
      '  }',
      '}',
    ].join('\n');
    const plan = planFrom(text);
    const snap = snapshotFor(plan, {
      meta: { repoPath: '/test/x', repoName: 'X' }, containers: [{ id: 'web', name: 'Web', path: 'web', tech: 'Node.js', manifest: 'package.json' }],
      components: [{ id: 'web/_root', name: 'Root files', containerId: 'web', path: 'web', files: ['web/a.ts'] }],
      outlines: [outline('web/a.ts', [fn('f', 1, 3)])],
    });
    const model = buildViewModel(snap, 'X — 1 containers, 0 components', plan);
    const rendered = allNodes(model.root).filter((n) => n.kind === 'container').length;
    // Phase 34 F1: the scanned 'web' holds no claimed code, so only the plan container is drawn and counted.
    expect(rendered).toBe(1);
    expect(withRenderedContainerCount(model).summary).toBe('X — 1 container, 0 components');
  });
});
