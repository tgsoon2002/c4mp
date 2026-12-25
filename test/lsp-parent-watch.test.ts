import { watchParentProcess } from '../src/lsp/parentWatch';

// b1351 P4: injected isAlive + fake timers; no real process is signalled except kill(pid, 0) in the default-check case.
describe('watchParentProcess', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('stays quiet while the parent is the parent and alive', () => {
    const onGone = jest.fn();
    const stop = watchParentProcess(process.ppid, { isAlive: () => true, onGone });
    jest.advanceTimersByTime(60_000);
    expect(onGone).not.toHaveBeenCalled();
    stop();
  });

  it('calls onGone once when isAlive turns false, at the next tick (default 5000 ms)', () => {
    let alive = true;
    const onGone = jest.fn();
    watchParentProcess(process.ppid, { isAlive: () => alive, onGone });
    jest.advanceTimersByTime(4999);
    alive = false;
    jest.advanceTimersByTime(1);
    expect(onGone).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(60_000);
    expect(onGone).toHaveBeenCalledTimes(1);
  });

  it('calls onGone when the process was reparented (ppid differs from the parent pid given)', () => {
    const onGone = jest.fn();
    watchParentProcess(process.ppid + 1, { isAlive: () => true, intervalMs: 100, onGone });
    jest.advanceTimersByTime(100);
    expect(onGone).toHaveBeenCalledTimes(1);
  });

  it('stop ends the checks (and may be called twice)', () => {
    const onGone = jest.fn();
    const stop = watchParentProcess(process.ppid, { isAlive: () => false, intervalMs: 100, onGone });
    stop();
    stop();
    jest.advanceTimersByTime(1000);
    expect(onGone).not.toHaveBeenCalled();
  });

  it('the timer is unref()ed: it does not keep the process alive', () => {
    const unref = jest.spyOn(global, 'setInterval');
    const stop = watchParentProcess(process.ppid, { isAlive: () => true, onGone: () => {} });
    const timer = unref.mock.results[0].value as NodeJS.Timeout;
    expect(timer.hasRef()).toBe(false);
    stop();
    unref.mockRestore();
  });

  it('the default check sees this very process as alive (kill pid 0 signals nothing)', () => {
    const onGone = jest.fn();
    // parent = this process's real parent: alive while the tests run
    const stop = watchParentProcess(process.ppid, { intervalMs: 100, onGone });
    jest.advanceTimersByTime(300);
    expect(onGone).not.toHaveBeenCalled();
    stop();
  });
});
