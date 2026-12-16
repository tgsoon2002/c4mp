// Shares one in-flight promise per key: a second caller with the same key gets the running promise, a caller with a
// different key (for example the same file after a save changed its mtime) starts its own. Pure; no VS Code.
export function keyedFlight<T>(): (key: string, start: () => Promise<T>) => Promise<T> {
  const running = new Map<string, Promise<T>>();
  return (key, start) => {
    const have = running.get(key);
    if (have) return have;
    const p = start();
    running.set(key, p);
    const done = (): void => {
      if (running.get(key) === p) running.delete(key);
    };
    p.then(done, done);
    return p;
  };
}
