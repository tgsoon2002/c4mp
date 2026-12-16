import { Command } from 'commander';
import { errorText } from '../../src/util/text';

// TR-0 (b358): one in-process CLI runner. Before, planEditHarness (runPlanCli), boardHarness (runBoardCli) and
// simHarness (runSimCli) each had their own 25-line copy of it.

/** stdout, stderr (console.log / console.error lines joined by \n) and exit code of one in-process `c4mp <args>` call. */
export interface CliRun { stdout: string; stderr: string; code: number }

/** Runs `fn` with console.log / console.error captured; returns their lines (joined by \n) and fn's return value. */
export function captureConsole<T>(fn: () => T): { out: string; err: string; result: T } {
  const out: string[] = [];
  const err: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = (...a: unknown[]) => { out.push(a.join(' ')); };
  console.error = (...a: unknown[]) => { err.push(a.join(' ')); };
  try {
    const result = fn();
    return { out: out.join('\n'), err: err.join('\n'), result };
  } finally {
    console.log = log;
    console.error = error;
  }
}

/**
 * An in-process runner for the commands that `register` adds to a fresh commander program (exitOverride on).
 * `prefix` goes before the args (e.g. ['board'] gives `run(['add', ...])` = `c4mp board add ...`). A thrown error
 * (also commander's exit) is one stderr line with code 1; otherwise the code is process.exitCode (reset after).
 * argv[1] stays 'c4pm' as in the old runners (commander derives the program name from it).
 */
export function captureCli(register: (program: Command) => void, prefix: string[] = []): (args: string[]) => Promise<CliRun> {
  return async (args: string[]): Promise<CliRun> => {
    const program = new Command();
    program.exitOverride();
    register(program);
    const out: string[] = [];
    const err: string[] = [];
    const log = console.log;
    const error = console.error;
    console.log = (...a: unknown[]) => { out.push(a.join(' ')); };
    console.error = (...a: unknown[]) => { err.push(a.join(' ')); };
    process.exitCode = undefined;
    try {
      await program.parseAsync(['node', 'c4pm', ...prefix, ...args]);
    } catch (e) {
      err.push(errorText(e));
      process.exitCode = 1;
    } finally {
      console.log = log;
      console.error = error;
    }
    const code = typeof process.exitCode === 'number' ? process.exitCode : 0;
    process.exitCode = undefined;
    return { stdout: out.join('\n'), stderr: err.join('\n'), code };
  };
}
