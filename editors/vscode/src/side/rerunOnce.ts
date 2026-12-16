// Single flight with one trailing rerun: a call that arrives while the task runs is not dropped, it makes the task
// run once more after the current run (any number of such calls collapse into one rerun). Every caller waits for the
// last run: a caller that went on at once read half-loaded data (b1279: "Who are you?" with no names). Pure; no VS Code.
export function rerunOnce(task: () => Promise<void>): () => Promise<void> {
  let running = false;
  let again = false;
  let flight: Promise<void> = Promise.resolve();
  const runAll = async (): Promise<void> => {
    try {
      do {
        again = false;
        await task();
      } while (again);
    } finally {
      running = false;
    }
  };
  return () => {
    if (running) again = true;
    else {
      running = true;
      flight = runAll();
    }
    return flight;
  };
}
