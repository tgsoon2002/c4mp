import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isSystemFolder } from '../util/projectSignature';
import { IGNORE_DIRS } from '../constants';
import { isAnchorExportDir } from '../paths';
import { log } from '../log';
import { createIgnoreMatcher } from '../ignoreMatch';

export interface ListSourceFilesOptions {
  /** File extensions to list ('.ts', ...); every other file is skipped. */
  extensions: string[];
  /** The user's ignore patterns (config `ignore`). */
  ignore?: string[];
  /**
   * Default ignore patterns of the selected languages (rust target, csharp bin/obj, ...; languageIgnorePatterns in
   * languages/registry.ts), added after `ignore`. Never reported as unmatched.
   */
  languageIgnores?: string[];
  /** Called once after the walk with the ignore patterns that matched nothing. */
  onUnmatchedIgnore?: (patterns: string[]) => void;
  /**
   * b746: called once per folder the walk cannot read (`code`: EACCES, ...; the folder's files are not listed) and per
   * symlink it skips (links are never followed). Not called for a link the walk would skip by its name anyway (dot
   * name, ignored folder name, ignore pattern, an extension not listed). `path` is repo-relative ('.' for the root).
   */
  onSkip?: (skip: { path: string; kind: 'unreadable-folder' | 'symlink'; code?: string }) => void;
}

export function listSourceFiles(repoRoot: string, opts: ListSourceFilesOptions): string[] {
  // Check if repoRoot is a directory
  let stat;
  try {
    stat = fs.statSync(repoRoot);
  } catch (err) {
    throw new Error(`Not a directory: ${repoRoot}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`Not a directory: ${repoRoot}`);
  }

  const { extensions } = opts;
  const languageIgnores = opts.languageIgnores ?? [];
  const ignoreMatcher = createIgnoreMatcher([...(opts.ignore ?? []), ...languageIgnores]);

  const files: string[] = [];
  const home = os.homedir();
  const repoInSystemFolder = isSystemFolder(repoRoot, home);

  function walk(dir: string): void {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      const rel = path.relative(repoRoot, dir).split(path.sep).join('/') || '.';
      log('walk', 'skip dir', { path: rel, reason: 'unreadable' });
      opts.onSkip?.({ path: rel, kind: 'unreadable-folder', code: (err as NodeJS.ErrnoException).code ?? String(err) });
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relPath = path.relative(repoRoot, fullPath);
      const repoRelPath = relPath.split(path.sep).join('/');

      // Skip symlinks (never followed); b746: say so, unless the name alone would skip it
      if (entry.isSymbolicLink()) {
        const ext = path.extname(entry.name);
        const skippedByName = entry.name.startsWith('.') || IGNORE_DIRS.includes(entry.name)
          || (ext !== '' && !extensions.includes(ext)) || ignoreMatcher.matches(repoRelPath);
        log('walk', 'skip symlink', { path: repoRelPath });
        if (!skippedByName) opts.onSkip?.({ path: repoRelPath, kind: 'symlink' });
        continue;
      }

      if (entry.isDirectory()) {
        // Skip ignored directories
        if (IGNORE_DIRS.includes(entry.name) || isAnchorExportDir(fullPath)) {
          log('walk', 'skip dir', { path: repoRelPath });
          continue;
        }
        // b1351: ~/Library, ~/Applications, ~/AppData hold no projects (skipped even with --allow-home, unless the repo is inside one)
        if (!repoInSystemFolder && isSystemFolder(fullPath, home)) {
          log('walk', 'skip dir', { path: repoRelPath, reason: 'system folder' });
          continue;
        }
        // Skip dot-directories
        if (entry.name.startsWith('.')) {
          log('walk', 'skip dir', { path: repoRelPath });
          continue;
        }
        // Skip if directory matches an ignore pattern (prefix, path or glob)
        if (ignoreMatcher.matches(repoRelPath)) {
          log('walk', 'skip dir', { path: repoRelPath, reason: 'ignore pattern' });
          continue;
        }
        // Recurse
        walk(fullPath);
      } else if (entry.isFile()) {
        // Check extension
        const ext = path.extname(entry.name);
        if (!extensions.includes(ext)) {
          log('walk', 'skip file', { path: repoRelPath, reason: 'extension' });
          continue;
        }
        // Skip .d.ts files
        if (entry.name.endsWith('.d.ts')) {
          log('walk', 'skip file', { path: repoRelPath, reason: 'd.ts' });
          continue;
        }
        // Skip if the file matches an ignore pattern (exact path or glob)
        if (ignoreMatcher.matches(repoRelPath)) {
          log('walk', 'skip file', { path: repoRelPath, reason: 'ignore pattern' });
          continue;
        }
        // Add file
        log('walk', 'file', { path: repoRelPath });
        files.push(repoRelPath);
      }
    }
  }

  walk(repoRoot);
  const unmatched = ignoreMatcher.unmatched().filter((p) => !languageIgnores.includes(p));
  if (unmatched.length > 0) opts.onUnmatchedIgnore?.(unmatched);
  files.sort();
  log('walk', 'total', { count: files.length });
  return files;
}
