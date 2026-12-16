import * as fs from 'fs';
import * as path from 'path';
import type { Language } from 'web-tree-sitter';
import { embeddedAssetDir, findAssetDir } from '../assets';
import { installTreeSitter, loadedGrammars, treeSitterReady, treeSitterRuntime, type TreeSitterRuntime } from './treesitter';

// b800 (Phase 39 D1): the web-tree-sitter runtime. One async start per process (`ensureLanguagesReady` in builtin.ts: the core
// wasm, no network, no `locateFile` fetch), then everything is synchronous: a grammar's wasm is compiled and loaded
// on its first parse (`Language.loadSync`), so a command that parses one language never loads the other eight.
// The built-in grammars are Project/grammars/<name>.wasm (b799, scripts/build-grammars.sh).
// LP-6 (b1059): the single-file binary embeds the folders `grammars/` (scripts/carried-grammars.sh) and
// `web-tree-sitter/` (web-tree-sitter.wasm and its package.json) beside its entry, like `viewer/` and `guide/` (assets.ts).

let starting: Promise<void> | null = null;

/** The file that lists the grammars a grammars folder holds (scripts/sha256sums.sh format: `<sha256>  <file>`). */
export const GRAMMAR_LIST_FILE = 'SHA256SUMS';

/**
 * The folder of the built-in grammar files: `grammars/` beside the entry script (single-file binary), else
 * Project/grammars, from src/languages (ts-node, jest) or dist/src/languages (npm package, portable zip).
 */
export function grammarsDir(): string {
  const candidates = [path.resolve(__dirname, '..', '..', 'grammars'), path.resolve(__dirname, '..', '..', '..', 'grammars')];
  // The embedded folder first: in the binary __dirname is the build folder's path, which may exist on the build machine.
  return findAssetDir([embeddedAssetDir('grammars'), ...candidates], GRAMMAR_LIST_FILE) ?? candidates[0];
}

/** Grammar list per grammars folder, read once per process. */
const shippedByDir = new Map<string, Set<string>>();

/**
 * LP-6 (b1059): the grammar names (`typescript`, `tsx`, ...) this c4mp ships, from the grammars folder's SHA256SUMS:
 * a build lists only the files it carries (the binary and the zip: scripts/carried-grammars.sh), so the list decides which
 * built-in languages exist (builtin.ts). A missing or unreadable list is an error, never "no grammars".
 */
export function shippedGrammars(): Set<string> {
  const dir = grammarsDir();
  let names = shippedByDir.get(dir);
  if (!names) {
    const file = path.join(dir, GRAMMAR_LIST_FILE);
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      throw new Error(`built-in grammars: cannot read ${file}: ${(err as Error).message}`);
    }
    names = new Set();
    for (const line of text.split('\n')) {
      const m = /^[0-9a-f]{64} {2}(\S+)\.wasm$/.exec(line.trim());
      if (m) names.add(m[1]);
    }
    shippedByDir.set(dir, names);
  }
  return names;
}

/**
 * The core wasm of web-tree-sitter: `web-tree-sitter/web-tree-sitter.wasm` beside the entry script (single-file binary),
 * else the installed package's file.
 */
function coreWasmPath(): string {
  const embedded = findAssetDir([embeddedAssetDir('web-tree-sitter')], 'web-tree-sitter.wasm');
  return embedded ? path.join(embedded, 'web-tree-sitter.wasm') : require.resolve('web-tree-sitter/web-tree-sitter.wasm');
}

/** web-tree-sitter's version, read next to its core wasm (its exports map blocks `require('web-tree-sitter/package.json')`). */
function runtimeVersion(coreWasm: string): string {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(path.dirname(coreWasm), 'package.json'), 'utf8')).version ?? 'unknown');
  } catch {
    return 'unknown';
  }
}

/**
 * Starts web-tree-sitter once per process and puts it into treesitter.ts's shared slot. `core`: the bytes of
 * web-tree-sitter.wasm (default: read from the installed package). Later calls return at once; a failed start throws
 * and may be tried again.
 */
export async function initWasmRuntime(core?: Uint8Array): Promise<void> {
  if (treeSitterReady()) return;
  starting ??= (async () => {
    const wts = require('web-tree-sitter') as TreeSitterRuntime;
    const corePath = coreWasmPath();
    // The heap is made here (Emscripten's `wasmMemory` option, the same size web-tree-sitter makes itself: 32 MB
    // initial, 2 GB maximum) only so wasmHeapBytes can read its size.
    const memory = new WebAssembly.Memory({ initial: 512, maximum: 32768 });
    await wts.Parser.init({ wasmBinary: core ?? fs.readFileSync(corePath), wasmMemory: memory } as Parameters<typeof wts.Parser.init>[0]);
    installTreeSitter({ Parser: wts.Parser, Language: wts.Language }, runtimeVersion(corePath), memory);
  })();
  try {
    await starting;
  } finally {
    starting = null;
  }
}

/**
 * A grammar from its wasm bytes, synchronously (the runtime must be started). The bytes go to web-tree-sitter as they
 * are (its loader compiles them): a WebAssembly.Module made here could come from another realm than the runtime's
 * (jest runs each test file in its own context) and fail its `instanceof WebAssembly.Module`.
 */
export function loadGrammarWasm(bytes: Uint8Array): Language {
  return treeSitterRuntime().Language.loadSync(bytes as unknown as WebAssembly.Module);
}

/**
 * The GrammarHandle (packApi.ts) of a built-in grammar: `name` is its file in grammarsDir() without `.wasm`
 * (typescript, tsx, python, rust, csharp, php, cpp, swift). Loaded once per process, on the first call.
 */
export function builtinGrammar(name: string): () => Language {
  return () => {
    const file = path.join(grammarsDir(), `${name}.wasm`);
    const cache = loadedGrammars();
    return (cache[file] ??= loadGrammarWasm(fs.readFileSync(file)));
  };
}
