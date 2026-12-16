import { loadQueryContext } from '../src/query/context';
import type { QueryContext } from '../src/query/context';
import { shortestPath } from '../src/query/shortestPath';
import { formatShortestPath } from '../src/query/format';
import { QueryError } from '../src/query/errors';
import type { ComponentEdge } from '../src/types';
import { fixture } from './helpers/fixtures';

// b1030: `c4mp path <a> <b>` on fixture layers-path (components of app.core). Real arrows for the direct and no-path cases;
// the chain, tie-break and reverse cases give the same context a made-up arrow list so the shapes are exact.
const FIX = fixture('layers-path');
const C = (id: string): string => `app.core.${id}`;
const CLI = C('entry.cli');
const QUERY = C('services.query');
const CHECKS = C('engines.checks');
const FILES = C('readers.files');
const E = (from: string, to: string, weight = 1): ComponentEdge => ({ from, to, weight });

describe('shortestPath', () => {
  let ctx: QueryContext;
  beforeAll(() => { ctx = loadQueryContext(FIX); });
  const withEdges = (edges: ComponentEdge[]): QueryContext => ({ ...ctx, snapshot: { ...ctx.snapshot, componentEdges: edges } });

  it('a direct arrow: one hop, forward', () => {
    const r = shortestPath(ctx, CLI, QUERY);
    expect(r.direction).toBe('forward');
    expect(r.hops.map((h) => [h.from, h.to])).toEqual([[CLI, QUERY]]);
    expect(r.length).toBe(1);
    expect(formatShortestPath(r).split('\n')).toEqual([`${CLI} -> ${QUERY}  (weight ${r.hops[0].weight})`, '1 hop']);
  });

  it('a chain of three hops, by any name of a component', () => {
    const c = withEdges([E(CLI, QUERY, 2), E(QUERY, CHECKS, 3), E(CHECKS, FILES, 4), E(FILES, CLI, 9)]);
    const r = shortestPath(c, 'Cli', 'Files');
    expect(r).toEqual({
      from: CLI, to: FILES, direction: 'forward', length: 3,
      hops: [{ from: CLI, to: QUERY, weight: 2 }, { from: QUERY, to: CHECKS, weight: 3 }, { from: CHECKS, to: FILES, weight: 4 }],
    });
    expect(formatShortestPath(r).split('\n').pop()).toBe('3 hops');
  });

  it('equal-length paths: the heavier arrow first, then the id', () => {
    const heavy = shortestPath(withEdges([E(CLI, QUERY, 1), E(CLI, CHECKS, 5), E(QUERY, FILES), E(CHECKS, FILES)]), CLI, FILES);
    expect(heavy.hops.map((h) => h.to)).toEqual([CHECKS, FILES]);
    const byId = shortestPath(withEdges([E(CLI, QUERY, 2), E(CLI, CHECKS, 2), E(QUERY, FILES), E(CHECKS, FILES)]), CLI, FILES);
    expect(byId.hops.map((h) => h.to)).toEqual([CHECKS, FILES]);   // app.core.engines.checks sorts before app.core.services.query
  });

  it('a shorter path wins over a heavier longer one', () => {
    const r = shortestPath(withEdges([E(CLI, FILES, 1), E(CLI, QUERY, 9), E(QUERY, FILES, 9)]), CLI, FILES);
    expect(r.length).toBe(1);
  });

  it('only b -> a exists: reverse, the text says so', () => {
    const r = shortestPath(withEdges([E(QUERY, CLI, 2)]), CLI, QUERY);
    expect(r).toEqual({ from: CLI, to: QUERY, direction: 'reverse', hops: [{ from: QUERY, to: CLI, weight: 2 }], length: 1 });
    expect(formatShortestPath(r).split('\n')[0]).toContain('the path runs the other way');
  });

  it('no path either way: plain text, not an error', () => {
    const r = shortestPath(ctx, C('entry.tool'), C('loose'));
    expect(r).toEqual({ from: C('entry.tool'), to: C('loose'), direction: 'none', hops: [], length: 0 });
    expect(formatShortestPath(r)).toBe(`no path between ${C('entry.tool')} and ${C('loose')}`);
  });

  it.each([
    [['nope', CLI], 'not-found'],
    [[CLI, 'nope'], 'not-found'],
    [[CLI, 'app.core'], 'invalid'],
  ])('%j: QueryError %s', ([a, b], code) => {
    let err: unknown;
    try { shortestPath(ctx, a, b); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(QueryError);
    expect((err as QueryError).code).toBe(code);
  });
});
