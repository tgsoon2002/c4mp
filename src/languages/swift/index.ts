import { defineLanguage } from '../define';
import { builtinGrammar } from '../webTreeSitter';
import { extractSwiftOutline } from './outline';
import { extractSwiftImports } from './imports';
import { createSwiftResolver } from './resolve';
import { extractSwiftCalls, packageScope } from './calls';

// Outline and imports: `import Module` resolved through the Package.swift targets (one edge per target
// file); other modules (Apple frameworks, package dependencies) external.
export const swiftHandler = defineLanguage({
  id: 'swift',
  extensions: ['.swift'],
  grammar: builtinGrammar('swift'),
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
  outline: extractSwiftOutline,
  outlineTypes: true,
  imports: extractSwiftImports,
  // LP-3b: rename rules (b594 gave Swift calls, which switches `edit rename` on). A backticked name (`default`) is not renamed.
  identifier: {
    rule: /^[A-Za-z_\x80-\uffff][\w\x80-\uffff]*$/,
    label: 'Swift',
    keywords: 'associatedtype as break case catch class continue default defer deinit do else enum extension fallthrough false fileprivate for func guard if import in init inout internal is let nil open operator private protocol public repeat rethrows return self Self static struct subscript super switch throw throws true try typealias var where while'.split(' '),
    implicit: /^init$/,
  },
  // b594: calls (functions, methods, initializers) and the module of a file (package scope: the other files of the module)
  calls: extractSwiftCalls,
  packageScope,
  resolver: createSwiftResolver,
});

export default swiftHandler;
