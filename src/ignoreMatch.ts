// B18: the ONE matcher for ignore patterns, used by the source walk, .c4 discovery, container
// discovery and the watcher. A pattern (repo-relative, '/' separators) is one of:
//   - a directory prefix or exact file path: `dist`, `src/gen`, `src/a.ts` (the old behaviour)
//   - a glob with `*` (any chars except '/'), `**` (any chars incl. '/'; `**/` = zero or more
//     folders) and `?` (one char except '/'): `**/*.test.ts`, `src/*/gen`
// A path is ignored when it, or any parent folder of it, matches. Patterns are anchored at the repo root.

export interface IgnoreMatcher {
  /** True when `relPath` (repo-relative, '/' separators), or a parent folder of it, matches a pattern. */
  matches(relPath: string): boolean;
  /** Patterns that never matched anything asked so far (call after the walk). */
  unmatched(): string[];
}

const GLOB_CHARS = /[*?]/;

/** Strip a leading `./` and a trailing `/` (same rule as config.ts normalizeIgnore). */
function normalizePattern(entry: string): string {
  let n = entry.trim();
  if (n.startsWith('./')) n = n.slice(2);
  if (n.endsWith('/')) n = n.slice(0, -1);
  return n;
}

/** Most `*` / `**` groups a glob may have and still be matched by a RegExp (see globToRegExp). */
const GLOB_REGEX_MAX_STARS = 3;

/**
 * b734: the same glob language as globToRegExp, matched by stepping a set of states over the path once:
 * O(path length x glob length), never backtracking. Tokens: a literal char, `?` (one char but '/'), `*` (a run without
 * '/'), `**` (any run), `**` + '/' (zero or more folders). State 2k = before token k, 2k+1 = inside a folders token k.
 */
function linearGlob(glob: string): { test(s: string): boolean } {
  type Tok = { t: 'lit'; c: string } | { t: 'one' } | { t: 'star' } | { t: 'any' } | { t: 'dirs' };
  const toks: Tok[] = [];
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') { toks.push({ t: 'dirs' }); i += 2; } else { toks.push({ t: 'any' }); i += 1; }
    } else if (c === '*') toks.push({ t: 'star' });
    else if (c === '?') toks.push({ t: 'one' });
    else toks.push({ t: 'lit', c });
  }
  const m = toks.length;
  /** Adds state s and everything reachable from it without reading a char. */
  const close = (set: Uint8Array, s: number): void => {
    if (set[s]) return;
    set[s] = 1;
    if (s % 2 === 1) return; // inside a folders token: leaves it only on '/'
    const k = s / 2;
    const tok = toks[k];
    if (!tok) return;
    if (tok.t === 'star' || tok.t === 'any') close(set, 2 * (k + 1));
    else if (tok.t === 'dirs') {
      close(set, 2 * (k + 1));
      close(set, 2 * k + 1);
    }
  };
  return {
    test(s: string): boolean {
      let cur = new Uint8Array(2 * (m + 1));
      close(cur, 0);
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        const next = new Uint8Array(2 * (m + 1));
        let any = false;
        for (let st = 0; st < cur.length; st++) {
          if (!cur[st]) continue;
          const k = st >> 1;
          if (st % 2 === 1) {
            any = true;
            close(next, st);
            if (ch === '/') close(next, 2 * (k + 1));
            continue;
          }
          const tok = toks[k];
          if (!tok) continue;
          if (tok.t === 'lit' ? tok.c === ch : tok.t === 'one' ? ch !== '/' : tok.t === 'star' ? ch !== '/' : tok.t === 'any') {
            any = true;
            close(next, tok.t === 'star' || tok.t === 'any' ? st : 2 * (k + 1));
          }
        }
        if (!any) return false;
        cur = next;
      }
      return cur[2 * m] === 1;
    },
  };
}

function globToRegExp(glob: string): { test(s: string): boolean } {
  let re = '';
  let stars = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      stars++;
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  // b734: a RegExp with k stars backtracks O(n^k) on a path that almost matches (`*a*a*a*a*a*b` took 4 s on one
  // 100-char name). Up to GLOB_REGEX_MAX_STARS (every usual glob, `**/*.test.*` has 3) the RegExp stays (fastest);
  // more stars use the linear matcher.
  return stars > GLOB_REGEX_MAX_STARS ? linearGlob(glob) : new RegExp('^' + re + '$');
}

export function createIgnoreMatcher(patterns: string[] | undefined): IgnoreMatcher {
  const compiled = (patterns ?? [])
    .map(normalizePattern)
    .filter((p) => p !== '')
    .map((p) => ({
      pattern: p,
      test: GLOB_CHARS.test(p) ? globToRegExp(p) : null,
      hit: false,
    }));

  return {
    matches(relPath: string): boolean {
      if (compiled.length === 0) return false;
      // the path itself, then each parent folder: 'a/b/c.ts' -> 'a', 'a/b', 'a/b/c.ts'
      const parts = relPath.split('/');
      let found = false;
      for (const c of compiled) {
        let prefix = '';
        for (const part of parts) {
          prefix = prefix === '' ? part : prefix + '/' + part;
          if (c.test ? c.test.test(prefix) : prefix === c.pattern) {
            c.hit = true;
            found = true;
            break;
          }
        }
      }
      return found;
    },
    unmatched(): string[] {
      return compiled.filter((c) => !c.hit).map((c) => c.pattern);
    },
  };
}
