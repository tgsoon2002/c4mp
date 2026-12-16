# @c4mp/lang-java

The Java language pack for [c4mp](../../README.md): it teaches c4mp to read `.java` files. Java is not built into the core and never
will be: this pack is its only home (built from nothing, so there is no parity test; the golden `test/golden/javashop.json` is the
reviewed first output). Grammar: `tree-sitter-java@0.23.5` (ABI 14, MIT), built by `scripts/build-grammar.sh`, byte-reproducible.

## What it reads

| c4mp feature | What the pack gives |
|---|---|
| Outline | class, record -> class; interface, enum, annotation type -> type (the C# convention); all listed FLAT under the plain name, nested types to any depth; methods and constructors (a record's compact one too) -> `Type.name`, `Type.Type`, overloads `#2`, `#3`; interface methods (abstract, default, static) listed; a constant (`static final` field, any interface field, enum constant) -> value `Type.NAME`. Not elements: fields, lambdas, anonymous and local classes, enum-constant bodies. A range starts at the first annotation, not at the Javadoc. Stubs: a lone `throw new UnsupportedOperationException(..)` (or NotImplementedException) -> `throws`; a lone throw with TODO / "not implemented" in its message, or a body of only a `// TODO` comment -> `todo`; an empty body is not a stub |
| Imports | `import a.b.C;`, `import a.b.*;`, `import static a.b.C.m;`, `import static a.b.C.*;`: one record each, spec as written |
| Resolver | the `package` line and top-level types of every scanned file (a scan of the text, no parse) map `a.b.C` to its file and `a.b.*` to every file of the package (multi-target); `a.b.Outer.Inner` and `a.b.C.m` end at the file of Outer / C; a file sees its own source set (`src/<set>/java`) and `main`; the same type in two modules: the file's own module first; JDK roots (java, javax, jdk, sun, org.w3c, org.xml, org.ietf, org.omg) -> external, pkg = the package; a group of a pom.xml / build.gradle(.kts) / libs.versions.toml dependency that prefixes the package -> external, pkg = `group:artifact`; an unknown library -> external, pkg = the first three segments (a guess, see below); a missing type in a package the repo owns -> unresolved with the reason |
| Calls | callee written `Type.method` where the type is provable: unqualified, `this.` and `super.` calls (own class, outer classes, superclass declared in the file or imported, static imports), static calls, typed locals, parameters, fields and `this.field`, `var x = new T()`, casts, creations, string literals, overloads by argument count (same file), constructors `new T()` / `this(..)` / `super(..)` -> `T.T`, wildcard imports through the resolver, java.lang types and `java.*` names external |
| Tests | methods marked `@Test`, `@ParameterizedTest`, `@RepeatedTest`, `@TestFactory`, `@TestTemplate` (JUnit 4, 5, TestNG, also `@org.junit.Test`, with arguments), named `Class.method`; `@Nested` classes are flat classes; files `**/*Test.java`, `*Tests`, `*IT`, `*TestCase` and everything the core already treats as tests (`src/test`, `test/`) |
| Test runner | `./gradlew test --tests "*Class.method"` (gradlew in the container root), `gradle test ...` (build/settings.gradle[.kts]), `./mvnw test -Dtest=Class#method`, `mvn test -Dtest=Class#method` (pom.xml), in that order |
| Rename | Java identifier rule (Unicode letters, `$`, `_`), the 51 reserved words + `_` + `true/false/null`; `main`, `toString`, `hashCode`, `equals`, `finalize`, `clone` refused. Contextual keywords (`var`, `record`, `yield`, `sealed`, `permits`) are names |

## What is not resolved (never guessed)

Calls: a call on a call result, a field chain, a method of an interface a class implements (default methods), an inherited method
through two files, an untyped lambda parameter, generics-driven receiver types, method references (`Foo::bar` is a value use of Foo),
a record's implicit accessors and a class without a written constructor (no element), and **a type NESTED in a class of another file of
the package** (b1130: the descriptor's `packageScope` lets the judge find a TOP-LEVEL type of the same package and module without an import; nested
types are flat in the outline, so they are not offered). Resolver: module-info, split packages by module, generated sources, Kotlin/Scala.
Tests: TestNG `@Test` on the class only (its methods have no mark), a one-line `@Test void a() {}` makes the next method look
annotated (the core reads the header by lines), JUnit 3 `testXxx` naming, nested classes of JUnit 5 are run by simple name.

## Decisions (with the evidence from real repos)

See the b596 report: `bin` is not ignored (0 .java files under bin/ in 5 repos), `Test*.java` is not a test-file glob (junit5: 52 of 103 are production classes), the unknown-library guess, grammar limits
(`@Nullable...` varargs, `import module`).

## Use it

```
c4mp outline src/main/java/a/B.java --repo . --lang typescript,path:Project/packs/java
```

or in `.c4mp/config.json`: `{ "languages": ["typescript", "path:Project/packs/java"] }`.

## Build, test, pack

From `Project/` (needs `npm run build` of c4mp once):

```
node scripts/build-pack.js packs/java
npx tsc -p packs/java/tsconfig.json
npx jest packs/java
packs/java/scripts/build-grammar.sh --work <folder>   # rebuild grammars/java.wasm (network; byte-reproducible)
( cd packs/java && npm pack )
```

How to make a pack like this one: [`../TEMPLATE.md`](../TEMPLATE.md).
