# @c4mp/lang-ruby

The Ruby language pack for [c4mp](../../README.md): it teaches c4mp to read `.rb`, `.rake`, `.gemspec` and `.ru` files. Ruby is not
built into the core and never will be: this pack is its only home (built from nothing, so there is no parity test; the golden
`test/golden/rubyshop.json` is the reviewed first output).

## What it reads

| c4mp feature | What the pack gives |
|---|---|
| Outline | `module`/`class` -> class, named by the LAST segment (`class A::B` is `B`, nesting is not in the name); `def` in a class or module -> method `Class.name` (instance, `def self.x`, `class << self`, `module_function`, `extend self` alike); top-level `def` -> function; `attr_reader/attr_writer/attr_accessor/attr`, `Struct.new(:a)`, `Data.define(:a)` and `define_method(:x)` with a literal name -> generated **methods** `Class.a` / `Class.a=` spanning the declaring call; `X = 1` -> value `X` (`Class::X` inside a class); `X = Struct.new/Class.new/Module.new/Data.define` -> class `X` with the defs of its block as methods; `def` inside a method -> nested `outer.inner`; `private def x`, `class_methods do`, `included do`, `class_eval do` are followed; visibility keywords change no name. Stubs: a lone `raise NotImplementedError` or `raise "not implemented"/"TODO"` -> `todo`, another lone `raise` -> `throws`; an empty body is none (a TODO comment inside an empty body -> `todo`) |
| Imports | `require`, `require_relative`, `require_dependency`, `load`, `autoload :C, 'x'` with a literal path, also through `File.expand_path('x', __dir__)`, `File.join(__dir__, ..)`, `File.dirname(__FILE__) + '/x'`, `"#{__dir__}/x"`; relative paths are written `./x` / `../x` |
| Resolver | relative specs from the requiring file; others on the load path: `require_paths` of the nearest gemspec (default `lib`), then `spec`, `test` and the gem root of the nearest Gemfile/gemspec, then the lib dirs of every other gem root of the scan (monorepos); not found: standard library / default gems (`STDLIB_ROOTS`) -> external, gem named in Gemfile, gemspec or Gemfile.lock -> external with the gem name, anything else -> unresolved. The `const:Foo::Bar` specs of call bindings are answered from the classes and modules the scan declares (see Calls) |
| Calls | see the header of `src/calls.ts`: `m(x)` / `m x` in a class (`this.m`), `self.m`, `Const.m`, `A::B.m`, `Const.new` (-> `initialize`), `x.m` for a variable bound only to `Const.new`, `let(:x) { Const.new }`, `super`, `send(:m)` with a literal; Kernel/Module/RSpec/Minitest words and core or stdlib constants are external |
| Tests | RSpec `describe/context/feature` + `it/specify/example/scenario` named by the full description path joined with ` › ` (like the TypeScript describe chain); hooks `before/after/around/setup/teardown` as test blocks; Minitest `def test_x` -> `Class.test_x`, `test "does x" do` -> `Class.test_does_x` (Rails' own rule) |
| Test runner | RSpec (`.rspec`, or rspec in Gemfile/gemspec): `bundle exec rspec "<file>" -e "<full description>"`; Rails (`gem 'rails'` in the Gemfile): `bin/rails test "<file>" -n "<method>"`; Minitest (a Gemfile, gemspec or Rakefile): `ruby -Ilib -Itest "<file>" -n "<method>"` |
| Rename | method names may end in `?`, `!` or `=`; the 41 reserved words; `initialize`, hooks and conversion methods are called by the runtime and refused. Test cases are `title` named: renaming a Ruby test case is refused by the core (it reads TypeScript/Python title nodes) |
| Comments | `#` line comments |

Files: `.rb`, `.rake`, `.gemspec`, `.ru`. `Rakefile`, `Gemfile`, `Guardfile`, `Capfile` have no extension and the core walker matches by extension, so they are
not scanned (they are manifests: `Gemfile` -> `Ruby (Bundler)`, `Rakefile` -> `Ruby (Rake)`, `*.gemspec` -> `Ruby (gem)`; the resolver reads Gemfile, gemspec
and Gemfile.lock for gem names). `.erb` templates are out of scope. `tmp`, `log`, `coverage`, `.bundle` are skipped (and `vendor`, `node_modules` by the core).

## Decisions (with the evidence from real repos: see the report of b597)

- **Constants are resolved by name, not by `require`.** Ruby has no import of names; Rails/Zeitwerk code never `require`s its own classes
  and large gems load everything from one central file. A call `Foo.bar` is resolved through the classes the scan declares (the resolver
  answers a `const:Foo` binding), by Ruby's lexical lookup as far as one file shows it: the exact path, or a namespace the calling file
  opens. Of the call edges that reach ANOTHER file through a constant, the share a transitive `require` chain of the calling file would
  also reach (so a require-only resolver would have kept it): sinatra 54/65, rack 1364/1369, jekyll 155/344, activesupport 1221/1618,
  rubocop 38/772 (its cops are loaded by `lib/rubocop.rb`, not by themselves).
- **Class methods and instance methods share the outline name `Class.m`** (the board's convention; the second of a pair is `Class.m#2`).
  In the same file the calls reader writes the exact name and never lets `Foo.m` reach an instance-only `m`; across files the judge finds
  the first `Class.m` by line, so a class with both `def self.call` and `def call` can get a wrong edge from the other file. Not seen in
  the ~150 edges reviewed by hand, but possible.
- **Generated accessors are `method` elements** (`attr_accessor :a` -> `C.a` and `C.a=`, a Struct member likewise) so that `x.a` reaches
  them; they span the declaring line(s). Constants are values. `define_method(:x)` with a literal name is a method; a computed name is not.
- **Bare identifiers are not calls** (`foo` may be a local variable; the grammar says `identifier`), operators (`a + b`, `a[1]`) are not call nodes.
- **Grammar finding**: tree-sitter-ruby 0.23.1 cannot read the symbols of special globals (`:$'`, `:$:`, `:$"`, `:$;`, `:$@`, `:$\`,
  `:$,`, `:$.`, `:$$`, `:$?`): rubocop's `perl_backrefs.rb` and `special_global_vars.rb` parse with errors (everything else of rubocop's
  1583 files is clean). Since 0.1.1 (b1191) a file with errors is parsed again with each such symbol on an error row written `:$_`
  (same length, `src/parse.ts`), and that tree is kept when it has fewer errors.

## Use it

```
c4mp outline lib/foo.rb --repo . --lang typescript,path:Project/packs/ruby
```

or in `.c4mp/config.json`: `{ "languages": ["typescript", "path:Project/packs/ruby"] }`.

## Folder

```
c4mp-pack.json      manifest (pack API 1, engines.c4mp >=0.11.0, grammar sha256)
package.json        npm package @c4mp/lang-ruby
src/                TypeScript; kit.ts holds the only imports of c4mp (types, erased); model.ts is the one walk of a file's declarations
grammars/           ruby.wasm (tree-sitter-ruby 0.23.1, ABI 14, external scanner), SOURCE.txt, MIT licence
scripts/            build-grammar.sh: builds ruby.wasm from the npm package (not in the npm package; byte-reproducible)
test/               lang, grammar, pack-only, golden and package tests; fixtures/rubyshop, golden/rubyshop.json
```

## Build, test, pack

From `Project/`: `node scripts/build-pack.js packs/ruby`, `npx tsc -p packs/ruby/tsconfig.json`, `npx jest packs/ruby`,
`packs/ruby/scripts/build-grammar.sh --work <folder>`, `( cd packs/ruby && npm pack )`. How to make a pack: [`../TEMPLATE.md`](../TEMPLATE.md).
