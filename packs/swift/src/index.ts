import type { LanguagePack, LanguageSpec, PackHost } from './kit';
import { createCalls, packageScope } from './calls';
import { createImports } from './imports';
import { createOutline } from './outline';
import { createSwiftResolver } from './resolve';

// @c4mp/lang-swift: the Swift language of c4mp as a pack (Phase 39 LP-8e, b1065). It is the code of the built-in handler
// (Project/src/languages/swift/), rewritten to take the kit from the PackHost: nothing of c4mp is required at run time,
// only the node built-ins `fs` and `path` (the resolver reads Package.swift). The descriptor below must equal the
// built-in one field for field; test/parity.test.ts fails when the two drift.
//
// Outline and imports: `import Module` resolved through the Package.swift targets (one edge per target
// file); other modules (Apple frameworks, package dependencies) external. Calls (b594) with the module of a file as its
// package scope, as the built-in handler.

const pack: LanguagePack = {
  apiVersion: 1,
  create(host: PackHost): LanguageSpec[] {
    return [{
      id: 'swift',
      extensions: ['.swift'],
      grammar: host.grammar('swift'),
      manifests: { 'Package.swift': 'Swift (SwiftPM)' },
      ignoreDirs: ['.build', 'DerivedData', 'Pods'],
      smoke: [{ grammar: 'swift', want: ['class_declaration', 'function_declaration', 'protocol_declaration'],
        snippet: 'import Foundation\n\nprotocol Priced { func price() -> Int }\n\nstruct Box: Priced {\n  init() {}\n  func price() -> Int { 1 }\n}\n\nfunc add(x: Int, y: Int) -> Int { x + y }\n' }],
      // XCTest: a `test*` method (`ShopTests.testOrder`); swift-testing: a function or method marked `@Test`.
      testCases: { names: /^[^.]+\.test[^.]*$/, marks: /@Test\b/ },
      // SwiftPM: a `.testTarget` in Package.swift (the manifest above); the filter matches `Class/testMethod`.
      testRunner: {
        runners: [{ id: 'swift', detect: [{ contains: /\.testTarget\s*\(/ }], command: 'swift test --filter "{nameRegex}"' }],
        name: (n) => n.replace(/\./g, '/'),
      },
      outline: createOutline(host),
      outlineTypes: true,
      imports: createImports(host),
      // LP-3b: rename rules (b594 gave Swift calls, which switches `edit rename` on). A backticked name (`default`) is not renamed.
      identifier: {
        rule: /^[A-Za-z_\x80-\uffff][\w\x80-\uffff]*$/,
        label: 'Swift',
        keywords: 'associatedtype as break case catch class continue default defer deinit do else enum extension fallthrough false fileprivate for func guard if import in init inout internal is let nil open operator private protocol public repeat rethrows return self Self static struct subscript super switch throw throws true try typealias var where while'.split(' '),
        implicit: /^init$/,
      },
      // b594: calls (functions, methods, initializers) and the module of a file (package scope: the other files of the module)
      calls: createCalls(host),
      packageScope,
      resolver: (repoRoot, sourceFiles) => createSwiftResolver(host, repoRoot, sourceFiles),
    }];
  },
};

export = pack;
