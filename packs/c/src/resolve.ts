import { createIncludeResolver } from './cfamily/includes';
import type { PackHost, ResolveResult } from './kit';

/** The headers of the ISO C library (C89 to C23): `#include "stdio.h"` that no repo file answers means `<stdio.h>`. */
const C_STANDARD_HEADERS: ReadonlySet<string> = new Set(('assert.h complex.h ctype.h errno.h fenv.h float.h inttypes.h iso646.h'
  + ' limits.h locale.h math.h setjmp.h signal.h stdalign.h stdarg.h stdatomic.h stdbit.h stdbool.h stdckdint.h stddef.h'
  + ' stdint.h stdio.h stdlib.h stdnoreturn.h string.h tgmath.h threads.h time.h uchar.h wchar.h wctype.h').split(' '));

/**
 * The include resolver of a C file: the shared C-family resolver (cfamily/includes.ts) with the id and log tag `c`.
 * `uniqueSuffix` (question Q3, A): a quoted include no include dir finds resolves to the one repo file that ends with
 * `/<header>`; two or more stay unresolved. b1374: a quoted C standard header the repo does not have (`"stdio.h"`) is
 * external, as `<stdio.h>` is; a repo file of that name still wins.
 */
export function createCResolver(
  host: PackHost,
  repoRoot: string,
  sourceFiles: string[]
): (fromFile: string, spec: string) => ResolveResult {
  const resolve = createIncludeResolver(host, { lang: 'c', uniqueSuffix: true }, repoRoot, sourceFiles);
  return (fromFile, spec) => {
    const result = resolve(fromFile, spec);
    return result.status === 'unresolved' && C_STANDARD_HEADERS.has(spec) ? host.resolveKit.external(spec) : result;
  };
}
