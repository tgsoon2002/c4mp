import { getHandlers, handlerExtensions, handlerFor, wantsFileOnly } from '../src/languages';
import { activeRegistry, loadedLanguageIds } from '../src/languages/registry';
import { builtinTypescriptExtensions } from '../src/languages/builtin';

const LANGUAGES = activeRegistry();
const SOURCE_EXTENSIONS = builtinTypescriptExtensions();

describe('languages', () => {
  describe('getHandlers', () => {
    it('returns TypeScript handler', () => {
      const handlers = getHandlers(['typescript']);
      expect(handlers).toHaveLength(1);
      expect(handlers[0].id).toBe('typescript');
      expect(handlers[0].extensions).toContain('.ts');
      expect(handlers[0].extensions).toContain('.tsx');
      expect(handlers[0].extensions).toContain('.js');
      expect(handlers[0].extensions).toContain('.jsx');
    });

    it('returns Python handler', () => {
      const handlers = getHandlers(['python']);
      expect(handlers).toHaveLength(1);
      expect(handlers[0].id).toBe('python');
      expect(handlers[0].extensions).toEqual(['.py']);
    });

    it('returns multiple handlers', () => {
      const handlers = getHandlers(['typescript', 'python']);
      expect(handlers).toHaveLength(2);
      expect(handlers[0].id).toBe('typescript');
      expect(handlers[1].id).toBe('python');
    });

    it('ignores the files id when building handlers', () => {
      const handlers = getHandlers(['typescript', 'files']);
      expect(handlers).toHaveLength(1);
      expect(handlers[0].id).toBe('typescript');
      expect(getHandlers(['files'])).toEqual([]);
    });

    it('wantsFileOnly is true only when files is listed', () => {
      expect(wantsFileOnly(['typescript', 'files'])).toBe(true);
      expect(wantsFileOnly(['typescript'])).toBe(false);
    });

    it.each([
      ['throws on unknown language', ['unknown'], 'Unknown language: unknown'],
      ['throws on mixed known and unknown', ['typescript', 'fortran'], 'Unknown language: fortran'],
    ])('%s', (_title, ids, message) => {
      expect(() => getHandlers(ids)).toThrow(message);
    });
  });

  describe('handlerExtensions', () => {
    it.each<[string, string[], string[]]>([
      ['one language', ['python'], ['.py']],
      ['id order, each handler in its own order', ['python', 'typescript'], ['.py', ...SOURCE_EXTENSIONS]],
      ['the file-only id adds nothing', ['files', 'rust'], ['.rs']],
      ['a repeated id repeats its extensions', ['rust', 'rust'], ['.rs', '.rs']],
      ['every id: the registry extensions, flattened', loadedLanguageIds(), Object.values(LANGUAGES.extensions).flat()],
    ])('%s', (_label, ids, expected) => {
      expect(handlerExtensions(ids)).toEqual(expected);
    });

    it('throws on an unknown language', () => {
      expect(() => handlerExtensions(['typescript', 'fortran'])).toThrow('Unknown language: fortran');
    });
  });

  describe('handlerFor', () => {
    it.each([
      ['returns TypeScript handler for .ts file', ['typescript', 'python'], 'src/index.ts', 'typescript'],
      ['returns TypeScript handler for .tsx file', ['typescript', 'python'], 'src/App.tsx', 'typescript'],
      ['returns TypeScript handler for .js file', ['typescript', 'python'], 'src/utils.js', 'typescript'],
      ['returns Python handler for .py file', ['typescript', 'python'], 'src/main.py', 'python'],
      // the first handler with the extension wins: typescript (it has .ts), though python comes first
      ['prioritizes first matching handler', ['python', 'typescript'], 'src/file.ts', 'typescript'],
    ])('%s', (_title, ids, file, id) => {
      expect(handlerFor(file, getHandlers(ids))?.id).toBe(id);
    });

    it('returns null for unknown extension', () => {
      const handlers = getHandlers(['typescript']);
      const handler = handlerFor('src/data.json', handlers);
      expect(handler).toBeNull();
    });

    it('returns null when no handlers provided', () => {
      const handler = handlerFor('src/index.ts', []);
      expect(handler).toBeNull();
    });
  });
});
