import type { LanguagePack, LanguageSpec, PackHost } from './kit';
import { createCalls, packageScope } from './calls';
import { createImports } from './imports';
import { createOutline } from './outline';
import { createJavaResolver } from './resolve';

// @c4mp/lang-java: the Java language of c4mp as a pack (Phase 39, b596 LG-6). Java is not built into the core and never
// will be: this is its only home. Nothing of c4mp is required at run time, only the node built-ins `path` and `fs` (the
// resolver reads the package declarations of the scanned files and the pom.xml / build.gradle files above them). Decisions
// with their evidence are in README.md.

/** The 51 reserved words of the language, `_` (a keyword since Java 9) and the literals `true`, `false`, `null`. Contextual
 *  keywords (`var`, `yield`, `record`, `sealed`, `permits`, `non-sealed`, `module` ...) are valid names of variables and methods,
 *  so they are no keywords here (a TYPE may not be named `var`, `yield` or `record`: the compiler says so). */
const KEYWORDS = ('abstract assert boolean break byte case catch char class const continue default do double else enum extends final ' +
  'finally float for goto if implements import instanceof int interface long native new package private protected public return short ' +
  'static strictfp super switch synchronized this throw throws transient try void volatile while _ true false null').split(' ');

/**
 * The header of a test method: JUnit 4 and 5 `@Test`, `@ParameterizedTest`, `@RepeatedTest`, `@TestFactory`, `@TestTemplate`,
 * TestNG `@Test`, also written `@org.junit.Test`, with arguments (`@Test(expected = X.class)`) or after other annotations on
 * the same line. `@TestInstance`, `@TestMethodOrder` (class annotations) and a commented `// @Test` are no tests.
 */
const TEST_MARK = /^\s*(?:@[\w.]+(?:\([^)\n]*\))?\s*)*@(?:[\w]+\.)*(?:Test|ParameterizedTest|RepeatedTest|TestFactory|TestTemplate)\b(?!\w)/m;

const pack: LanguagePack = {
  apiVersion: 1,
  create(host: PackHost): LanguageSpec[] {
    return [{
      id: 'java',
      extensions: ['.java'],
      lineComment: ['//'],
      // pom.xml, build.gradle and build.gradle.kts are also in the core's MANIFESTS (same labels); the settings files name the
      // root of a multi-module Gradle build.
      manifests: {
        'pom.xml': 'Java (Maven)', 'build.gradle': 'Java (Gradle)', 'build.gradle.kts': 'Kotlin/Java (Gradle)',
        'settings.gradle': 'Java (Gradle)', 'settings.gradle.kts': 'Kotlin/Java (Gradle)',
      },
      // `target` (Maven), `build` and `out` (Gradle, IntelliJ) are skipped by the core; `.gradle` is a dot folder (skipped
      // too): repeated here so the pack is complete on its own. `bin` is NOT ignored: 0 .java files under bin/ in 5 real repos, and a package may be named bin.
      ignoreDirs: ['target', 'build', 'out', '.gradle'],
      // Maven surefire's default test classes plus failsafe's integration tests; everything below src/test or a `test`
      // folder is a test file by the core's generic names.
      testFiles: ['**/*Test.java', '**/*Tests.java', '**/*IT.java', '**/*TestCase.java'],
      grammar: host.grammar('java'),
      smoke: [{ grammar: 'java', want: ['class_declaration', 'method_declaration', 'import_declaration', 'method_invocation'],
        snippet: 'package demo;\n\nimport java.util.List;\n\npublic class Box<T> {\n  private final List<T> items = new java.util.ArrayList<>();\n  public int size() { return items.size(); }\n  static int add(int x, int y) { return x + y; }\n}\n' }],
      testCases: { marks: TEST_MARK },
      // Gradle and Maven run one test method by `Class.method` (Gradle) or `Class#method` (Maven); the outline's `#2` of an
      // overload is no part of either (the whole overload set runs). Gradle matches by suffix (`*Class.method`: the package
      // and an outer class are not in the outline name); Maven needs the class as written in the file.
      testRunner: {
        runners: [
          { id: 'gradlew', detect: [{ file: 'gradlew' }], command: './gradlew test --tests "*{name}"' },
          { id: 'gradle', detect: [{ file: /^(?:build|settings)\.gradle(?:\.kts)?$/ }], command: 'gradle test --tests "*{name}"' },
          { id: 'mvnw', detect: [{ file: 'mvnw' }], command: `./mvnw test -Dtest="$(printf '%s' "{name}" | sed 's/\\./#/')"` },
          { id: 'maven', detect: [{ file: 'pom.xml' }], command: `mvn test -Dtest="$(printf '%s' "{name}" | sed 's/\\./#/')"` },
        ],
        name: (name: string) => name.replace(/#\d+$/, ''),
      },
      // Rename rules: Java letters and digits (Unicode letters, currency signs, connecting punctuation: `$` and `_`); the
      // methods the JVM or the Object contract call by name are refused.
      identifier: {
        rule: /^[\p{L}\p{Nl}\p{Sc}\p{Pc}][\p{L}\p{Nl}\p{Sc}\p{Pc}\p{Nd}\p{Mn}\p{Mc}]*$/u,
        label: 'Java',
        keywords: KEYWORDS,
        implicit: /^(?:main|toString|hashCode|equals|finalize|clone)$/,
      },
      testCaseNames: 'dotted',
      outline: createOutline(host),
      outlineTypes: true,
      imports: createImports(host),
      resolver: (repoRoot, sourceFiles) => createJavaResolver(host, repoRoot, sourceFiles),
      calls: createCalls(host),
      packageScope,
    }];
  },
};

export = pack;
