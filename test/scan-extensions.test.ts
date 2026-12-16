import { scanExtensions } from '../src/pipeline';
import { DEFAULT_CONFIG } from '../src/config';
import { FILE_ONLY_EXTENSIONS } from '../src/constants';
import { activeRegistry } from '../src/languages/registry';
import { builtinTypescriptExtensions } from '../src/languages/builtin';

const LANGUAGES = activeRegistry();
const SOURCE_EXTENSIONS = builtinTypescriptExtensions();

const withLanguages = (languages: string[]) => ({ ...DEFAULT_CONFIG, languages });

describe('scanExtensions', () => {
  it("['typescript'] gives only the TypeScript handler extensions", () => {
    expect(scanExtensions(withLanguages(['typescript']))).toEqual([...SOURCE_EXTENSIONS]);
  });

  // b591 H7: every other registered language, derived from the registry.
  it.each(LANGUAGES.ids.filter((id) => id !== 'typescript'))("['typescript','%s'] adds that language's extensions", (id) => {
    expect(scanExtensions(withLanguages(['typescript', id]))).toEqual([
      ...SOURCE_EXTENSIONS,
      ...LANGUAGES.extensions[id],
    ]);
  });

  it("['typescript','files'] adds the file-only extensions", () => {
    expect(scanExtensions(withLanguages(['typescript', 'files']))).toEqual([
      ...SOURCE_EXTENSIONS,
      ...FILE_ONLY_EXTENSIONS,
    ]);
  });
});
