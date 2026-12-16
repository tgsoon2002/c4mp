import type { LanguagePack, LanguageSpec, PackHost } from './kit';
import { createCalls } from './calls';
import { createImports } from './imports';
import { createOutline } from './outline';
import { createParse } from './parse';
import { createRubyResolver } from './resolve';
import { createTests } from './tests';

// @c4mp/lang-ruby: the Ruby language of c4mp as a pack (Phase 19 LG-7, b597). Ruby is not built into the core and never will
// be: this is its only home. Nothing of c4mp is required at run time, only the node built-ins `path` and `fs` (the resolver
// reads Gemfile, *.gemspec and Gemfile.lock). Decisions with their evidence are in README.md.

/** Ruby's reserved words (`defined?` and the pseudo-variables included): a method or class cannot be renamed to one. */
const KEYWORDS = '__ENCODING__ __LINE__ __FILE__ BEGIN END alias and begin break case class def defined? do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield'.split(' ');

const pack: LanguagePack = {
  apiVersion: 1,
  create(host: PackHost): LanguageSpec[] {
    const SEP = host.TEST_NAME_SEP;
    const grammar = host.grammar('ruby');
    return [{
      id: 'ruby',
      // Only names with an extension can be scanned (the walker matches `path.extname`): Rakefile, Gemfile, Guardfile, Capfile
      // are not read; `.rake` (rake tasks), `.gemspec` and `.ru` (rackup) are. `.erb` templates are out of scope.
      extensions: ['.rb', '.rake', '.gemspec', '.ru'],
      lineComment: ['#'],
      // The container files of a Ruby project: a gem or app root is the folder of a Gemfile or a gemspec; Rakefile is the build file.
      manifests: { Gemfile: 'Ruby (Bundler)', Rakefile: 'Ruby (Rake)' },
      suffixManifests: { '.gemspec': 'Ruby (gem)' },
      ignoreDirs: ['tmp', 'log', 'coverage', '.bundle'],
      // `*_test.rb` and `test/` are also in the generic defaults; `*_spec.rb` (the generic `*.spec.*` does not match `_spec.rb`), `spec/` and `test_*.rb` are not.
      testFiles: ['**/*_test.rb', '**/test_*.rb', '**/*_spec.rb', '**/spec/'],
      grammar,
      // b1191: a file with errors is parsed again with the special-global symbols the grammar refuses (`:$'`) written `:$_`.
      parse: createParse(host, grammar),
      smoke: [{ grammar: 'ruby', want: ['class', 'method', 'singleton_method', 'call', 'module'],
        snippet: "require 'set'\n\nmodule Shop\n  class Box\n    attr_reader :size\n\n    def self.build\n      new\n    end\n\n    def total(items = [])\n      items.sum { |i| i.price }\n    end\n  end\nend\n" }],
      // Minitest / Test::Unit: `test_x` of a test class (`FooTest.test_x`); RSpec cases and the `test "x"` macro come from `tests`.
      testCases: { names: /^[^.]+\.test_/ },
      tests: createTests(host),
      testRunner: {
        runners: [
          { id: 'rspec', command: 'bundle exec rspec "{file}" -e "{name}"', detect: [
            { file: '.rspec' }, { file: 'Gemfile', contains: /rspec/ }, { file: /\.gemspec$/, contains: /rspec/ },
          ] },
          { id: 'rails', command: 'bin/rails test "{file}" -n "{name}"', detect: [{ file: 'Gemfile', contains: /^\s*gem\s+['"]rails['"]/m }] },
          { id: 'minitest', command: 'ruby -Ilib -Itest "{file}" -n "{name}"', detect: [{ file: 'Gemfile' }, { file: /\.gemspec$/ }, { file: 'Rakefile' }] },
        ],
        // RSpec: the full description (`-e` matches a substring of it): the describe chain joined by a space, no space between a
        // class and a `#method` / `.method` / `::Const` title (RSpec's own rule). Minitest: the method name after `Class.`.
        name: (n) => {
          if (!n.includes(SEP)) return n.slice(n.indexOf('.') + 1);
          const [first, ...rest] = n.split(SEP);
          return rest.reduce((acc, part, i) => acc + (i === 0 && /^[A-Z][\w:]*$/.test(first) && /^(?:#|\.|::)/.test(part) ? '' : ' ') + part, first);
        },
      },
      // Rename rules: method names may end in `?`, `!` or `=`; constants start uppercase. `initialize` and the hooks are called by the runtime.
      identifier: {
        rule: /^[\p{L}_][\p{L}\p{Nd}_]*[?!=]?$/u,
        label: 'Ruby',
        keywords: KEYWORDS,
        implicit: /^(?:initialize(?:_copy|_dup|_clone)?|method_missing|respond_to_missing\?|inherited|included|extended|prepended|method_added|const_missing|to_s|to_str|to_a|to_ary|to_h|to_hash|to_proc|to_i|to_f|to_sym|hash|eql\?|inspect|coerce)$/,
      },
      testCaseNames: 'title',
      outline: createOutline(host),
      outlineTypes: false,
      imports: createImports(host),
      resolver: (repoRoot, sourceFiles) => createRubyResolver(host, repoRoot, sourceFiles),
      calls: createCalls(host),
    }];
  },
};

export = pack;
