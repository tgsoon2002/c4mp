import type { LanguagePack, LanguageSpec, PackHost } from './kit';
import { createCalls } from './calls';
import { createImports } from './imports';
import { createOutline } from './outline';
import { createRustResolver } from './resolve';

// @c4mp/lang-rust: the Rust language of c4mp as a pack (Phase 39 LP-8a, b1061). It is the code of the built-in handler
// (Project/src/languages/rust/), rewritten to take the kit from the PackHost: nothing of c4mp is required at run time,
// only the node built-ins `fs` and `path` (the resolver reads Cargo.toml and the files it follows). The descriptor below
// must equal the built-in one field for field; test/parity.test.ts fails when the two drift.

const pack: LanguagePack = {
  apiVersion: 1,
  create(host: PackHost): LanguageSpec[] {
    const grammar = host.grammar('rust');
    return [{
      id: 'rust',
      extensions: ['.rs'],
      grammar,
      ignoreDirs: ['target'],
      smoke: [{ grammar: 'rust', want: ['function_item', 'struct_item'],
        snippet: 'use std::fmt;\n\nstruct Box { size: u32 }\n\nfn add(x: i32, y: i32) -> i32 { x + y }\n' }],
      // `#[test]`, or a runtime's `#[tokio::test]` / `#[async_std::test(...)]`, above the fn.
      testCases: { marks: /#\[\s*(?:\w+::)*test\s*[\](]/ },
      // `cargo test <filter>` runs the tests whose path contains the filter, in every test target.
      testRunner: {
        runners: [{ id: 'cargo', detect: [{ file: 'Cargo.toml' }], command: 'cargo test "{name}"' }],
        name: (n) => n.replace(/\./g, '::'),
      },
      outline: createOutline(host),
      outlineTypes: true,
      imports: createImports(host),
      calls: createCalls(host),
      // the resolver reads the items a file declares with this language's own parser (the grammar's, as the built-in handler's `parse`)
      resolver: (repoRoot, sourceFiles) => createRustResolver(host, repoRoot, sourceFiles, (code, file) => host.parseWithGrammar('rust', grammar, code, file)),
    }];
  },
};

export = pack;
