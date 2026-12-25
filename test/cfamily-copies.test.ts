import * as fs from 'fs';
import * as path from 'path';

// b1366 (C2/C3): the C-family code shared by the C and C++ packs lives in a `cfamily/` folder in each pack (a pack cannot
// import another pack, and its build takes only its own src/). The two folders must stay byte-equal.

const PACKS = path.resolve(__dirname, '..', 'packs');
const CPP = path.join(PACKS, 'cpp', 'src', 'cfamily');
const C = path.join(PACKS, 'c', 'src', 'cfamily');
const files = (dir: string): string[] => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort();

describe('packs/cpp/src/cfamily and packs/c/src/cfamily', () => {
  it('hold the same files', () => {
    expect(files(C)).toEqual(files(CPP));
    expect(files(CPP).length).toBeGreaterThan(0);
  });

  it.each(files(CPP))('%s is byte-equal in both packs', (file) => {
    const same = fs.readFileSync(path.join(CPP, file)).equals(fs.readFileSync(path.join(C, file)));
    if (!same) throw new Error(`packs/c/src/cfamily/${file} differs from packs/cpp/src/cfamily/${file}: edit both copies`);
    expect(same).toBe(true);
  });
});
