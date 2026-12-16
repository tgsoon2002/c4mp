// Phase 26 (T26-1): which scanned files are tests, and which files never lift a test case (tests.ignoreReach).
// The ONE place for config `tests` patterns. Patterns use the ignore syntax (../ignoreMatch.ts: folder prefix, file
// path or glob with * ** ?; a path matches when it or a parent folder does), so a folder pattern `**/test/` marks
// every file below a folder named `test`.

import type { TestsConfig } from '../types';
import { createIgnoreMatcher } from '../ignoreMatch';

/**
 * The generic part of the default `tests.globs`: the usual test file and test folder names, at any depth. The default
 * is these plus each language's own names (descriptor `testFiles`, registry `languageTestGlobs`, b591 H3), which the
 * callers pass in as `languageGlobs`: this module does not import the language registry (b517).
 */
export const DEFAULT_TEST_GLOBS: readonly string[] = [
  '**/*.test.*', '**/*.spec.*',
  '**/test/', '**/tests/', '**/Tests/', '**/__tests__/',
  '**/*_test.*',
];

/**
 * The patterns that mark test files: config `tests.globs` when set (an empty list = no test files), else the defaults
 * (DEFAULT_TEST_GLOBS plus `languageGlobs`).
 */
export const testGlobs = (tests: TestsConfig | undefined, languageGlobs: readonly string[]): string[] =>
  [...(tests?.globs ?? [...DEFAULT_TEST_GLOBS, ...languageGlobs])];

/** Predicate: is this repo-relative path ('/' separators) a test file? `languageGlobs` as in testGlobs. */
export function testFileMatcher(tests: TestsConfig | undefined, languageGlobs: readonly string[]): (relPath: string) => boolean {
  const m = createIgnoreMatcher(testGlobs(tests, languageGlobs));
  return (relPath) => m.matches(relPath);
}

/** The test files among `files` (same order). `languageGlobs` as in testGlobs. */
export function testFilesOf(files: string[], tests: TestsConfig | undefined, languageGlobs: readonly string[]): string[] {
  const isTest = testFileMatcher(tests, languageGlobs);
  return files.filter(isTest);
}

/** Predicate: does config `tests.ignoreReach` list this file (its calls never lift a test case)? No default. */
export function ignoreReachMatcher(tests: TestsConfig | undefined): (relPath: string) => boolean {
  const m = createIgnoreMatcher(tests?.ignoreReach);
  return (relPath) => m.matches(relPath);
}
