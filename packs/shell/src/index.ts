import type { LanguagePack, LanguageSpec, PackHost } from './kit';
import { SHELL_BUILTINS, SHELL_RESERVED } from './builtins';
import { createImports } from './imports';
import { createOutline } from './outline';
import { createShellResolver } from './resolve';

// @c4mp/lang-shell: shell scripts (`.sh`, `.bash`) as a c4mp pack (Phase 19, b1370). Shell is not built into the core:
// this is its only home. Nothing of c4mp is required at run time, only the node built-ins `path` and `fs` (the resolver
// reads files for the `#!` line and `VAR=` lines). Outline and `source` imports; calls are not read yet (slice S2).
// Decisions with their evidence are in README.md.

const pack: LanguagePack = {
  apiVersion: 1,
  create(host: PackHost): LanguageSpec[] {
    return [{
      id: 'shell',
      // Only names with an extension are walked: a script with just a shebang line is not read (README, Limits).
      extensions: ['.sh', '.bash'],
      lineComment: ['#'],
      grammar: host.grammar('bash'),
      smoke: [{ grammar: 'bash', want: ['function_definition', 'command', 'variable_assignment'],
        snippet: 'X=1\nf() { echo "$X"; }\nf\n' }],
      testRunner: { runners: [], unknown: 'shell tests (bats, shunit2) are not run by c4mp' },
      outline: createOutline(host),
      outlineTypes: false,
      imports: createImports(host),
      // Rename rules: bash allows `a::b`, `a-b` and `a.b` as function names; a function renamed to a builtin would shadow it.
      identifier: {
        rule: /^[A-Za-z_][A-Za-z0-9_]*(?:(?:::|[.:-])[A-Za-z0-9_]+)*$/,
        label: 'shell',
        keywords: [...SHELL_RESERVED, ...SHELL_BUILTINS],
      },
      resolver: (repoRoot, sourceFiles) => createShellResolver(host, repoRoot, sourceFiles),
    }];
  },
};

export = pack;
