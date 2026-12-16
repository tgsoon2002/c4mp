import { defineLanguage } from '../define';
import { builtinGrammar } from '../webTreeSitter';
import { extractPhpOutline } from './outline';
import { extractPhpImports } from './imports';
import { createPhpResolver } from './resolve';
import { extractPhpCalls } from './calls';
import { parseWithGrammar } from '../treesitter';

// Outline and imports: `use` names resolved through composer.json PSR-4, require/include with literal paths.
// The `php` grammar (not `php_only`) is used for every file: it also reads HTML around `<?php ... ?>`
// blocks (text / text_interpolation siblings) and parses pure PHP the same. HTML itself stays unindexed.
export const phpHandler = defineLanguage({
  id: 'php',
  extensions: ['.php', '.phtml'],
  lineComment: ['//', '#'],
  testFiles: ['**/*Test.php'],
  grammar: builtinGrammar('php'),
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
  outline: extractPhpOutline,
  outlineTypes: true,
  imports: extractPhpImports,
  calls: extractPhpCalls,
  // the resolver reads the functions and classes a candidate file declares with the same grammar
  resolver: (repoRoot, sourceFiles) => createPhpResolver(repoRoot, sourceFiles, (code, file) => parseWithGrammar('php', builtinGrammar('php'), code, file)),
});

export default phpHandler;
