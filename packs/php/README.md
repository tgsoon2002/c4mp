# @c4mp/lang-php

The PHP language pack for [c4mp](../../README.md): it teaches c4mp to read `.php` and `.phtml` files.

## What it reads

| c4mp feature | What the pack gives |
|---|---|
| Outline | functions (`function`, also inside `namespace { }` and `if (!function_exists())`), classes and traits (`class`) with their methods (`Class.method`), interfaces and enums (`type`, members not listed); a body that is only `throw ...;` is a stub |
| Imports | `use A\B;`, `use A\B as C;`, `use function A\f;`, `use A\{B, C\D};`, `require` / `include` (and `_once`) with a literal path (`'a.php'`, `__DIR__ . '/b.php'`, `dirname(__DIR__) . '/c.php'`); any other argument is kept as text and counted unresolved |
| Resolver | namespaces through the nearest `composer.json` PSR-4 rules (`autoload`, `autoload-dev`); a mapped name whose file is missing is external when it names a `require` package, else unresolved; paths relative to the including file, then to the repo root; for calls also `class A\T` (PSR-4, else the one file of the repo that declares the class) and `function A\f` / `function f @ NS` (the one file that declares the function in that namespace, then the global one) |
| Calls | `f()` (own, `use function`, namespaced `A\f()`, `\A\f()`, `namespace\f()`, the global functions of other files), `$o->m()` for typed receivers (typed and promoted parameters, typed properties through `$this->p`, `$x = new T`, `$x = <call of a function or method of the file with a return type>`), `$this->m()`, `self::m()` / `static::m()` / `parent::m()`, `T::m()` through `use`, aliases, the current namespace and leading backslashes, `new T(..)` as a call of `T.__construct`, `(new T)->m()`, `$this->make()->m()`, `$f()` of a class with `__invoke`, PHP builtins as external |
| Tests | PHPUnit: a `test*` method, an `@test` docblock or a `#[Test]` attribute, in `**/*Test.php` |
| Test runner | phpunit (`phpunit.xml`, `phpunit.xml.dist` or `phpunit/phpunit` in composer.json), `vendor/bin/phpunit --filter "Class::method" file` |
| Comments | `//` and `#` line comments for plan reading |

Not resolved: dynamic calls (`$f()` of a callable, `$o->$name()`, `T::$name()`, `new $cls`, `call_user_func*`), magic methods (`__call`,
`__callStatic`: a facade `Cache::get()` reaches the facade's file but no element `get`), methods inherited from a base class or a trait
(`$this->m()` where m is not declared in the class itself), methods of interfaces and enums (the outline lists none), calls on the
result of a function or method of another file, `@var` docblock types, union and intersection types, a class without an explicit
constructor (`new T` has no element `T.__construct`), `static` and `$this` are read as the class itself (late static binding is not
followed), a variable that `foreach`, `list()`, a reference or `global` also binds. Instances are named as written, with the `$`
(`$o.m`, `$this->repo.m`).

Grammar: `tree-sitter-php` 0.23.12, grammar `php`, built to WebAssembly (`grammars/php.wasm`, sha256 pinned in `c4mp-pack.json`; its
licence is `grammars/LICENSE.tree-sitter-php`). The built-in handler reads every file with this grammar (it also parses the HTML around
`<?php ?>`), so the pack ships it alone; the second wasm of the package, `php_only`, is used by nothing.

## Use it

```
c4mp outline src/Models/Order.php --repo . --lang typescript,path:Project/packs/php
```

or in `.c4mp/config.json`: `{ "languages": ["typescript", "path:Project/packs/php"] }`. Today c4mp still has PHP built in (removed by
LP-9); the pack is the same code, and a parity run leaves the built-in one out:
`C4MP_BUILTIN_LANGUAGES=typescript c4mp ... --lang path:Project/packs/php`.

## Folder

```
c4mp-pack.json      manifest (pack API 1, grammar sha256)
package.json        npm package @c4mp/lang-php (files: dist, grammars, c4mp-pack.json, LICENSE, README.md)
src/                TypeScript; kit.ts holds the only imports of c4mp (types, erased)
dist/               built by `npm run build` (git-ignored; `npm pack` runs it)
grammars/           php.wasm, SOURCE.txt (what it was built from) and the grammar's licence
test/               parity, pack-only, golden, grammar and package tests (run by Project's jest)
```

The pack reads files itself in one place: the resolver requires `fs` and `path` (it reads `composer.json`, and scans the PHP files for
the names a call asks about, parsing a candidate through `host.parseWithGrammar` and freeing the tree with `host.releaseTree`).

## Build, test, pack

From `Project/` (needs `npm run build` of c4mp once):

```
node scripts/build-pack.js packs/php            # src -> dist, checks manifest, grammar sha256, requires
npx tsc -p packs/php/tsconfig.json              # type check against the core types
npx jest packs/php                              # parity + pack-only + golden + grammar + package tests
( cd packs/php && npm pack )                    # the tarball
```

How to make a pack like this one: [`../TEMPLATE.md`](../TEMPLATE.md).
