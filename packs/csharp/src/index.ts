import type { LanguagePack, LanguageSpec, PackHost } from './kit';
import { createCalls } from './calls';
import { createImports } from './imports';
import { createOutline } from './outline';
import { createCSharpResolver } from './resolve';

// @c4mp/lang-csharp: the C# language of c4mp as a pack (Phase 39 LP-8b, b1062). It is the code of the built-in handler
// (Project/src/languages/csharp/), rewritten to take the kit from the PackHost: nothing of c4mp is required at run time,
// only the node built-ins `fs` and `path` (the resolver reads the .csproj files and the files it follows). The descriptor
// below must equal the built-in one field for field; test/parity.test.ts fails when the two drift.

const pack: LanguagePack = {
  apiVersion: 1,
  create(host: PackHost): LanguageSpec[] {
    const grammar = host.grammar('csharp');
    return [{
      id: 'csharp',
      extensions: ['.cs'],
      testFiles: ['**/*Tests.cs', '**/*Test.cs'],
      grammar,
      suffixManifests: { '.csproj': 'C# (.NET)' },
      ignoreDirs: ['bin', 'obj'],
      smoke: [{ label: 'c-sharp', grammar: 'csharp', want: ['class_declaration', 'method_declaration'],
        snippet: 'using System;\nnamespace Demo {\n  public class Box {\n    public int Add(int x, int y) { return x + y; }\n  }\n}\n' }],
      // xUnit [Fact]/[Theory], NUnit [Test]/[TestCase]/[TestCaseSource], MSTest [TestMethod]/[DataTestMethod]
      // (also `[Xunit.Fact]`, `[FactAttribute]`, or one of several attributes in one list).
      testCases: { marks: /[[,]\s*(?:\w+\.)*(?:Fact|Theory|Test|TestCase|TestCaseSource|TestMethod|DataTestMethod)(?:Attribute)?\s*[\](,]/ },
      // A test project references Microsoft.NET.Test.Sdk in its .csproj (the manifest above); the filter takes `Class.Method`.
      testRunner: {
        runners: [{ id: 'dotnet', detect: [{ contains: /Microsoft\.NET\.Test\.Sdk/ }], command: 'dotnet test --filter "FullyQualifiedName~{name}"' }],
      },
      outline: createOutline(host),
      outlineTypes: true,
      imports: createImports(host),
      calls: createCalls(host),
      // the resolver reads the namespaces and types a file declares with this language's own parser (the grammar's, as the built-in handler's `parse`)
      resolver: (repoRoot, sourceFiles) => createCSharpResolver(host, repoRoot, sourceFiles, (code, file) => host.parseWithGrammar('csharp', grammar, code, file)),
    }];
  },
};

export = pack;
