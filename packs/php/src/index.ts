import type { LanguagePack, LanguageSpec, PackHost } from './kit';
import { createCalls } from './calls';
import { createImports } from './imports';
import { createOutline } from './outline';
import { createPhpResolver } from './resolve';

// @c4mp/lang-php: the PHP language of c4mp as a pack (Phase 39 LP-8c, b1063). It is the code of the built-in handler
// (Project/src/languages/php/), rewritten to take the kit from the PackHost: nothing of c4mp is required at run time,
// only the node built-ins `fs` and `path` (the resolver reads composer.json and the files that may declare a name). The
// descriptor below must equal the built-in one field for field; test/parity.test.ts fails when the two drift.
//
// Outline and imports: `use` names resolved through composer.json PSR-4, require/include with literal paths.
// The `php` grammar (not `php_only`) is used for every file, as the built-in handler does: it also reads HTML around
// `<?php ... ?>` blocks (text / text_interpolation siblings) and parses pure PHP the same. HTML itself stays unindexed.
// The pack therefore ships that one grammar; `php_only` is used by nothing.

const pack: LanguagePack = {
  apiVersion: 1,
  create(host: PackHost): LanguageSpec[] {
    const grammar = host.grammar('php');
    return [{
      id: 'php',
      extensions: ['.php', '.phtml'],
      lineComment: ['//', '#'],
      testFiles: ['**/*Test.php'],
      grammar,
      manifests: { 'composer.json': 'PHP (Composer)' },
      ignoreDirs: ['vendor'],
      smoke: [{ grammar: 'php', want: ['function_definition', 'class_declaration'],
        snippet: '<html><?php\nfunction add($x, $y) { return $x + $y; }\nclass Box { public function size() { return 1; } }\n?></html>\n' }],
      // PHPUnit: a `test*` method, or one with a `@test` docblock or a `#[Test]` attribute (any namespace prefix).
      testCases: { names: /^[^.]+\.test[^.]*$/, marks: /@test\b|#\[(?:[^\]]*[\s,\\])?Test\s*[\](,]/ },
      // PHPUnit: its config file, or the package in composer.json (the manifest above); the filter matches `Class::method`.
      testRunner: {
        runners: [{ id: 'phpunit', detect: [{ file: /^phpunit\.xml(?:\.dist)?$/ }, { contains: /"phpunit\/phpunit"/ }],
          command: 'vendor/bin/phpunit --filter "{nameRegex}" {file}' }],
        name: (n) => n.replace(/\./g, '::'),
      },
      // LP-3b: rename rules (b594 gave PHP calls, which switches `edit rename` on). Magic methods (`__construct`, `__call`, ...) are called implicitly.
      identifier: {
        rule: /^[A-Za-z_\x80-\uffff][\w\x80-\uffff]*$/,
        label: 'PHP',
        keywords: 'abstract and array as break callable case catch class clone const continue declare default die do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile eval exit extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new or print private protected public readonly require require_once return static switch throw trait try unset use var while xor yield'.split(' '),
        implicit: /^__/,
      },
      outline: createOutline(host),
      outlineTypes: true,
      imports: createImports(host),
      calls: createCalls(host),
      // the resolver reads the functions and classes a candidate file declares with this language's own parser (the grammar's, as the built-in handler's `parse`)
      resolver: (repoRoot, sourceFiles) => createPhpResolver(host, repoRoot, sourceFiles, (code, file) => host.parseWithGrammar('php', grammar, code, file)),
    }];
  },
};

export = pack;
