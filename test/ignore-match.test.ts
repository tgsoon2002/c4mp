import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createIgnoreMatcher } from '../src/ignoreMatch';
import { listSourceFiles } from '../src/importer/walk';
import { languageIgnorePatterns } from '../src/languages/registry';
import { builtinTypescriptExtensions } from '../src/languages/builtin';
import { listC4Files } from '../src/plan/files';
import { findPlanFiles } from '../src/plan/files';
import { loadConfig } from '../src/config';
import { CONFIG_FILE } from '../src/constants';

describe('createIgnoreMatcher', () => {
  it.each([
    ['dist', 'dist', true],
    ['dist', 'dist/a/b.ts', true],       // directory prefix
    ['dist', 'distance/a.ts', false],    // not a plain string prefix
    ['./src/gen/', 'src/gen/x.ts', true], // normalized like config
    ['src/a.ts', 'src/a.ts', true],      // exact file path
    ['src/a.ts', 'src/b.ts', false],
    ['**/*.test.ts', 'a.test.ts', true],
    ['**/*.test.ts', 'src/deep/a.test.ts', true],
    ['**/*.test.ts', 'src/a.ts', false],
    ['src/*/gen', 'src/x/gen/f.ts', true],
    ['src/*/gen', 'src/x/y/gen/f.ts', false], // * does not cross '/'
    ['a?.ts', 'ab.ts', true],
    ['a?.ts', 'abc.ts', false],
    ['**/__tests__', 'src/__tests__/a.ts', true],
  ])('pattern %s vs %s -> %s', (pattern, rel, expected) => {
    expect(createIgnoreMatcher([pattern]).matches(rel)).toBe(expected);
  });

  it('reports patterns that matched nothing', () => {
    const m = createIgnoreMatcher(['dist', 'nope', '**/*.zzz']);
    m.matches('dist/a.ts');
    expect(m.unmatched()).toEqual(['nope', '**/*.zzz']);
  });
});

describe('ignore applied by walk, .c4 discovery, config', () => {
  let root: string;
  const write = (rel: string) => {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, '');
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'c4pm-ignore-'));
    ['src/a.ts', 'src/a.test.ts', 'src/gen/g.ts', 'lib/b.ts', 'lib/b.test.ts', 'src/x.c4', 'lib/skip/y.c4'].forEach(write);
    delete process.env.C4PM_IGNORE;
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    delete process.env.C4PM_IGNORE;
  });

  it('walk: prefix, file path and glob; reports unmatched', () => {
    let unmatched: string[] = [];
    const files = listSourceFiles(root, {
      extensions: builtinTypescriptExtensions(),
      ignore: ['src/gen', 'lib/b.ts', '**/*.test.ts', 'nothing'],
      onUnmatchedIgnore: (p) => { unmatched = p; },
    });
    expect(files).toEqual(['src/a.ts']);
    expect(unmatched).toEqual(['nothing']);
  });

  it('.c4 discovery honours ignore (listC4Files and findPlanFiles)', () => {
    expect(listC4Files(root, { ignore: ['lib/skip'] })).toEqual(['src/x.c4']);
    expect(listC4Files(root, { ignore: ['**/*.c4'] })).toEqual([]);
    expect(findPlanFiles(root, { ignore: ['lib/skip'] }).files).toEqual(['src/x.c4']);
    expect(findPlanFiles(root, null).files).toEqual(['lib/skip/y.c4', 'src/x.c4']);
  });

  it('keeps glob patterns from env and config.json', () => {
    process.env.C4PM_IGNORE = '**/*.test.ts,src/gen';
    expect(loadConfig(root).ignore).toEqual(['**/*.test.ts', 'src/gen']);
    delete process.env.C4PM_IGNORE;
    fs.writeFileSync(path.join(root, CONFIG_FILE),JSON.stringify({ ignore: ['**/*.test.ts'] }));
    expect(loadConfig(root).ignore).toEqual(['**/*.test.ts']);
  });
});

