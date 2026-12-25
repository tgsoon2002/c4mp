import { INCLUDE_RULES } from './cfamily/includeRule';
import type { PackHost, RawImport, Tree } from './kit';

/**
 * #include directives of one C file. The spec is the path as written: `a/b.h` for `#include "a/b.h"` and `<stdio.h>`
 * (angle brackets kept) for `#include <stdio.h>`, so the resolver can tell the two forms apart. Includes inside #if /
 * #ifdef blocks are read too (no preprocessing). A macro include (`#include MACRO`) has no literal path and is skipped.
 */
export function createImports(host: PackHost): (tree: Tree) => RawImport[] {
  return (tree) => host.collectImports(tree, INCLUDE_RULES, 'c-imports');
}
