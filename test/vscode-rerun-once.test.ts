import { rerunOnce } from '../editors/vscode/src/side/rerunOnce';

describe('rerunOnce', () => {
  it('a call during a run is not dropped: the task runs once more after it; many calls collapse to one rerun', async () => {
    let runs = 0;
    let release: () => void = () => undefined;
    const gate = () => new Promise<void>((r) => (release = r));
    const call = rerunOnce(async () => {
      runs++;
      if (runs === 1) await gate();
    });
    const first = call();
    await Promise.resolve();
    void call();
    void call();
    void call();
    release();
    await first;
    expect(runs).toBe(2);
  });
  it('a call during a run ends only when the last run has ended, so its caller never reads half-loaded data (b1279)', async () => {
    let loaded = 0;
    const releases: Array<() => void> = [];
    const call = rerunOnce(async () => {
      await new Promise<void>((r) => releases.push(r));
      loaded++;
    });
    const tick = () => new Promise<void>((r) => setImmediate(r));
    const first = call();
    let seen = -1;
    const second = call().then(() => void (seen = loaded));
    await tick();
    expect(seen).toBe(-1);
    releases[0]();
    await tick();
    expect(seen).toBe(-1); // the rerun it asked for is still running
    releases[1]();
    await Promise.all([first, second]);
    expect(seen).toBe(2);
  });
  it('sequential calls each run once; a throwing task frees the lock', async () => {
    let runs = 0;
    const call = rerunOnce(async () => {
      runs++;
      if (runs === 1) throw new Error('x');
    });
    await expect(call()).rejects.toThrow('x');
    await call();
    await call();
    expect(runs).toBe(3);
  });
});
