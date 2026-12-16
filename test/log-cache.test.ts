import { log, resetLogCache } from '../src/log';

// b1217: log() reads C4MP_DEBUG / C4PM_DEBUG once; resetLogCache() makes the next call read it again.

describe('log debug cache (b1217)', () => {
  const saved = { mp: process.env.C4MP_DEBUG, pm: process.env.C4PM_DEBUG };
  let spy: jest.SpyInstance;

  beforeEach(() => {
    delete process.env.C4MP_DEBUG;
    delete process.env.C4PM_DEBUG;
    resetLogCache();
    spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    spy.mockRestore();
    for (const [k, v] of [['C4MP_DEBUG', saved.mp], ['C4PM_DEBUG', saved.pm]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetLogCache();
  });

  test('off by default; a tag list prints only its tags; * prints all', () => {
    log('a', 'x');
    expect(spy).not.toHaveBeenCalled();
    process.env.C4MP_DEBUG = 'a,b';
    resetLogCache();
    log('a', 'one', { n: 1 });
    log('c', 'two');
    expect(spy.mock.calls).toEqual([['[a] one {"n":1}']]);
    process.env.C4MP_DEBUG = '*';
    resetLogCache();
    log('c', 'three');
    expect(spy).toHaveBeenLastCalledWith('[c] three');
  });

  test('the setting is read once: a change shows only after resetLogCache (legacy C4PM_DEBUG too)', () => {
    log('a', 'x');   // reads: off
    process.env.C4PM_DEBUG = 'a';
    log('a', 'stale');
    expect(spy).not.toHaveBeenCalled();
    resetLogCache();
    log('a', 'fresh');
    expect(spy).toHaveBeenCalledWith('[a] fresh');
  });
});
