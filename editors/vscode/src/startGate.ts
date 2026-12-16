// What a command waits for right after the window opens: the first refresh (settings, c4mp program, project folder). Pure: no `vscode` import.

/** Resolves when `first` ends, also when it fails (logged), and at the latest after `maxMs`: a command never waits for ever. */
export function startGate(first: Promise<unknown>, maxMs: number, log: (line: string) => void): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      log(`the first refresh did not end in ${maxMs / 1000} s; commands go on`);
      resolve();
    }, maxMs);
    const open = (): void => {
      clearTimeout(timer);
      resolve();
    };
    first.then(open, (e) => {
      log(`the first refresh failed: ${e instanceof Error ? e.message : String(e)}`);
      open();
    });
  });
}
