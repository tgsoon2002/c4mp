// Phase 17 E10 S2: the side view message router (pure). No `vscode` import.
import { CtxMemory, resolveMoveId, routeMessage } from '../editors/vscode/src/side/router';

const r = (m: unknown, mem = new CtxMemory(), now = 0) => routeMessage(m, mem, now);

describe('routeMessage', () => {
  test('drops a setPort of 80, accepts 4815', () => {
    expect(r({ c4mp: 'setPort', port: 80 })).toBeNull();
    expect(r({ c4mp: 'setPort', port: '4815' })).toBeNull();
    expect(r({ c4mp: 'setPort', port: 4815 })).toEqual({ t: 'setPort', port: 4815 });
  });
  test('drops a ctx of x1 and keeps b12 for 10 s only', () => {
    const mem = new CtxMemory();
    expect(routeMessage({ c4mp: 'ctx', id: 'x1' }, mem, 0)).toBeNull();
    expect(mem.get(0)).toBeNull();
    expect(routeMessage({ c4mp: 'ctx', id: 'b12' }, mem, 1000)).toBeNull();
    expect(mem.get(10_999)).toBe('b12');
    expect(mem.get(11_001)).toBeNull();
  });
  test('command accepts only ids from COMMANDS', () => {
    expect(r({ c4mp: 'command', id: 'c4mp.openMap' })).toEqual({ t: 'command', id: 'c4mp.openMap' });
    expect(r({ c4mp: 'command', id: 'workbench.action.quit' })).toBeNull();
  });
  test('item needs a b-id; unknown kinds and junk are dropped; there is no move message', () => {
    expect(r({ c4mp: 'item', id: 'b5' })).toEqual({ t: 'item', id: 'b5' });
    expect(r({ c4mp: 'item', id: '../x' })).toBeNull();
    expect(r({ c4mp: 'move', id: 'b5', status: 'done' })).toBeNull();
    expect(r(null)).toBeNull();
    expect(r('x')).toBeNull();
    expect(r({ c4mp: 'level', value: 'loud' })).toBeNull();
    expect(r({ c4mp: 'theme', value: 'dark' })).toEqual({ t: 'theme', value: 'dark' });
    expect(r({ c4mp: 'chip', who: 'all' })).toEqual({ t: 'chip', who: 'all' });
    expect(r({ c4mp: 'chip', status: 'done' })).toBeNull();
  });
});

describe('resolveMoveId', () => {
  test('argument id first, else the ctx id, else null', () => {
    const mem = new CtxMemory();
    expect(resolveMoveId({ id: 'b3' }, mem, 0)).toBe('b3');
    expect(resolveMoveId(undefined, mem, 0)).toBeNull();
    mem.set('b9', 100);
    expect(resolveMoveId(undefined, mem, 5000)).toBe('b9');
    expect(resolveMoveId({ id: 'zz' }, mem, 5000)).toBe('b9');
    expect(resolveMoveId(undefined, mem, 20_000)).toBeNull();
  });
});
