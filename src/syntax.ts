import type * as WebTreeSitter from 'web-tree-sitter';

// Phase 39 LP-1 (b1052): the one place the syntax tree types come from. Every reader, the language kit, the edit
// engine and LanguageHandler (types.ts) type against these names, never against a tree-sitter package, so the runtime
// switch to web-tree-sitter (b800) and the language packs (they type against the kit) change this file only.
// Types only: nothing is loaded at run time. A root file of src/ at L0 (layers.json), not under src/languages/,
// because src/types.ts (L0) imports it: a file in src/languages would make an upward import and a folder cycle.
// b800: the runtime is web-tree-sitter (WebAssembly grammars); its node class is `Node`, here still `SyntaxNode`.

/** A parsed file. */
export type Tree = WebTreeSitter.Tree;
/** One node of a Tree. */
export type SyntaxNode = WebTreeSitter.Node;
/** A walk over a Tree (`tree.walk()`). */
export type TreeCursor = WebTreeSitter.TreeCursor;
/** A 0-based row and column in a file (`node.startPosition`). */
export type Point = WebTreeSitter.Point;
