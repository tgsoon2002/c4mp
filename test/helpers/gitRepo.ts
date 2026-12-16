import { execFileSync } from 'child_process';

// TR-0 (b358): real git repos for tests (history, hooks, source, outputs ...).

/** `git -C dir <args>`, trimmed stdout. `env` is added to process.env. */
export function git(dir: string, args: string[], env: Record<string, string> = {}): string {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } }).trim();
}

/** `git init` in `dir` with a test user (user.email test@example.com, user.name Test User). Returns `dir`. */
export function gitInit(dir: string): string {
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'Test User']);
  return dir;
}

/**
 * Stages everything (`add -A`, or only `files`) and commits with `message`; `date` (ISO) sets author and committer
 * date. Returns the new HEAD sha.
 */
export function gitCommit(dir: string, message: string, opts: { date?: string; files?: string[] } = {}): string {
  git(dir, ['add', ...(opts.files ?? ['-A'])]);
  const env: Record<string, string> = opts.date ? { GIT_AUTHOR_DATE: opts.date, GIT_COMMITTER_DATE: opts.date } : {};
  git(dir, ['commit', '-q', '-m', message], env);
  return git(dir, ['rev-parse', 'HEAD']);
}