describe('language default ignores in the walk', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'c4pm-langignore-'));
    for (const rel of ['src/a.cs', 'src/bin/b.cs', 'src/obj/c.cs', 'cmake-build-debug/d.cpp', 'lib/cmake-build-x/e.cpp', 'mine/f.cs', 'src/g.cpp']) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), '');
    }
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
  const walk = (o: object) => listSourceFiles(root, { extensions: ['.cs', '.cpp'], ...o });

  it('skips bin/obj only with csharp and cmake-build-* only with cpp', () => {
    expect(walk({})).toEqual(['cmake-build-debug/d.cpp', 'lib/cmake-build-x/e.cpp', 'mine/f.cs', 'src/a.cs', 'src/bin/b.cs', 'src/g.cpp', 'src/obj/c.cs']);
    expect(walk({ languageIgnores: languageIgnorePatterns(['csharp']) })).toEqual(['cmake-build-debug/d.cpp', 'lib/cmake-build-x/e.cpp', 'mine/f.cs', 'src/a.cs', 'src/g.cpp']);
    expect(walk({ languageIgnores: languageIgnorePatterns(['cpp']) })).toEqual(['mine/f.cs', 'src/a.cs', 'src/bin/b.cs', 'src/g.cpp', 'src/obj/c.cs']);
  });

  it('combines with the user ignore and never warns about unmatched defaults', () => {
    const unmatched: string[][] = [];
    const files = walk({ languageIgnores: languageIgnorePatterns(['csharp', 'cpp']), ignore: ['mine'], onUnmatchedIgnore: (p: string[]) => unmatched.push(p) });
    expect(files).toEqual(['src/a.cs', 'src/g.cpp']);
    expect(unmatched).toEqual([]);
  });
});

describe('b734: globs with many stars never backtrack', () => {
  // the RegExp form globToRegExp builds (the reference the linear matcher must agree with)
  const reference = (glob: string): RegExp => {
    let re = '';
    for (let i = 0; i < glob.length; i++) {
      const c = glob[i];
      if (c === '*' && glob[i + 1] === '*') {
        if (glob[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
      } else if (c === '*') re += '[^/]*';
      else if (c === '?') re += '[^/]';
      else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp('^' + re + '$');
  };
  const refMatches = (glob: string, rel: string): boolean => {
    const re = reference(glob);
    const parts = rel.split('/');
    return parts.some((_, i) => re.test(parts.slice(0, i + 1).join('/')));
  };

  it('agrees with the RegExp form on 3000 random globs (4+ stars) and paths', () => {
    let seed = 734;
    const rnd = (n: number): number => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const pick = <T,>(a: T[]): T => a[rnd(a.length)];
    for (let k = 0; k < 3000; k++) {
      let glob = '';
      let stars = 0;
      while (stars < 4 || rnd(3) !== 0) {
        const t = pick(['a', 'b', '/', '.', '?', '*', '**', '**/', '*']);
        if (t.startsWith('*') && glob.endsWith('*')) continue; // `***` is not a glob anyone writes
        if (t.includes('*')) stars++;
        glob += t;
      }
      glob = glob.replace(/^\/+/, '').replace(/\/+$/, '');
      const rel = Array.from({ length: 1 + rnd(12) }, () => pick(['a', 'b', '/', '.', 'a'])).join('').replace(/\/+/g, '/').replace(/^\/|\/$/g, '') || 'a';
      expect([glob, rel, createIgnoreMatcher([glob]).matches(rel)]).toEqual([glob, rel, refMatches(glob, rel)]);
    }
  });

  it('a 10-star glob against a long almost-matching name answers at once (the RegExp took seconds)', () => {
    const m = createIgnoreMatcher(['*a*a*a*a*a*a*a*a*a*b']);
    const start = Date.now();
    expect(m.matches('src/' + 'a'.repeat(300) + '.ts')).toBe(false);
    expect(m.matches('x/' + 'a'.repeat(300) + 'b')).toBe(false); // '*' does not cross '/'
    expect(m.matches('a'.repeat(300) + 'b/x.ts')).toBe(true);
    expect(Date.now() - start).toBeLessThan(500);
  });
});
