/**
 * b1351 P4: `c4mp lsp` must end when the editor that started it is gone. The stdin end handler (server.ts) covers a
 * clean close, but an editor that is killed, or a server busy in a scan, can leave the process running (and reading
 * ~). This watcher is the net: a timer checks that the parent is still the process that started us.
 */

/** True while `pid` exists. `kill(pid, 0)` sends nothing: ESRCH = no such process; EPERM = it exists (another user's). */
function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/**
 * Calls `onGone` once when the parent is gone: this process was reparented (`process.ppid !== parentPid`, e.g. to 1)
 * or `isAlive(parentPid)` is false. Checks every `intervalMs` (default 5000); the timer is unref()ed, so it never keeps
 * the process alive. Returns `stop`, which is safe to call more than once.
 */
export function watchParentProcess(
  parentPid: number,
  opts: { intervalMs?: number; isAlive?: (pid: number) => boolean; onGone: () => void },
): () => void {
  const isAlive = opts.isAlive ?? processExists;
  let timer: NodeJS.Timeout | null = setInterval(() => {
    if (process.ppid === parentPid && isAlive(parentPid)) return;
    stop();
    opts.onGone();
  }, opts.intervalMs ?? 5000);
  timer.unref();
  function stop(): void {
    if (timer) clearInterval(timer);
    timer = null;
  }
  return stop;
}
